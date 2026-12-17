'use strict';

const PRODUCTION_ORIGINS = new Set([
  'https://code.ladestack.in',
  'https://www.code.ladestack.in',
  'https://gbcoder.com',
  'https://www.gbcoder.com',
  'https://gb-coder.vercel.app',
]);

function getConfiguredOrigins() {
  const extra = (process.env.ALLOWED_ORIGINS || process.env.ALLOWED_ORIGIN || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  return new Set([...PRODUCTION_ORIGINS, ...extra]);
}

function isAllowedOrigin(origin) {
  if (!origin || typeof origin !== 'string') return false;
  if (getConfiguredOrigins().has(origin)) return true;
  try {
    const parsed = new URL(origin);
    if (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]')
    ) {
      return true;
    }
    if (parsed.protocol === 'https:' && parsed.hostname.endsWith('.vercel.app')) {
      return true;
    }
  } catch {
    return false;
  }
  return false;
}

/**
 * Applies restrictive CORS headers when Origin matches the app allowlist.
 * Never falls back to wildcard `*` on sensitive/rate-limited proxy endpoints.
 */
function applyCorsHeaders(req, res, { methods = 'POST, OPTIONS', headers = 'Content-Type' } = {}) {
  const origin = req && req.headers ? req.headers.origin : undefined;
  if (origin && isAllowedOrigin(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', methods);
  res.setHeader('Access-Control-Allow-Headers', headers);
}

module.exports = {
  isAllowedOrigin,
  applyCorsHeaders,
};
