/**
 * Security & Validation Helpers for GB Coder Production Reliability Health Monitor
 *
 * Enforces:
 * - Strict host allowlist for target URLs and Vercel Protection Bypass headers
 * - Project-scoped *.vercel.app preview hostname matching (no wildcard *.vercel.app)
 * - HTTPS requirement when bypass authentication is active
 * - Rejection of embedded userinfo or credential query parameters
 * - Manual redirect validation preventing bypass-token forwarding to untrusted hosts
 * - Explicit BLOCKED / AUTHENTICATION_REQUIRED classification on auth walls
 * - Secret and credential redaction for logs, reports, and summaries
 */

export const PRODUCTION_HOSTS = new Set(['code.ladestack.in']);
export const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

const APPROVED_VERCEL_PREVIEW_PATTERNS = [
  /^gb-coder-public-alpha\.vercel\.app$/,
  /^gb-coder-public-alpha-girishlade111-gmailcoms-projects\.vercel\.app$/,
  /^gb-coder-public-alpha-[a-z0-9]{8,12}\.vercel\.app$/,
  /^gb-coder-public-alpha-[a-z0-9-]+-girishlade111-gmailcoms-projects\.vercel\.app$/,
];

const SENSITIVE_QUERY_PARAM_PATTERN =
  /^(x-vercel-protection-bypass|x-vercel-set-bypass-cookie|bypass_secret|bypass|token|access_token|refresh_token|id_token|client_secret|private_key|signing_key|secret|password|passwd|pwd|apikey|api_key|key|auth|authorization|credential|creds|session|session_id|sid|jwt|oauth|code|state|nonce|sig|signature|hmac|passphrase)$/i;

const VERCEL_AUTH_HOSTS = new Set(['vercel.com', 'www.vercel.com', 'vercel.live']);

export class SecurityValidationError extends Error {
  constructor(message, code = 'SECURITY_VALIDATION_FAILED') {
    super(message);
    this.name = 'SecurityValidationError';
    this.code = code;
  }
}

export class AuthenticationRequiredError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AuthenticationRequiredError';
    this.code = 'AUTHENTICATION_REQUIRED';
    this.statusCategory = 'BLOCKED';
  }
}

function normalizeApprovedHostsSet(approvedPreviewHosts) {
  if (!approvedPreviewHosts) return null;
  if (approvedPreviewHosts instanceof Set) {
    return new Set(Array.from(approvedPreviewHosts, (h) => String(h).toLowerCase()));
  }
  if (Array.isArray(approvedPreviewHosts)) {
    return new Set(approvedPreviewHosts.map((h) => String(h).toLowerCase()));
  }
  return null;
}

/**
 * Checks whether a hostname is an explicitly approved GB Coder Vercel Preview deployment host.
 * Rejects unrelated *.vercel.app projects and third-party domains.
 */
export function isApprovedBypassHost(hostname, approvedPreviewHosts = null) {
  if (typeof hostname !== 'string' || !hostname) return false;
  const host = hostname.toLowerCase();

  const customSet = normalizeApprovedHostsSet(approvedPreviewHosts);
  if (customSet && customSet.has(host)) {
    return true;
  }

  return APPROVED_VERCEL_PREVIEW_PATTERNS.some((pattern) => pattern.test(host));
}

/**
 * Redacts secrets, headers, credential query strings, and optional literal secret values.
 */
export function redactSecrets(str, extraSecrets = []) {
  if (typeof str !== 'string') return str;

  let out = str
    .replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)([^/@\s]+)@/gi, '$1[REDACTED]@')
    .replace(/(bearer\s+)[a-zA-Z0-9_\-\.]+/gi, '$1[REDACTED]')
    .replace(/(x-vercel-protection-bypass:\s*)[a-zA-Z0-9_-]+/gi, '$1[REDACTED]')
    .replace(/(x-vercel-set-bypass-cookie:\s*)[^,\s}]+/gi, '$1[REDACTED]')
    .replace(
      /(x-vercel-protection-bypass|bypass_secret|bypass|access_token|refresh_token|secret|token|password|passwd|pwd|apikey|api_key|auth|credential)(\s*[:=]\s*)["']?[^"'\s,&}]+/gi,
      '$1$2[REDACTED]',
    );

  for (const secret of extraSecrets) {
    if (typeof secret === 'string' && secret.length >= 4) {
      out = out.split(secret).join('[REDACTED]');
      const encoded = encodeURIComponent(secret);
      if (encoded && encoded !== secret) {
        out = out.split(encoded).join('[REDACTED]');
      }
    }
  }

  return out;
}

/**
 * Removes embedded userinfo, fragments, and all query parameter values before logging or persisting a URL.
 */
