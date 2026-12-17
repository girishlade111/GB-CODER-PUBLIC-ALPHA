/**
 * Supabase Client Initialization and Configuration for GB Coder.
 *
 * Provides a hardened singleton client instance for Supabase Authentication
 * and PostgreSQL database interactions.
 *
 * Security Constraints:
 * - Public/publishable key only. Never expose SUPABASE_SERVICE_ROLE_KEY or SUPABASE_SECRET_KEY.
 * - Graceful fallback when configuration is absent or invalid (Guest Mode continues).
 * - PKCE authentication flow enforced.
 * - Single client instance across application runtime.
 */
import { createClient, SupabaseClient } from '@supabase/supabase-js';
import {
  getSupabaseConfig,
  isServiceRoleOrSecretKey,
  isValidConfigValue,
  isValidHttpUrl,
  SUPABASE_AUTH_OPTIONS,
  SUPABASE_AUTH_STORAGE_KEY,
  type SupabaseConfig,
} from './supabaseConfig';

export {
  getSupabaseConfig,
  isServiceRoleOrSecretKey,
  isValidConfigValue,
  isValidHttpUrl,
  SUPABASE_AUTH_OPTIONS,
  SUPABASE_AUTH_STORAGE_KEY,
  type SupabaseConfig,
};

let cachedClient: SupabaseClient | null = null;
let mockClientOverride: SupabaseClient | null = null;

/**
 * True when valid Supabase URL and public publishable/anon key are present.
 */
export const isSupabaseConfigured = (): boolean => {
  if (mockClientOverride) return true;
  return getSupabaseConfig().isConfigured;
};

/**
 * Returns the singleton Supabase client instance, or null if configuration is absent.
 * Uses the official Supabase publishable key with createClient().
 */
export const getSupabaseClient = (): SupabaseClient | null => {
  if (mockClientOverride) {
    return mockClientOverride;
  }

  if (cachedClient) {
    return cachedClient;
  }

  const { url, publishableKey, isConfigured } = getSupabaseConfig();

  if (!isConfigured || !url || !publishableKey) {
    return null;
  }

  cachedClient = createClient(url, publishableKey, {
    auth: SUPABASE_AUTH_OPTIONS,
  });

  return cachedClient;
};

/**
 * Test helper: injects a mock SupabaseClient or null to reset.
 * Strictly for automated testing; never used in production.
 */
export const _setMockSupabaseClient = (client: SupabaseClient | null): void => {
  mockClientOverride = client;
};

/**
 * Reset cached singleton instance (useful during testing or runtime config reload).
 */
export const _resetSupabaseClient = (): void => {
  cachedClient = null;
  mockClientOverride = null;
};
