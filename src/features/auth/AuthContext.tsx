/**
 * Centralized Authentication Context & State Management for GB Coder.
 *
 * Coordinates session lifecycle, user profiles, guest mode continuity,
 * and authentication state changes.
 *
 * Hardened Phase 2.1 & 2.2 Behaviors:
 * - Purely synchronous onAuthStateChange handler (eliminates async/await deadlock risks).
 * - Race-condition and stale-profile prevention via request ID tokens.
 * - Profile fetching isolated into a dedicated lifecycle effect keyed strictly to userId
 *   (eliminates redundant PostgREST calls on token refresh or re-render).
 * - Immediate profile teardown on sign-out to prevent stale user profile leaks.
 */
import React, {
  createContext,
  useContext,
  useEffect,
  useState,
  useCallback,
  useMemo,
  useRef,
} from 'react';
import type { Session, User } from '@supabase/supabase-js';
import type { UserProfile, UpdateProfileInput } from '../../services/auth/profileService';
import { isSupabaseConfigured } from '../../services/auth/supabaseConfig';
import { hydrateThemeFromCloud, registerCloudThemeWriter } from '../../hooks/useTheme';
const clearAccountBrowserCacheDeferred = () => {
  void import('../../services/import/githubBrowserService')
    .then(({ clearAccountBrowserCache }) => clearAccountBrowserCache())
    .catch(() => {});
};

export type AuthStatus =
  | 'initializing'
  | 'guest'
  | 'authenticating'
  | 'authenticated'
  | 'refreshing'
  | 'error'
  | 'temporarily_unavailable';