export function sanitizeTargetUrl(rawUrl, extraSecrets = []) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return '';
  const trimmed = rawUrl.trim().replace(/\/+$/, '');

  try {
    const parsed = new URL(trimmed);
    parsed.username = '';
    parsed.password = '';
    parsed.hash = '';

    for (const key of Array.from(parsed.searchParams.keys())) {
      parsed.searchParams.set(key, 'REDACTED');
    }

    const sanitized = parsed.toString().replace(/\/+$/, '');
    return redactSecrets(sanitized, extraSecrets);
  } catch {
    return redactSecrets(trimmed, extraSecrets);
  }
}

/**
 * Validates the target URL and determines whether Vercel Protection Bypass headers
 * are permitted for this target. Rejects untrusted hosts, embedded credentials,
 * and non-HTTPS targets when bypass auth is active.
 */
export function validateTargetUrl(rawTargetUrl, options = {}) {
  const {
    bypassSecret = '',
    approvedPreviewHosts = null,
    requireHttpsForBypass = true,
  } = options;

  const trimmed = typeof rawTargetUrl === 'string' ? rawTargetUrl.trim() : '';
  if (!trimmed) {
    throw new SecurityValidationError('Target URL is empty', 'INVALID_TARGET_URL');
  }

  let parsed;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new SecurityValidationError('Invalid target URL syntax', 'INVALID_TARGET_URL');
  }

  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new SecurityValidationError(`Unsupported target URL protocol: ${parsed.protocol}`, 'INVALID_PROTOCOL');
  }

  if (parsed.username || parsed.password) {
    throw new SecurityValidationError(
      'Embedded userinfo credentials are not permitted in target URL',
      'EMBEDDED_CREDENTIALS',
    );
  }

  for (const key of parsed.searchParams.keys()) {
    if (SENSITIVE_QUERY_PARAM_PATTERN.test(key)) {
      throw new SecurityValidationError(
        `Credential query parameter "${key}" is not permitted in target URL`,
        'EMBEDDED_CREDENTIALS',
      );
    }
  }

  const host = parsed.hostname.toLowerCase();
  const isProdHost = PRODUCTION_HOSTS.has(host);
  const isPreviewHost = isApprovedBypassHost(host, approvedPreviewHosts);
  const isLoopback = LOOPBACK_HOSTS.has(host);
  const hasBypassSecret = typeof bypassSecret === 'string' && bypassSecret.trim().length > 0;

  if (hasBypassSecret && requireHttpsForBypass && parsed.protocol !== 'https:') {
    throw new SecurityValidationError(
      'Non-HTTPS target URL rejected while Vercel bypass authentication is configured',
      'HTTPS_REQUIRED',
    );
  }

  if (!isProdHost && !isPreviewHost) {
    if (isLoopback && !hasBypassSecret && parsed.protocol === 'http:') {
      return {
        targetUrl: `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, ''),
        origin: parsed.origin,
        hostname: host,
        protocol: parsed.protocol,
        isProduction: false,
        isPreview: false,
        useBypass: false,
        bypassSecret: '',
        approvedPreviewHosts,
      };
    }

    throw new SecurityValidationError(
      `Untrusted target host "${host}" rejected before sending requests`,
      'UNTRUSTED_HOST',
    );
  }

  if (!isProdHost && parsed.protocol !== 'https:') {
    throw new SecurityValidationError(
      `HTTPS is required for preview target host "${host}"`,
      'HTTPS_REQUIRED',
    );
  }

  // Production custom domain checks must operate without attaching any bypass secret.
  const useBypass = Boolean(isPreviewHost && !isProdHost && hasBypassSecret);

  return {
    targetUrl: `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, ''),
    origin: parsed.origin,
    hostname: host,
    protocol: parsed.protocol,
    isProduction: isProdHost,
    isPreview: isPreviewHost,
    useBypass,
    bypassSecret: useBypass ? bypassSecret.trim() : '',
    approvedPreviewHosts,
  };
}

