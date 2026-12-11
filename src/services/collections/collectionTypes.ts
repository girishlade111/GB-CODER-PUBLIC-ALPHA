/**
 * Shared types, validation rules, and visual metadata catalogs for
 * GB Coder Project Collections (Phase 07).
 */

export type CollectionVisibility = 'private' | 'public';

export type CollectionIconKey =
  | 'folder'
  | 'layers'
  | 'code'
  | 'rocket'
  | 'sparkles'
  | 'book'
  | 'globe'
  | 'box'
  | 'terminal'
  | 'cpu';

export type CollectionColorKey =
  | 'accent'
  | 'teal'
  | 'amber'
  | 'neutral'
  | 'success'
  | 'danger';

export const COLLECTION_ICON_KEYS: readonly CollectionIconKey[] = [
  'folder',
  'layers',
  'code',
  'rocket',
  'sparkles',
  'book',
  'globe',
  'box',
  'terminal',
  'cpu',
] as const;

export const COLLECTION_COLOR_KEYS: readonly CollectionColorKey[] = [
  'accent',
  'teal',
  'amber',
  'neutral',
  'success',
  'danger',
] as const;

export const COLLECTION_NAME_MAX_LENGTH = 100;
export const COLLECTION_DESCRIPTION_MAX_LENGTH = 500;
export const COLLECTION_SLUG_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/;

export interface CollectionRecord {
  id: string;
  name: string;
  description: string;
  icon: CollectionIconKey;
  color: CollectionColorKey;
  visibility: CollectionVisibility;
  publicSlug: string | null;
  cloudId: string | null;
  lastSyncedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface CollectionMembershipRecord {
  collectionId: string;
  projectId: string;
  addedAt: number;
  position: number;
  /** Explicit per-project opt-in for public collection sharing. Defaults to false. */
  publishable: boolean;
}

export interface CollectionWithItems {
  collection: CollectionRecord;
  items: CollectionMembershipRecord[];
}

export interface NewCollectionInput {
  name: string;
  description?: string;
  icon?: CollectionIconKey;
  color?: CollectionColorKey;
  projectIds?: string[];
}

export interface CollectionValidationResult {
  valid: boolean;
  error?: string;
  isDuplicate?: boolean;
}

export const sanitizeCollectionIcon = (value: unknown): CollectionIconKey =>
  typeof value === 'string' && (COLLECTION_ICON_KEYS as readonly string[]).includes(value)
    ? (value as CollectionIconKey)
    : 'folder';

export const sanitizeCollectionColor = (value: unknown): CollectionColorKey =>
  typeof value === 'string' && (COLLECTION_COLOR_KEYS as readonly string[]).includes(value)
    ? (value as CollectionColorKey)
    : 'accent';

export const sanitizeCollectionDescription = (value: unknown): string => {
  if (typeof value !== 'string') return '';
  const cleaned = Array.from(value)
    .filter((c) => {
      const code = c.charCodeAt(0);
      return code === 10 || (code >= 32 && code !== 127);
    })
    .join('')
    .trim();
  return cleaned.slice(0, COLLECTION_DESCRIPTION_MAX_LENGTH);
};

export const validateCollectionName = (
  name: string,
  existingCollections: CollectionRecord[] = [],
  currentCollectionId?: string,
): CollectionValidationResult => {
  const trimmed = (name ?? '').trim();
  if (!trimmed) {
    return { valid: false, error: 'Collection name cannot be empty.' };
  }
  if (trimmed.length > COLLECTION_NAME_MAX_LENGTH) {
    return {
      valid: false,
      error: `Collection name must be ${COLLECTION_NAME_MAX_LENGTH} characters or fewer.`,
    };
  }
  const hasControlChar = Array.from(trimmed).some((c) => {
    const code = c.charCodeAt(0);
    return (code >= 0 && code <= 31) || code === 127;
  });
  if (hasControlChar) {
    return { valid: false, error: 'Collection name contains invalid control characters.' };
  }
  const isDuplicate = existingCollections.some(
    (c) =>
      c.id !== currentCollectionId &&
      c.name.trim().toLowerCase() === trimmed.toLowerCase(),
  );
  if (isDuplicate) {
    return {
      valid: true,
      isDuplicate: true,
      error: 'A collection with this name already exists.',
    };
  }
  return { valid: true };
};

export const isValidPublicSlug = (slug: unknown): slug is string =>
  typeof slug === 'string' && COLLECTION_SLUG_PATTERN.test(slug);
