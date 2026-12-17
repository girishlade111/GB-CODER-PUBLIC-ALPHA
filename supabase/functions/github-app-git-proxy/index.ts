/**
 * Supabase Edge Function: github-app-git-proxy
 *
 * Implements:
 * - Server-mediated GitHub Git Data API proxy for authenticated GB Coder users
 * - Verifies caller Supabase JWT and resolves server-held encrypted GitHub token
 * - Restricts requests exclusively to api.github.com with strict path allowlist
 * - Prevents SSRF, unauthorized repository access, and credential leakage
 * - Automatic token refresh before expiration
 * - Zero token leakage to client
 * - Zero emoji rule
 */

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.39.0';

interface EnvConfig {
  supabaseUrl: string;
  supabaseAnonKey: string;
  supabaseServiceRoleKey: string;
  githubAppClientId: string;
  githubAppClientSecret: string;
  githubAppEncryptionKey: string;
}

const getEnv = (): EnvConfig => {
  return {
    supabaseUrl: Deno.env.get('SUPABASE_URL') || '',
    supabaseAnonKey: Deno.env.get('SUPABASE_ANON_KEY') || '',
    supabaseServiceRoleKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '',
    githubAppClientId: Deno.env.get('GITHUB_APP_CLIENT_ID') || '',
    githubAppClientSecret: Deno.env.get('GITHUB_APP_CLIENT_SECRET') || '',
    githubAppEncryptionKey: Deno.env.get('GITHUB_APP_ENCRYPTION_KEY') ?? '',
  };
};

const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'Access-Control-Expose-Headers':
    'link, x-github-sso, x-oauth-scopes, retry-after, x-ratelimit-limit, x-ratelimit-remaining, x-ratelimit-reset, x-ratelimit-used, x-ratelimit-resource, content-type',
};

/** Parse secretKey supporting 64-character hex, 44-character base64, or raw 32-byte string */
export function parseEncryptionKey(secretKey: string): Uint8Array {
  const trimmed = secretKey.trim();
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    const bytes = new Uint8Array(32);
    for (let i = 0; i < 32; i++) {
      bytes[i] = parseInt(trimmed.substring(i * 2, i * 2 + 2), 16);
    }
    return bytes;
  }
  if (/^[A-Za-z0-9+/]{43}=$/.test(trimmed)) {
    const decoded = atob(trimmed);
    if (decoded.length === 32 && btoa(decoded) === trimmed) {
      return Uint8Array.from(decoded, (c) => c.charCodeAt(0));
    }
  }
  const raw = new TextEncoder().encode(trimmed);
  // eslint-disable-next-line no-control-regex -- control characters are exactly what is being rejected
  if (raw.length === 32 && !/[\u0000-\u001f\u007f]/.test(trimmed)) return raw;
  throw new Error('Invalid GitHub App encryption configuration');
}

/** Decrypt ciphertext using AES-256-GCM */
async function decryptToken(ciphertext: string, secretKey: string): Promise<string> {
  const keyData = parseEncryptionKey(secretKey);
  const cryptoKey = await crypto.subtle.importKey('raw', keyData, { name: 'AES-GCM' }, false, ['decrypt']);

  const combined = Uint8Array.from(atob(ciphertext), (c) => c.charCodeAt(0));
  const iv = combined.slice(0, 12);
  const data = combined.slice(12);

  const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, cryptoKey, data);
  return new TextDecoder().decode(decrypted);
}

/** Encrypt plaintext using AES-256-GCM */
async function encryptToken(plaintext: string, secretKey: string): Promise<string> {
  const keyData = parseEncryptionKey(secretKey);
  const cryptoKey = await crypto.subtle.importKey('raw', keyData, { name: 'AES-GCM' }, false, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const enc = new TextEncoder();
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, cryptoKey, enc.encode(plaintext));

  const combined = new Uint8Array(iv.length + encrypted.byteLength);
  combined.set(iv);
  combined.set(new Uint8Array(encrypted), iv.length);
  return btoa(String.fromCharCode(...combined));
}

interface RouteRule {
  pattern: RegExp;
  allowedMethods: string[];
}

const ALLOWED_ARCHIVE_REDIRECT_HOSTS = new Set(['api.github.com', 'codeload.github.com']);
const MAX_ARCHIVE_REDIRECTS = 2;

