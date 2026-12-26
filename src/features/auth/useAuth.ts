import { createContext, useContext } from 'react';
import type { Session, User } from '@supabase/supabase-js';
import type { UserProfile, UpdateProfileInput } from '../../services/auth/profileService';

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

export const AuthContext = createContext<AuthContextValue | null>(null);

export const useAuth = (): AuthContextValue => {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};
