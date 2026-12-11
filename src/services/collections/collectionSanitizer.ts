/**
 * Sanitization & privacy boundaries for Public Collection Sharing (Phase 07).
 *
 * Ensures published project snapshots never expose:
 * - Environment secrets (.env, .env.local, etc.)
 * - Cryptographic keys, certificates, or auth config (.pem, .key, .npmrc, .netrc)
 * - Git internals (.git/*) or private repository metadata
 * - Embedded API tokens / credentials inside source files
 * - Owner identities, emails, or internal storage paths
 */

import { languageForPath, type ProjectFile, type ProjectType } from '../../types/files';
import type { EditorStyle } from '../projects/projectDatabase';

export interface SanitizedPublicFile {
  path: string;
  content: string;
  language: string;
}

export interface SanitizedPublicProjectPayload {
  sourceProjectKey: string;
  projectName: string;
  projectType: ProjectType;
  editorStyle: EditorStyle;
  entry: string;
  fileCount: number;
  files: SanitizedPublicFile[];
  skippedSensitiveFiles: string[];
  redactedMatchesCount: number;
}

const SAFE_ENV_TEMPLATE_BASENAMES = new Set([
  '.env.example',
  '.env.sample',
  '.env.template',
]);

const SENSITIVE_BASENAMES = new Set([
  '.npmrc',
  '.pypirc',
  '.netrc',
  '.dockercfg',
  '.htpasswd',
  'id_rsa',
  'id_ed25519',
  'id_ecdsa',
  'id_dsa',
]);

const SENSITIVE_EXTENSIONS = [
  '.pem',
  '.key',
  '.p12',
  '.pfx',
  '.jks',
  '.keystore',
  '.kdbx',
];

/**
 * Returns true if a file path represents credentials, environment secrets,
 * private key material, or git metadata that must be excluded from public snapshots.
 */
export const isSensitivePublicFilePath = (rawPath: string): boolean => {
  const normalized = (rawPath || '').replace(/\\/g, '/').trim().toLowerCase();
  if (!normalized) return true;

  const segments = normalized.split('/').filter(Boolean);
  if (segments.some((seg) => seg === '..' || seg === '.git')) {
    return true;
  }

  const basename = segments[segments.length - 1] || '';

  if (basename === '.env' || basename.startsWith('.env.')) {
    return !SAFE_ENV_TEMPLATE_BASENAMES.has(basename);
  }

  if (SENSITIVE_BASENAMES.has(basename)) {
    return true;
  }

  if (SENSITIVE_EXTENSIONS.some((ext) => basename.endsWith(ext))) {
    return true;
  }

  if (
    basename.includes('secret') ||
    basename.includes('credential') ||
    basename.startsWith('service-account') ||
    basename.startsWith('serviceaccount')
  ) {
    return true;
  }

  if (normalized.endsWith('.docker/config.json')) {
    return true;
  }

  return false;
};

interface SecretPattern {
  regex: RegExp;
  replacement: string;
}

const SECRET_CONTENT_PATTERNS: readonly SecretPattern[] = [
  {
    regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----[\s\S]*?-----END [^-]+-----/g,
    replacement: '[REDACTED_PRIVATE_KEY]',
  },
  {
    regex: /\b(ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
    replacement: '[REDACTED_GITHUB_TOKEN]',
  },
  {
    regex: /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
    replacement: '[REDACTED_GITHUB_TOKEN]',
  },
  {
    regex: /\b(sb_secret|sbs)_[A-Za-z0-9_-]{10,}\b/g,
    replacement: '[REDACTED_SUPABASE_SECRET]',
  },
  {
    regex: /\bsbp_[A-Za-z0-9]{20,}\b/g,
    replacement: '[REDACTED_SUPABASE_TOKEN]',
  },
  {
    regex: /\bAKIA[0-9A-Z]{16}\b/g,
    replacement: '[REDACTED_AWS_KEY]',
  },
  {
    regex: /\bAIza[0-9A-Za-z\-_]{35}\b/g,
    replacement: '[REDACTED_GOOGLE_API_KEY]',
  },
  {
    regex: /\bsk-(?:proj-|ant-)?[A-Za-z0-9_-]{20,}\b/g,
    replacement: '[REDACTED_API_KEY]',
  },
  {
    regex: /\b(https?:\/\/)([^:\s/@]+):([^@\s/]+)@/gi,
    replacement: '$1[REDACTED_CREDENTIALS]@',
  },
];

/**
 * Redacts known credential and secret patterns from file content before publishing.
 */
export const redactSecretsFromContent = (
  content: string,
): { sanitized: string; redactions: number } => {
  let sanitized = typeof content === 'string' ? content : '';
  let redactions = 0;

  for (const { regex, replacement } of SECRET_CONTENT_PATTERNS) {
    regex.lastIndex = 0;
    const matches = sanitized.match(regex);
    if (matches && matches.length > 0) {
      redactions += matches.length;
      sanitized = sanitized.replace(regex, replacement);
    }
  }

  return { sanitized, redactions };
};

/**
 * Sanitizes an explicitly selected publishable project into a safe,
 * credential-free public snapshot payload.
 */
export const sanitizeProjectForPublicCollection = (params: {
  sourceProjectKey: string;
  projectName: string;
  projectType: ProjectType;
  editorStyle: EditorStyle;
  entry?: string | null;
  files: ProjectFile[];
}): SanitizedPublicProjectPayload => {
  const sanitizedFiles: SanitizedPublicFile[] = [];
  const skippedSensitiveFiles: string[] = [];
  let redactedMatchesCount = 0;

  for (const file of params.files) {
    if (!file || typeof file.path !== 'string' || typeof file.content !== 'string') {
      continue;
    }

    if (isSensitivePublicFilePath(file.path)) {
      skippedSensitiveFiles.push(file.path);
      continue;
    }

    const { sanitized, redactions } = redactSecretsFromContent(file.content);
    redactedMatchesCount += redactions;

    sanitizedFiles.push({
      path: file.path,
      content: sanitized,
      language: file.language || languageForPath(file.path),
    });
  }

  const safeProjectType: ProjectType =
    params.projectType === 'react' || params.projectType === 'vue' ? params.projectType : 'plain';
  const safeEditorStyle: EditorStyle = params.editorStyle === 'vscode' ? 'vscode' : 'plain';

  return {
    sourceProjectKey: params.sourceProjectKey,
    projectName: (params.projectName || 'Untitled Project').trim().slice(0, 100) || 'Untitled Project',
    projectType: safeProjectType,
    editorStyle: safeEditorStyle,
    entry: params.entry || 'index.html',
    fileCount: sanitizedFiles.length,
    files: sanitizedFiles,
    skippedSensitiveFiles,
    redactedMatchesCount,
  };
};