function isTrustedArchiveRedirect(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    return ALLOWED_ARCHIVE_REDIRECT_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

/** Allowed GitHub REST API route rules with explicit HTTP method restrictions */
const ROUTE_RULES: RouteRule[] = [
  // 1. Current authenticated user profile & rate limit
  { pattern: /^\/user$/, allowedMethods: ['GET'] },
  { pattern: /^\/rate_limit$/, allowedMethods: ['GET'] },
  // 2. Repositories & organizations list for the user (least-privilege read-only)
  { pattern: /^\/user\/repos(\?.*)?$/, allowedMethods: ['GET'] },
  { pattern: /^\/user\/orgs(\?.*)?$/, allowedMethods: ['GET'] },
  { pattern: /^\/orgs\/[a-zA-Z0-9._-]+\/repos(\?.*)?$/, allowedMethods: ['GET'] },
  // 3. User installations
  { pattern: /^\/user\/installations(\?.*)?$/, allowedMethods: ['GET'] },
  // 4. Repositories accessible in an installation
  { pattern: /^\/user\/installations\/\d+\/repositories(\?.*)?$/, allowedMethods: ['GET'] },
  // 5. Repository metadata, branches, tags, and zipball archive
  { pattern: /^\/repos\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+$/, allowedMethods: ['GET'] },
  { pattern: /^\/repos\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+\/branches(\?.*)?$/, allowedMethods: ['GET'] },
  { pattern: /^\/repos\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+\/tags(\?.*)?$/, allowedMethods: ['GET'] },
  { pattern: /^\/repos\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+\/zipball(\/[a-zA-Z0-9._/%-]+)?$/, allowedMethods: ['GET'] },
  // 6. Branch head ref & matching-refs (GET to read, PATCH to update head)
  { pattern: /^\/repos\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+\/git\/ref\/heads\/[a-zA-Z0-9._/-]+(\?.*)?$/, allowedMethods: ['GET', 'PATCH'] },
  { pattern: /^\/repos\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+\/git\/matching-refs\/(heads|tags)\/[a-zA-Z0-9._/%-]+$/, allowedMethods: ['GET'] },
  // 7. Git refs list / create (GET to list, POST to create)
  { pattern: /^\/repos\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+\/git\/refs(\/heads\/[a-zA-Z0-9._/-]+)?(\?.*)?$/, allowedMethods: ['GET', 'POST'] },
  // 8. Commit object by SHA (only GET)
  { pattern: /^\/repos\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+\/git\/commits\/[0-9a-fA-F]{40}$/, allowedMethods: ['GET'] },
  // 9. Git commits (POST to create atomic commit object)
  { pattern: /^\/repos\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+\/git\/commits$/, allowedMethods: ['POST'] },
  // 10. Commits list & single commit resolution (only GET)
  { pattern: /^\/repos\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+\/commits(\/[a-zA-Z0-9._/%-]+)?(\?.*)?$/, allowedMethods: ['GET'] },
  // 11. Git trees (GET to read tree, POST to create tree)
  { pattern: /^\/repos\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+\/git\/trees(\/[0-9a-fA-F]{40})?(\?.*)?$/, allowedMethods: ['GET', 'POST'] },
  // 12. Git blobs (GET to read blob, POST to create blob)
  { pattern: /^\/repos\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+\/git\/blobs(\/[0-9a-fA-F]{40})?$/, allowedMethods: ['GET', 'POST'] },
  // 13. Pull requests (GET to list, POST to create PR)
  { pattern: /^\/repos\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+\/pulls(\?.*)?$/, allowedMethods: ['GET', 'POST'] },
];

const MAX_BODY_BYTES = 25 * 1024 * 1024; // 25 MB max body size

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: CORS_HEADERS });
  }

  const authHeader = req.headers.get('Authorization');
  if (!authHeader) {
    return new Response(JSON.stringify({ error: 'Unauthorized: missing authorization header' }), {
      status: 401,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  }

  const env = getEnv();
  try {
    parseEncryptionKey(env.githubAppEncryptionKey);
  } catch {
    return new Response(JSON.stringify({ error: 'GitHub App encryption is not configured' }), {
      status: 503,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  }
  const serviceClient = createClient(env.supabaseUrl, env.supabaseServiceRoleKey);

  // Authenticate caller Supabase user
  const userClient = createClient(env.supabaseUrl, env.supabaseAnonKey, {
    global: { headers: { Authorization: authHeader } },
  });
  const { data: { user }, error: userError } = await userClient.auth.getUser();
  if (userError || !user) {
    return new Response(JSON.stringify({ error: 'Unauthorized: invalid or expired session' }), {
      status: 401,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  }

  // Look up user's active GitHub App authorization record
  const { data: authRecord, error: recordError } = await serviceClient
    .from('github_app_authorizations')
    .select('*')
    .eq('user_id', user.id)
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (recordError || !authRecord) {
    return new Response(JSON.stringify({ error: 'No active GitHub App authorization found for this user' }), {
      status: 403,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  }

  let accessToken = '';
  try {
    accessToken = await decryptToken(authRecord.access_token_encrypted, env.githubAppEncryptionKey);
  } catch {
    return new Response(JSON.stringify({ error: 'Failed to decrypt access token' }), {
      status: 500,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  }

  // Check if token is expired or within 2 minutes of expiration, and auto-refresh with atomic CAS leasing
  const expiresAt = new Date(authRecord.token_expires_at).getTime();
  if (expiresAt - Date.now() < 2 * 60 * 1000 && authRecord.refresh_token_encrypted) {
    const nowIso = new Date().toISOString();
    const leaseUntil = new Date(Date.now() + 30000).toISOString(); // 30-second lease

    // Atomically acquire refresh lease via Compare-And-Swap
    const { data: leaseAcquired } = await serviceClient
      .from('github_app_authorizations')
      .update({ refreshing_until: leaseUntil })
      .eq('id', authRecord.id)
      .or(`refreshing_until.is.null,refreshing_until.lt.${nowIso}`)
      .select('id')
      .maybeSingle();

    if (leaseAcquired) {
      // Lease won: execute single-use refresh token exchange with GitHub
      try {
        const refreshToken = await decryptToken(authRecord.refresh_token_encrypted, env.githubAppEncryptionKey);
        const refreshRes = await fetch('https://github.com/login/oauth/access_token', {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            'User-Agent': 'GB-Coder-App',
          },
          body: JSON.stringify({
            client_id: env.githubAppClientId,
            client_secret: env.githubAppClientSecret,
            grant_type: 'refresh_token',
            refresh_token: refreshToken,
          }),
        });

        const refreshData = await refreshRes.json();
        if (refreshRes.ok && refreshData.access_token) {
          accessToken = refreshData.access_token;
          const newRefreshToken = refreshData.refresh_token || refreshToken;
          const expiresIn = refreshData.expires_in || 28800;

          const newAccessEncrypted = await encryptToken(accessToken, env.githubAppEncryptionKey);
          const newRefreshEncrypted = await encryptToken(newRefreshToken, env.githubAppEncryptionKey);
          const newExpiresAt = new Date(Date.now() + expiresIn * 1000).toISOString();

          await serviceClient
            .from('github_app_authorizations')
            .update({
              access_token_encrypted: newAccessEncrypted,
              refresh_token_encrypted: newRefreshEncrypted,
              token_expires_at: newExpiresAt,
              refreshing_until: null,
              updated_at: new Date().toISOString(),
            })
            .eq('id', authRecord.id);
        } else {
          // Release lease on unsuccessful refresh response
          await serviceClient
            .from('github_app_authorizations')
            .update({ refreshing_until: null })
            .eq('id', authRecord.id);
        }
      } catch {
        // Release lease on unexpected network or cryptographic error
        await serviceClient
          .from('github_app_authorizations')
          .update({ refreshing_until: null })
          .eq('id', authRecord.id);
      }
    } else {
      // Concurrent refresh detected: poll for rotated token
      for (let attempt = 0; attempt < 5; attempt++) {
        await new Promise((res) => setTimeout(res, 800));
        const { data: updatedRecord } = await serviceClient
          .from('github_app_authorizations')
          .select('access_token_encrypted, token_expires_at, refreshing_until')
          .eq('id', authRecord.id)
          .maybeSingle();

        if (updatedRecord) {
          const updatedExpiresAt = new Date(updatedRecord.token_expires_at).getTime();
          if (updatedExpiresAt - Date.now() > 2 * 60 * 1000) {
            try {
              accessToken = await decryptToken(updatedRecord.access_token_encrypted, env.githubAppEncryptionKey);
              break;
            } catch {
              // fallback to existing token
            }
          }
          if (!updatedRecord.refreshing_until) {
            break;
          }
        }
      }
    }
  }

  // Parse requested proxy path
  const url = new URL(req.url);
  const pathParam = url.searchParams.get('path');
  if (!pathParam) {
    return new Response(JSON.stringify({ error: 'Missing path query parameter' }), {
      status: 400,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  }

  // Reject path traversal, backslashes, double slashes, and protocol prefixes
  if (
    pathParam.includes('..') ||
    pathParam.includes('\\') ||
    pathParam.includes('//') ||
    pathParam.toLowerCase().includes('%2e') ||
    pathParam.startsWith('http://') ||
    pathParam.startsWith('https://')
  ) {
    return new Response(JSON.stringify({ error: 'Malformed or traversed path parameter' }), {
      status: 400,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  }

  // Match against ROUTE_RULES
  const matchedRule = ROUTE_RULES.find((rule) => rule.pattern.test(pathParam));
  if (!matchedRule) {
    return new Response(JSON.stringify({ error: `Forbidden path: ${pathParam}` }), {
      status: 403,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  }

  // Enforce HTTP method restriction on matched route
  if (!matchedRule.allowedMethods.includes(req.method)) {
    return new Response(JSON.stringify({ error: `Method ${req.method} not allowed for path: ${pathParam}` }), {
      status: 405,
      headers: {
        ...CORS_HEADERS,
        'Allow': matchedRule.allowedMethods.join(', '),
        'Content-Type': 'application/json',
      },
    });
  }

  // Target exclusively api.github.com
  const targetUrl = `https://api.github.com${pathParam}`;

  // Forward body if present and check body size cap
  let body: string | null = null;
  if (['POST', 'PATCH'].includes(req.method)) {
    const contentLength = req.headers.get('content-length');
    if (contentLength && parseInt(contentLength, 10) > MAX_BODY_BYTES) {
      return new Response(JSON.stringify({ error: 'Payload Too Large: exceeds 25 MB limit' }), {
        status: 413,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      });
    }
    body = await req.text();
    if (body.length > MAX_BODY_BYTES) {
      return new Response(JSON.stringify({ error: 'Payload Too Large: exceeds 25 MB limit' }), {
        status: 413,
        headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
      });
    }
  }

  const isZipballRequest = /^\/repos\/[a-zA-Z0-9._-]+\/[a-zA-Z0-9._-]+\/zipball(\/[a-zA-Z0-9._/%-]+)?$/.test(pathParam);

  try {
    let upstreamRes: Response | null = null;

    if (isZipballRequest) {
      let currentArchiveUrl = targetUrl;
      for (let hop = 0; hop <= MAX_ARCHIVE_REDIRECTS; hop += 1) {
        if (!isTrustedArchiveRedirect(currentArchiveUrl)) {
          return new Response(JSON.stringify({ error: 'Blocked untrusted archive redirect destination.' }), {
            status: 502,
            headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
          });
        }
        const parsedHost = new URL(currentArchiveUrl).hostname.toLowerCase();
        const reqHeaders: Record<string, string> = {
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'GB-Coder-IDE',
        };
        if (parsedHost === 'api.github.com') {
          reqHeaders.Authorization = `Bearer ${accessToken}`;
        }

        upstreamRes = await fetch(currentArchiveUrl, {
          method: 'GET',
          redirect: 'manual',
          headers: reqHeaders,
          signal: AbortSignal.timeout(25000),
        });

        if (upstreamRes.status >= 300 && upstreamRes.status < 400) {
          const location = upstreamRes.headers.get('location');
          if (!location) {
            return new Response(JSON.stringify({ error: 'Archive redirect missing Location header.' }), {
              status: 502,
              headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
            });
          }
          const resolvedUrl = new URL(location, currentArchiveUrl).toString();
          if (!isTrustedArchiveRedirect(resolvedUrl)) {
            return new Response(JSON.stringify({ error: 'Blocked unsafe archive redirect host.' }), {
              status: 502,
              headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
            });
          }
          currentArchiveUrl = resolvedUrl;
          continue;
        }
        break;
      }

      if (!upstreamRes) {
        return new Response(JSON.stringify({ error: 'Failed to reach GitHub archive endpoint.' }), {
          status: 502,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        });
      }

      const forwardHeaders: Record<string, string> = {
        ...CORS_HEADERS,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Type': upstreamRes.headers.get('Content-Type') || 'application/zip',
      };
      [
        'link',
        'x-github-sso',
        'x-oauth-scopes',
        'retry-after',
        'x-ratelimit-limit',
        'x-ratelimit-remaining',
        'x-ratelimit-reset',
        'x-ratelimit-used',
        'x-ratelimit-resource',
      ].forEach((h) => {
        const val = upstreamRes!.headers.get(h);
        if (val) forwardHeaders[h] = val;
      });

      if (!upstreamRes.ok) {
        const errBody = await upstreamRes.text().catch(() => '');
        return new Response(errBody || JSON.stringify({ error: `Archive download failed (${upstreamRes.status}).` }), {
          status: upstreamRes.status,
          headers: { ...forwardHeaders, 'Content-Type': 'application/json' },
        });
      }

      const declaredLen = Number(upstreamRes.headers.get('content-length') || 0);
      if (declaredLen > MAX_BODY_BYTES) {
        return new Response(JSON.stringify({ error: 'Archive exceeds 25 MB proxy limit.', code: 'ARCHIVE_RELAY_LIMIT' }), {
          status: 413,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        });
      }

      const chunks: Uint8Array[] = [];
      let totalBytes = 0;
      if (upstreamRes.body && typeof upstreamRes.body.getReader === 'function') {
        const reader = upstreamRes.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            totalBytes += value.byteLength;
            if (totalBytes > MAX_BODY_BYTES) {
              try { await reader.cancel(); } catch { /* ignore */ }
              return new Response(JSON.stringify({ error: 'Archive exceeds 25 MB proxy limit.', code: 'ARCHIVE_RELAY_LIMIT' }), {
                status: 413,
                headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
              });
            }
            chunks.push(value);
          }
        }
      } else {
        const buf = new Uint8Array(await upstreamRes.arrayBuffer());
        if (buf.byteLength > MAX_BODY_BYTES) {
          return new Response(JSON.stringify({ error: 'Archive exceeds 25 MB proxy limit.', code: 'ARCHIVE_RELAY_LIMIT' }), {
            status: 413,
            headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
          });
        }
        totalBytes = buf.byteLength;
        chunks.push(buf);
      }

      const combined = new Uint8Array(totalBytes);
      let offset = 0;
      for (const chunk of chunks) {
        combined.set(chunk, offset);
        offset += chunk.byteLength;
      }

      forwardHeaders['Content-Length'] = String(combined.byteLength);
      return new Response(combined, {
        status: 200,
        headers: forwardHeaders,
      });
    }

    upstreamRes = await fetch(targetUrl, {
      method: req.method,
      headers: {
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        Authorization: `Bearer ${accessToken}`,
        'User-Agent': 'GB-Coder-IDE',
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body || undefined,
      redirect: 'manual',
      signal: AbortSignal.timeout(15000),
    });

    if (upstreamRes.status === 401) {
      return new Response(
        JSON.stringify({
          error: 'GitHub authorization expired or was revoked. Please reconnect your GitHub account.',
          code: 'GITHUB_TOKEN_REVOKED',
          needsReconnect: true,
        }),
        {
          status: 401,
          headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
        },
      );
    }

    const responseText = await upstreamRes.text();

    const forwardHeaders: Record<string, string> = {
      ...CORS_HEADERS,
      'Content-Type': upstreamRes.headers.get('Content-Type') || 'application/json',
    };

    // Forward pagination, SSO, scope, and rate-limit headers (never tokens)
    [
      'link',
      'x-github-sso',
      'x-oauth-scopes',
      'retry-after',
      'x-ratelimit-limit',
      'x-ratelimit-remaining',
      'x-ratelimit-reset',
      'x-ratelimit-used',
      'x-ratelimit-resource',
    ].forEach((h) => {
      const val = upstreamRes!.headers.get(h);
      if (val) forwardHeaders[h] = val;
    });

    return new Response(responseText, {
      status: upstreamRes.status,
      headers: forwardHeaders,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const isTimeout = message.toLowerCase().includes('timeout') || message.toLowerCase().includes('aborted');
    return new Response(JSON.stringify({ error: `GitHub upstream request failed: ${message}` }), {
      status: isTimeout ? 504 : 502,
      headers: { ...CORS_HEADERS, 'Content-Type': 'application/json' },
    });
  }
});
