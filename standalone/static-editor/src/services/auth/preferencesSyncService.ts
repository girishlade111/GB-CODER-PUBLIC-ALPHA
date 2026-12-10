/**
 * Cloud User Preferences Service for Standalone Static Editor.
 *
 * Persists non-sensitive UI/editor preferences in `public.user_preferences`
 * when authenticated. Guest users remain strictly local-first.
 *
 * Security Invariant:
 * BYOK AI API keys are NEVER written to Supabase or PostgreSQL.
 */
import type { AIProviderId, AppSettings, EditorFontFamily } from '../../hooks/useSettings';
import { getSupabaseClient } from './supabaseClient';

export interface CloudUserPreferencesRecord {
  user_id: string;
  editor_font_family: EditorFontFamily;
  editor_font_size: number;
  theme: 'light' | 'dark';
  auto_run_js: boolean;
  preview_delay: number;
  voice_feedback: boolean;
  voice_continuous: boolean;
  voice_language: string;
  inline_copilot_enabled: boolean;
  ai_provider: AIProviderId;
  updated_at?: string;
}

export const sanitizePreferencesForCloud = (
  userId: string,
  settings: AppSettings,
): CloudUserPreferencesRecord => ({
  user_id: userId,
  editor_font_family: settings.editorFontFamily,
  editor_font_size: Math.min(32, Math.max(10, Math.round(settings.editorFontSize))),
  theme: settings.theme === 'dark' ? 'dark' : 'light',
  auto_run_js: Boolean(settings.autoRunJS),
  preview_delay: Math.min(5000, Math.max(0, Math.round(settings.previewDelay))),
  voice_feedback: Boolean(settings.voiceFeedback),
  voice_continuous: Boolean(settings.voiceContinuous),
  voice_language: settings.voiceLanguage || 'en-US',
  inline_copilot_enabled: Boolean(settings.inlineCopilotEnabled),
  ai_provider: settings.aiProvider || 'inception',
});

export const loadCloudPreferences = async (): Promise<Partial<AppSettings> | null> => {
  const client = getSupabaseClient();
  if (!client) return null;

  const { data: { session } } = await client.auth.getSession();
  if (!session?.user?.id) return null;

  const { data, error } = await client
    .from('user_preferences')
    .select(
      'editor_font_family, editor_font_size, theme, auto_run_js, preview_delay, voice_feedback, voice_continuous, voice_language, inline_copilot_enabled, ai_provider',
    )
    .eq('user_id', session.user.id)
    .maybeSingle();

  if (error || !data) return null;

  const row = data as CloudUserPreferencesRecord;
  return {
    editorFontFamily: row.editor_font_family,
    editorFontSize: row.editor_font_size,
    theme: 'light',
    autoRunJS: row.auto_run_js,
    previewDelay: row.preview_delay,
    voiceFeedback: row.voice_feedback,
    voiceContinuous: row.voice_continuous,
    voiceLanguage: row.voice_language,
    inlineCopilotEnabled: row.inline_copilot_enabled,
    aiProvider: row.ai_provider,
  };
};

export const saveCloudPreferences = async (
  settings: AppSettings,
): Promise<{ saved: boolean; error: string | null }> => {
  const client = getSupabaseClient();
  if (!client) {
    return { saved: false, error: 'Supabase client is not configured.' };
  }

  const { data: { session } } = await client.auth.getSession();
  if (!session?.user?.id) {
    return { saved: false, error: 'Not authenticated.' };
  }

  const payload = sanitizePreferencesForCloud(session.user.id, settings);
  const { error } = await client
    .from('user_preferences')
    .upsert(payload, { onConflict: 'user_id' });

  if (error) {
    return { saved: false, error: error.message };
  }
  return { saved: true, error: null };
};
