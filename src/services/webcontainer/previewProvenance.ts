/**
 * Preview URL Provenance Verification
 *
 * Ensures live preview iframes and popout windows never load arbitrary URLs,
 * unsafe schemes, or the host application's own origin, and only grant
 * cross-origin-isolated / same-origin sandbox privileges when a URL originates
 * from a verified isolated WebContainer runtime origin registered for the
 * active project session.
 */

const LOOPBACK_HOSTNAMES = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);

const WEBCONTAINER_RUNTIME_SUFFIXES = [
  '.webcontainer-api.io',
  '.webcontainer.io',
  '.local-credentialless.webcontainer-api.io',
  '.local-corp.webcontainer-api.io',
];

export function normalizeOrigin(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.username || parsed.password) return null;
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function isLoopbackUrl(parsed: URL): boolean {
  return LOOPBACK_HOSTNAMES.has(parsed.hostname.toLowerCase());
}

export function isKnownWebContainerHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  return WEBCONTAINER_RUNTIME_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

/**
 * Validates that a preview URL is syntactically safe, uses HTTPS (or HTTP only
 * for loopback dev environments), carries no embedded credentials, and is
 * strictly distinct from the host application's own origin.
 */
export function isSafePreviewUrl(rawUrl: string | null | undefined, hostOrigin?: string | null): boolean {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.username || parsed.password) return false;
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && isLoopbackUrl(parsed))) {
      return false;
    }
    if (hostOrigin && parsed.origin === hostOrigin) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export interface PreviewProvenanceResult {
  allowed: boolean;
  isIsolatedRuntime: boolean;
  requiresUnsandboxedServiceWorker: boolean;
  origin: string | null;
  reason?: string;
}

/**
 * Evaluates full provenance of a candidate preview URL against the active
 * session's registered runtime server origins and known isolated runtime hosts.
 *
 * Privileged iframe capabilities (`allow="cross-origin-isolated"` and
 * unsandboxed ServiceWorker registration for `.localservice`) are only granted
 * when provenance matches an active session's verified WebContainer origin.
 */
export function evaluatePreviewProvenance(
  rawUrl: string | null | undefined,
  registeredOrigins: Iterable<string> = [],
  hostOrigin?: string | null,
): PreviewProvenanceResult {
  if (!rawUrl || typeof rawUrl !== 'string') {
    return {
      allowed: false,
      isIsolatedRuntime: false,
      requiresUnsandboxedServiceWorker: false,
      origin: null,
      reason: 'Empty preview URL.',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return {
      allowed: false,
      isIsolatedRuntime: false,
      requiresUnsandboxedServiceWorker: false,
      origin: null,
      reason: 'Malformed preview URL.',
    };
  }

  if (parsed.username || parsed.password) {
    return {
      allowed: false,
      isIsolatedRuntime: false,
      requiresUnsandboxedServiceWorker: false,
      origin: null,
      reason: 'Preview URLs with embedded credentials are blocked.',
    };
  }

  if (hostOrigin && parsed.origin === hostOrigin) {
    return {
      allowed: false,
      isIsolatedRuntime: false,
      requiresUnsandboxedServiceWorker: false,
      origin: parsed.origin,
      reason: 'Preview URL cannot share the host application origin.',
    };
  }

  const loopback = isLoopbackUrl(parsed);
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && loopback)) {
    return {
      allowed: false,
      isIsolatedRuntime: false,
      requiresUnsandboxedServiceWorker: false,
      origin: null,
      reason: 'Preview URL must use HTTPS or loopback HTTP.',
    };
  }

  const registered = new Set<string>();
  for (const candidate of registeredOrigins) {
    const norm = normalizeOrigin(candidate) || candidate;
    if (norm) registered.add(norm);
  }

  const originRegistered = registered.has(parsed.origin);
  const isolatedHost = isKnownWebContainerHost(parsed.hostname);

  const isIsolatedRuntime = isolatedHost || loopback;

  // Fail closed: preview URL must match an active registered runtime origin on a WebContainer or loopback host.
  if (!originRegistered || !isIsolatedRuntime) {
    return {
      allowed: false,
      isIsolatedRuntime: false,
      requiresUnsandboxedServiceWorker: false,
      origin: parsed.origin,
      reason: !isIsolatedRuntime
        ? 'Blocked untrusted preview host.'
        : 'Preview URL does not match an active runtime server for the current project session.',
    };
  }

  return {
    allowed: true,
    isIsolatedRuntime,
    requiresUnsandboxedServiceWorker: isolatedHost,
    origin: parsed.origin,
  };
}

export function getPreviewIframeAttributes(provenance: PreviewProvenanceResult | null | undefined): {
  allow?: string;
  sandbox?: string;
  key: string;
} {
  if (!provenance || !provenance.allowed) {
    return {
      key: 'blocked',
      sandbox: 'allow-scripts',
    };
  }
  if (provenance.requiresUnsandboxedServiceWorker) {
    return {
      key: 'wc-isolated',
      allow: provenance.isIsolatedRuntime ? 'cross-origin-isolated' : undefined,
      sandbox: undefined,
    };
  }
  return {
    key: 'sandboxed',
    allow: provenance.isIsolatedRuntime ? 'cross-origin-isolated' : undefined,
    sandbox: provenance.isIsolatedRuntime
      ? 'allow-scripts allow-same-origin allow-forms allow-modals allow-downloads'
      : 'allow-scripts allow-forms allow-modals allow-downloads',
  };
}