function isVercelAuthWall(urlObj, status, headers, bodyText = '') {
  if (urlObj && VERCEL_AUTH_HOSTS.has(urlObj.hostname.toLowerCase()) && urlObj.pathname.startsWith('/sso-api')) {
    return true;
  }
  if (status === 401 || status === 403) {
    const serverHeader = (headers?.get?.('server') || '').toLowerCase();
    const hasVercelId = Boolean(headers?.get?.('x-vercel-id'));
    if (
      hasVercelId ||
      serverHeader.includes('vercel') ||
      /authentication required|vercel authentication|vercel\.com\/sso-api/i.test(bodyText)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Executes an HTTP GET with manual redirect handling so bypass headers are
 * only attached to the validated target host over HTTPS and never forwarded
 * across redirects to untrusted destinations.
 */
export async function safeFetchWithValidation(requestUrl, targetConfig, options = {}) {
  const {
    fetchImpl = fetch,
    maxRedirects = 5,
    extraHeaders = {},
  } = options;

  let currentUrl = requestUrl;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const parsed = new URL(currentUrl);
    const currentHost = parsed.hostname.toLowerCase();

    const canAttachBypass = Boolean(
      targetConfig.useBypass &&
      targetConfig.bypassSecret &&
      parsed.protocol === 'https:' &&
      currentHost === targetConfig.hostname &&
      isApprovedBypassHost(currentHost, targetConfig.approvedPreviewHosts),
    );

    const headers = {
      'User-Agent': 'GBCoder-HealthMonitor/1.0',
      ...extraHeaders,
    };

    if (canAttachBypass) {
      headers['x-vercel-protection-bypass'] = targetConfig.bypassSecret;
    }

    const res = await fetchImpl(currentUrl, {
      method: 'GET',
      headers,
      redirect: 'manual',
    });

    if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get('location');
      if (!location) {
        throw new Error(`HTTP ${res.status} redirect without Location header at ${sanitizeTargetUrl(currentUrl)}`);
      }

      const nextUrl = new URL(location, currentUrl);
      const nextHost = nextUrl.hostname.toLowerCase();

      if (isVercelAuthWall(nextUrl, res.status, res.headers)) {
        throw new AuthenticationRequiredError(
          `AUTHENTICATION_REQUIRED: Protected deployment at ${targetConfig.hostname} redirected to Vercel SSO (${nextUrl.origin}${nextUrl.pathname}).`,
        );
      }

      const sameOrigin = nextUrl.origin === targetConfig.origin;
      const protocolOk = targetConfig.useBypass ? nextUrl.protocol === 'https:' : nextUrl.protocol === parsed.protocol;

      if (!sameOrigin || !protocolOk) {
        throw new SecurityValidationError(
          `Blocked redirect from ${parsed.origin} to untrusted destination ${nextUrl.origin} (bypass header never forwarded)`,
          'UNTRUSTED_REDIRECT',
        );
      }

      currentUrl = nextUrl.toString();
      continue;
    }

    if (res.status === 401 || res.status === 403) {
      let bodySnippet = '';
      try {
        bodySnippet = (await res.text()).slice(0, 1024);
      } catch {
        // ignore read error
      }
      if (targetConfig.isPreview || isVercelAuthWall(parsed, res.status, res.headers, bodySnippet)) {
        throw new AuthenticationRequiredError(
          `AUTHENTICATION_REQUIRED: Protected deployment at ${targetConfig.hostname} returned HTTP ${res.status}.`,
        );
      }
    }

    return res;
  }

  throw new Error(`Exceeded maximum redirects (${maxRedirects}) fetching ${sanitizeTargetUrl(requestUrl)}`);
}

/**
 * Configures Playwright route interception so:
 * - Bypass headers are ONLY attached to HTTPS requests matching the validated preview host.
 * - Top-level frame navigations to Vercel SSO or untrusted external hosts are blocked and flagged.
 */
export async function configurePlaywrightBypassRouting(page, targetConfig, onAuthBlocked = null) {
  await page.route('**/*', async (route) => {
    const req = route.request();
    let reqUrl;
    try {
      reqUrl = new URL(req.url());
    } catch {
      await route.fallback();
      return;
    }

    const reqHost = reqUrl.hostname.toLowerCase();
    const isMainNavigation = req.isNavigationRequest() && req.frame() === page.mainFrame();

    if (isMainNavigation && isVercelAuthWall(reqUrl, 0, null)) {
      if (typeof onAuthBlocked === 'function') {
        onAuthBlocked(
          new AuthenticationRequiredError(
            `AUTHENTICATION_REQUIRED: Browser navigated to Vercel SSO gate (${reqUrl.origin}${reqUrl.pathname}).`,
          ),
        );
      }
      await route.abort('accessdenied');
      return;
    }

    if (isMainNavigation && reqUrl.origin !== targetConfig.origin) {
      if (typeof onAuthBlocked === 'function') {
        onAuthBlocked(
          new SecurityValidationError(
            `Blocked untrusted browser navigation redirect to ${reqUrl.origin}`,
            'UNTRUSTED_REDIRECT',
          ),
        );
      }
      await route.abort('blockedbyclient');
      return;
    }

    const shouldAttachBypass = Boolean(
      targetConfig.useBypass &&
      targetConfig.bypassSecret &&
      reqUrl.protocol === 'https:' &&
      reqUrl.origin === targetConfig.origin &&
      isApprovedBypassHost(reqHost, targetConfig.approvedPreviewHosts),
    );

    if (shouldAttachBypass) {
      const headers = {
        ...req.headers(),
        'x-vercel-protection-bypass': targetConfig.bypassSecret,
      };
      await route.fallback({ headers });
      return;
    }

    await route.fallback();
  });
}

/**
 * Recursively redacts secret values across all string properties of a diagnostic report object.
 */
export function redactReportObject(value, extraSecrets = []) {
  if (typeof value === 'string') {
    return redactSecrets(value, extraSecrets);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactReportObject(item, extraSecrets));
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = redactReportObject(v, extraSecrets);
    }
    return out;
  }
  return value;
}
