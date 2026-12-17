/**
 * Pure Supabase public configuration & key validation helpers.
 * Zero dependency on `@supabase/supabase-js` so the initial bundle does not
 * block first paint on the Supabase SDK.
 */

export interface SupabaseConfig {
  url: string | null;
  publishableKey: string | null;
  anonKey: string | null;
  isConfigured: boolean;
}

export const SUPABASE_AUTH_STORAGE_KEY = 'gbcoder_supabase_auth_v1';

export const SUPABASE_AUTH_OPTIONS = {
  flowType: 'pkce' as const,
  detectSessionInUrl: false,
  persistSession: true,
  autoRefreshToken: true,
  storageKey: SUPABASE_AUTH_STORAGE_KEY,
};

const PLACEHOLDER_PREFIXES = ['your_', 'placeholder', 'dummy', 'change_me', '<'];

/**
 * Detects if a key appears to be a sensitive service_role or secret key.
 * Service role and secret keys bypass Row Level Security and must NEVER be exposed or used in the client.
 */
export const isServiceRoleOrSecretKey = (val: unknown): boolean => {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (!trimmed) return false;

  const lower = trimmed.toLowerCase();
  if (
    lower.includes('service_role') ||
    lower.includes('secret') ||
    lower.startsWith('sb_secret') ||
    lower.startsWith('sbs_')
  ) {
    return true;
  }

  try {
    const parts = trimmed.split('.');
    if (parts.length === 3) {
      const payloadBase64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const decodedJson =
        typeof atob === 'function'
          ? atob(payloadBase64)
          : typeof Buffer !== 'undefined'
          ? Buffer.from(payloadBase64, 'base64').toString('utf8')
          : '';
      if (decodedJson) {
        const payload = JSON.parse(decodedJson);
        if (payload && (payload.role === 'service_role' || payload.role === 'supabase_admin')) {
          return true;
        }
      }
    }
  } catch {
    // Non-JWT string, ignored
  }

  return false;
};

export const isValidConfigValue = (val: unknown): val is string => {
  if (typeof val !== 'string') return false;
  const trimmed = val.trim();
  if (!trimmed) return false;
  if (isServiceRoleOrSecretKey(trimmed)) return false;
  const lower = trimmed.toLowerCase();
  return !PLACEHOLDER_PREFIXES.some((prefix) => lower.startsWith(prefix));
};

export const isValidHttpUrl = (val: unknown): boolean => {
  if (!isValidConfigValue(val)) return false;
  try {
    const parsed = new URL(val);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
};

export const getSupabaseConfig = (
  customEnv?: Record<string, string | undefined>,
): SupabaseConfig => {
  const env: Record<string, string | undefined> =
    customEnv ||
    (typeof import.meta !== 'undefined' && import.meta.env
      ? (import.meta.env as unknown as Record<string, string | undefined>)
      : {});

  const url = env.VITE_SUPABASE_URL?.trim() || null;

  const rawPublishableKey = env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim() || null;
  const rawAnonKey = env.VITE_SUPABASE_ANON_KEY?.trim() || null;

  const resolvedKey =
    (isValidConfigValue(rawPublishableKey) ? rawPublishableKey : null) ||
    (isValidConfigValue(rawAnonKey) ? rawAnonKey : null) ||
    rawPublishableKey ||
    rawAnonKey ||
    null;

  const isConfigured = isValidHttpUrl(url) && isValidConfigValue(resolvedKey);

  return {
    url: isConfigured ? url : null,
    publishableKey: isConfigured ? resolvedKey : null,
    anonKey: isConfigured ? resolvedKey : null,
    isConfigured,
  };
};

export const isSupabaseConfigured = (): boolean => {
  return getSupabaseConfig().isConfigured;
};