export interface AuthContextValue {
  status: AuthStatus;
  user: User | null;
  profile: UserProfile | null;
  session: Session | null;
  isConfigured: boolean;
  isProfilePersistent: boolean;
  profileSyncError: string | null;
  error: string | null;
  signInWithGitHub: (returnPath?: string) => Promise<{ error: string | null }>;
  signOut: () => Promise<{ error: string | null }>;
  refreshProfile: () => Promise<void>;
  repairProfile: () => Promise<void>;
  updateProfile: (updates: UpdateProfileInput) => Promise<{ profile: UserProfile | null; error: string | null }>;
  clearError: () => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export interface AuthProviderProps {
  children: React.ReactNode;
}

export const AuthProvider: React.FC<AuthProviderProps> = ({ children }) => {
  const [status, setStatus] = useState<AuthStatus>('initializing');
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [error, setError] = useState<string | null>(null);

  const profileRequestIdRef = useRef<number>(0);
  const userRef = useRef<User | null>(user);
  userRef.current = user;

  const configured = useMemo(() => isSupabaseConfigured(), []);
  const userId = user?.id;

  // Initialize session and restore authentication
  useEffect(() => {
    let isCancelled = false;
    let unsubscribe: (() => void) | null = null;

    if (!configured) {
      setStatus('guest');
      return;
    }

    const initAuth = async () => {
      try {
        const { getCurrentSession, subscribeToAuthState } = await import(
          '../../services/auth/authService'
        );
        if (isCancelled) return;

        // Subscribe to auth state updates.
        // CRITICAL: Callback is PURELY SYNCHRONOUS to prevent Supabase GoTrue lock deadlocks.
        unsubscribe = subscribeToAuthState((event, newSession) => {
          if (isCancelled) return;

          if (event === 'SIGNED_IN' || event === 'USER_UPDATED') {
            if (newSession?.user) {
              const prevId = userRef.current?.id;
              if (prevId && prevId !== newSession.user.id) {
                clearAccountBrowserCacheDeferred();
              }
              setSession(newSession);
              setUser(newSession.user);
              setStatus('authenticated');
              setError(null);
            } else {
              clearAccountBrowserCacheDeferred();
              profileRequestIdRef.current += 1;
              setSession(null);
              setUser(null);
              setProfile(null);
              setStatus('guest');
            }
          } else if (event === 'TOKEN_REFRESHED') {
            if (newSession) {
              setSession(newSession);
              if (newSession.user) {
                setUser(newSession.user);
              }
            }
          } else if (event === 'SIGNED_OUT') {
            clearAccountBrowserCacheDeferred();
            profileRequestIdRef.current += 1;
            setSession(null);
            setUser(null);
            setProfile(null);
            setStatus('guest');
            setError(null);
          }
        });

        const initialSession = await getCurrentSession();
        if (isCancelled) return;

        if (initialSession?.user) {
          setSession(initialSession);
          setUser(initialSession.user);
          setStatus('authenticated');
        } else {
          setStatus('guest');
        }
      } catch (initErr) {
        if (!isCancelled) {
          console.warn('[AuthProvider] Auth session initialization failed (degraded to guest):', initErr);
          setStatus('guest');
        }
      }
    };

    void initAuth();

    return () => {
      isCancelled = true;
      unsubscribe?.();
    };
  }, [configured]);

  // Dedicated effect for asynchronous user profile fetching with request token cancellation.
  // Keyed strictly to userId so token refreshes and shallow user clones do NOT re-trigger
  // redundant PostgREST queries.
  useEffect(() => {
    if (!userId) {
      setProfile(null);
      return;
    }

    const currentUser = userRef.current;
    if (!currentUser) return;

    const currentReqId = ++profileRequestIdRef.current;
    let isCancelled = false;

    const fetchProfile = async () => {
      try {
        const { getOrCreateProfile } = await import('../../services/auth/profileService');
        const userProfile = await getOrCreateProfile(currentUser);
        if (!isCancelled && profileRequestIdRef.current === currentReqId) {
          setProfile(userProfile);
        }
      } catch (profileErr) {
        if (!isCancelled && profileRequestIdRef.current === currentReqId) {
          console.warn('[AuthProvider] Profile load deferred:', profileErr);
        }
      }
    };

    const cloudTheme = currentUser.user_metadata?.gb_coder_theme;
    if (cloudTheme === 'dark' || cloudTheme === 'light') {
      hydrateThemeFromCloud(cloudTheme);
    }

    registerCloudThemeWriter(async (nextTheme) => {
      const { getSupabaseClient } = await import('../../services/auth/supabaseClient');
      const client = getSupabaseClient();
      if (!client) return;
      await client.auth.updateUser({ data: { gb_coder_theme: nextTheme } });
    });

    void fetchProfile();

    return () => {
      isCancelled = true;
      registerCloudThemeWriter(null);
    };
  }, [userId]);

  const signInWithGitHub = useCallback(
    async (returnPath?: string): Promise<{ error: string | null }> => {
      setError(null);
      if (!configured) {
        const msg = 'Authentication service is not configured. Please supply Supabase environment variables.';
        setError(msg);
        return { error: msg };
      }

      setStatus('authenticating');
      const { signInWithGitHub: authSignInWithGitHub } = await import(
        '../../services/auth/authService'
      );
      const result = await authSignInWithGitHub({ returnPath });

      if (result.error) {
        setError(result.error);
        setStatus(user ? 'authenticated' : 'guest');
        return { error: result.error };
      }

      return { error: null };
    },
    [configured, user],
  );

  const signOut = useCallback(async (): Promise<{ error: string | null }> => {
    setError(null);
    clearAccountBrowserCacheDeferred();
    profileRequestIdRef.current += 1;
    setSession(null);
    setUser(null);
    setProfile(null);
    setStatus('guest');

    try {
      const { signOutUser: authSignOutUser } = await import('../../services/auth/authService');
      const result = await authSignOutUser();
      return result;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Sign out failed';
      setError(msg);
      return { error: msg };
    }
  }, []);

  const refreshProfile = useCallback(async (): Promise<void> => {
    const currentUser = userRef.current;
    if (!currentUser) return;
    const currentReqId = ++profileRequestIdRef.current;
    try {
      const { getOrCreateProfile } = await import('../../services/auth/profileService');
      const refreshed = await getOrCreateProfile(currentUser);
      if (profileRequestIdRef.current === currentReqId) {
        setProfile(refreshed);
      }
    } catch (err) {
      console.warn('[AuthProvider] Failed to refresh profile:', err);
    }
  }, []);

  const repairProfile = useCallback(async (): Promise<void> => {
    const currentUser = userRef.current;
    if (!currentUser) return;
    const currentReqId = ++profileRequestIdRef.current;
    try {
      const { repairProfile: apiRepairProfile } = await import('../../services/auth/profileService');
      const repaired = await apiRepairProfile(currentUser);
      if (profileRequestIdRef.current === currentReqId) {
        setProfile(repaired);
      }
    } catch (err) {
      console.warn('[AuthProvider] Failed to repair profile:', err);
    }
  }, []);

  const updateProfile = useCallback(
    async (updates: UpdateProfileInput): Promise<{ profile: UserProfile | null; error: string | null }> => {
      if (!user) {
        return { profile: null, error: 'Cannot update profile: not signed in' };
      }

      const { updateProfile: apiUpdateProfile } = await import('../../services/auth/profileService');
      const result = await apiUpdateProfile(user.id, updates);
      if (result.profile) {
        setProfile(result.profile);
      }
      return result;
    },
    [user],
  );

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  const isProfilePersistent = Boolean(profile?.is_persistent);
  const profileSyncError = profile?.sync_error ?? null;

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      user,
      profile,
      session,
      isConfigured: configured,
      isProfilePersistent,
      profileSyncError,
      error,
      signInWithGitHub,
      signOut,
      refreshProfile,
      repairProfile,
      updateProfile,
      clearError,
    }),
    [
      status,
      user,
      profile,
      session,
      configured,
      isProfilePersistent,
      profileSyncError,
      error,
      signInWithGitHub,
      signOut,
      refreshProfile,
      repairProfile,
      updateProfile,
      clearError,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = (): AuthContextValue => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
