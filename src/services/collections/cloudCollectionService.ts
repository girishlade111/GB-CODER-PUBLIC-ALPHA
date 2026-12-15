/**
 * Optional Supabase Cloud Synchronization & Public Sharing for Project Collections (Phase 07).
 *
 * Security & Privacy Invariants:
 * - Never automatically uploads guest collections or local project source code.
 * - All write operations require an active authenticated Supabase session (auth.uid()).
 * - Private by default; public links require explicit owner action + explicit project selection.
 * - Every published project passes through `sanitizeProjectForPublicCollection` to strip
 *   credentials, `.env*` secrets, private keys, and private GitHub repository metadata.
 * - Public read-only access uses `get_public_collection_by_slug` RPC with zero enumeration
 *   and zero `owner_id` exposure, viewable without login.
 */

import { getSupabaseClient, isSupabaseConfigured } from '../auth/supabaseClient';
import {
  loadCloudProjectFiles,
  listCloudProjects,
  type CloudProjectRecord,
} from '../projects/cloudProjectService';
import { readProjectFiles, type EditorStyle, type ProjectRecord } from '../projects/projectDatabase';
import {
  getCollection,
  listCollectionItems,
  listCollections,
  restoreCollectionsBatch,
  updateCollection,
} from './collectionDatabase';
import { sanitizeProjectForPublicCollection } from './collectionSanitizer';
import {
  isValidPublicSlug,
  sanitizeCollectionColor,
  sanitizeCollectionDescription,
  sanitizeCollectionIcon,
  type CollectionColorKey,
  type CollectionIconKey,
  type CollectionMembershipRecord,
  type CollectionRecord,
  type CollectionVisibility,
} from './collectionTypes';
import type { ProjectFile, ProjectType } from '../../types/files';

export interface CloudCollectionRecord {
  id: string;
  owner_id: string;
  name: string;
  description: string;
  icon: CollectionIconKey;
  color: CollectionColorKey;
  visibility: CollectionVisibility;
  public_slug: string | null;
  revision: number;
  created_at: string;
  updated_at: string;
  published_at: string | null;
}

export interface CloudCollectionMembershipRow {
  collection_id: string;
  cloud_project_id: string;
  owner_id: string;
  position: number;
  is_publishable: boolean;
  added_at: string;
}

export interface PublicCollectionProjectView {
  id: string;
  sourceProjectKey: string;
  projectName: string;
  projectType: ProjectType;
  editorStyle: EditorStyle;
  entry: string;
  fileCount: number;
  position: number;
  files: ProjectFile[];
  publishedAt: string;
}

export interface PublicCollectionViewData {
  collection: {
    id: string;
    name: string;
    description: string;
    icon: CollectionIconKey;
    color: CollectionColorKey;
    publicSlug: string;
    publishedAt: string;
    updatedAt: string;
  };
  projects: PublicCollectionProjectView[];
}

export type PublicCollectionFetchResult =
  | { status: 'ok'; data: PublicCollectionViewData }
  | { status: 'not_found' }
  | { status: 'unconfigured' }
  | { status: 'error'; message: string };

export class CloudCollectionConflictError extends Error {
  readonly currentRevision: number;
  readonly expectedRevision: number;

  constructor(currentRevision: number, expectedRevision: number) {
    super(
      `Collection sync conflict: cloud revision is ${currentRevision}, expected ${expectedRevision}.`,
    );
    this.name = 'CloudCollectionConflictError';
    this.currentRevision = currentRevision;
    this.expectedRevision = expectedRevision;
  }
}

export class CloudCollectionOfflineError extends Error {
  constructor(message = 'Network appears offline. Local collections remain saved on this device.') {
    super(message);
    this.name = 'CloudCollectionOfflineError';
  }
}

const SLUG_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

/** Generates a URL-safe cryptographically random slug matching `^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$`. */
export const generatePublicCollectionSlug = (): string => {
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += SLUG_ALPHABET[bytes[i] % SLUG_ALPHABET.length];
  }
  return out;
};

const isLikelyNetworkFailure = (err: unknown): boolean => {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  const msg = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return (
    msg.includes('failed to fetch') ||
    msg.includes('networkerror') ||
    msg.includes('network request failed') ||
    msg.includes('fetch failed')
  );
};

const requireAuthenticatedClient = async () => {
  const client = getSupabaseClient();
  if (!client) {
    throw new Error('Supabase cloud sync is not configured.');
  }
  const {
    data: { session },
    error,
  } = await client.auth.getSession();
  if (error || !session?.user?.id) {
    throw new Error('Sign in with GitHub to sync or publish collections.');
  }
  return { client, userId: session.user.id };
};

export const isCloudCollectionsAvailable = (): boolean => isSupabaseConfigured();

/**
 * Lists all cloud collections owned by the currently authenticated user.
 * Never returns anything in guest mode.
 */
export const listCloudCollections = async (): Promise<CloudCollectionRecord[]> => {
  const client = getSupabaseClient();
  if (!client) return [];

  const {
    data: { session },
  } = await client.auth.getSession();
  if (!session?.user?.id) return [];

  const { data, error } = await client
    .from('project_collections')
    .select('*')
    .order('updated_at', { ascending: false });

  if (error) {
    console.warn('[CloudCollectionService] listCloudCollections notice:', error.message);
    return [];
  }

  return (data as CloudCollectionRecord[]) || [];
};

export interface SyncCollectionResult {
  cloudCollection: CloudCollectionRecord;
  syncedCloudProjectCount: number;
  skippedLocalOnlyCount: number;
}

/**
 * Explicitly syncs a local collection's metadata and cloud-backed project memberships
 * to Supabase for the authenticated owner. Never auto-uploads local-only project source code.
 */
export const syncCollectionToCloud = async (
  collection: CollectionRecord,
  memberships: CollectionMembershipRecord[],
  options?: { expectedRevision?: number; forceOverwrite?: boolean },
): Promise<SyncCollectionResult> => {
  const { client, userId } = await requireAuthenticatedClient();

  try {
    const cloudId = collection.cloudId || collection.id;
    const { data: existingRow, error: fetchError } = await client
      .from('project_collections')
      .select('*')
      .eq('id', cloudId)
      .maybeSingle();

    if (fetchError) {
      throw new Error(`Failed to inspect cloud collection: ${fetchError.message}`);
    }

    const existing = existingRow as CloudCollectionRecord | null;
    let savedCloud: CloudCollectionRecord;

    if (!existing) {
      const insertPayload = {
        id: cloudId,
        owner_id: userId,
        name: collection.name.trim(),
        description: sanitizeCollectionDescription(collection.description),
        icon: sanitizeCollectionIcon(collection.icon),
        color: sanitizeCollectionColor(collection.color),
        visibility: collection.visibility === 'public' && collection.publicSlug ? 'public' : 'private',
        public_slug: collection.visibility === 'public' && collection.publicSlug ? collection.publicSlug : null,
        revision: 1,
      };
      const { data: inserted, error: insertErr } = await client
        .from('project_collections')
        .insert(insertPayload)
        .select('*')
        .single();

      if (insertErr || !inserted) {
        throw new Error(`Failed to create cloud collection: ${insertErr?.message || 'Unknown error'}`);
      }
      savedCloud = inserted as CloudCollectionRecord;
    } else {
      if (
        options?.expectedRevision !== undefined &&
        !options.forceOverwrite &&
        existing.revision !== options.expectedRevision
      ) {
        throw new CloudCollectionConflictError(existing.revision, options.expectedRevision);
      }

      const nextRevision = existing.revision + 1;
      let updateQuery = client
        .from('project_collections')
        .update({
          name: collection.name.trim(),
          description: sanitizeCollectionDescription(collection.description),
          icon: sanitizeCollectionIcon(collection.icon),
          color: sanitizeCollectionColor(collection.color),
          revision: nextRevision,
        })
        .eq('id', existing.id);

      if (options?.expectedRevision !== undefined && !options.forceOverwrite) {
        updateQuery = updateQuery.eq('revision', options.expectedRevision);
      }

      const { data: updated, error: updateErr } = await updateQuery.select('*').maybeSingle();
      if (updateErr) {
        throw new Error(`Failed to update cloud collection: ${updateErr.message}`);
      }
      if (!updated) {
        const { data: latest } = await client
          .from('project_collections')
          .select('revision')
          .eq('id', existing.id)
          .maybeSingle();
        throw new CloudCollectionConflictError(
          (latest as { revision?: number } | null)?.revision ?? nextRevision,
          options?.expectedRevision ?? existing.revision,
        );
      }
      savedCloud = updated as CloudCollectionRecord;
    }

    // Sync memberships ONLY for projects that already exist in user's private cloud_projects
    const cloudProjects = await listCloudProjects();
    const cloudProjectIds = new Set(cloudProjects.map((cp) => cp.id));

    const cloudMemberRows = memberships
      .filter((m) => cloudProjectIds.has(m.projectId))
      .map((m, idx) => ({
        collection_id: savedCloud.id,
        cloud_project_id: m.projectId,
        owner_id: userId,
        position: typeof m.position === 'number' ? m.position : idx,
        is_publishable: Boolean(m.publishable),
      }));

    // Remove memberships no longer in local collection
    const { error: deleteMembersErr } = await client
      .from('collection_projects')
      .delete()
      .eq('collection_id', savedCloud.id);

    if (deleteMembersErr) {
      throw new Error(`Failed to reconcile cloud collection members: ${deleteMembersErr.message}`);
    }

    if (cloudMemberRows.length > 0) {
      const { error: upsertMembersErr } = await client
        .from('collection_projects')
        .insert(cloudMemberRows);
      if (upsertMembersErr) {
        throw new Error(`Failed to save cloud collection members: ${upsertMembersErr.message}`);
      }
    }

    const syncedAt = Date.now();
    await updateCollection(collection.id, {
      cloudId: savedCloud.id,
      lastSyncedAt: syncedAt,
    });

    return {
      cloudCollection: savedCloud,
      syncedCloudProjectCount: cloudMemberRows.length,
      skippedLocalOnlyCount: memberships.length - cloudMemberRows.length,
    };
  } catch (err) {
    if (err instanceof CloudCollectionConflictError) throw err;
    if (isLikelyNetworkFailure(err)) {
      throw new CloudCollectionOfflineError();
    }
    throw err;
  }
};

/**
 * Pulls authenticated user's cloud collections into local IndexedDB non-destructively.
 */
export const pullCloudCollectionsToLocal = async (): Promise<{
  importedCount: number;
  updatedCount: number;
}> => {
  const { client } = await requireAuthenticatedClient();

  try {
    const [{ data: cols, error: colErr }, { data: rows, error: rowsErr }] = await Promise.all([
      client.from('project_collections').select('*').order('updated_at', { ascending: false }),
      client.from('collection_projects').select('*').order('position', { ascending: true }),
    ]);

    if (colErr) throw new Error(`Failed to load cloud collections: ${colErr.message}`);
    if (rowsErr) throw new Error(`Failed to load cloud collection items: ${rowsErr.message}`);

    const cloudCols = (cols as CloudCollectionRecord[]) || [];
    const cloudRows = (rows as CloudCollectionMembershipRow[]) || [];
    const localCols = await listCollections();
    const localById = new Map(localCols.map((c) => [c.id, c]));
    const localByCloudId = new Map(
      localCols.filter((c) => c.cloudId).map((c) => [c.cloudId as string, c]),
    );

    const toStoreCols: CollectionRecord[] = [];
    const toStoreItems: CollectionMembershipRecord[] = [];
    let importedCount = 0;
    let updatedCount = 0;

    for (const cc of cloudCols) {
      const existingLocal = localById.get(cc.id) || localByCloudId.get(cc.id);
      const targetLocalId = existingLocal?.id ?? cc.id;
      const cloudUpdatedMs = new Date(cc.updated_at).getTime() || Date.now();
      const cloudCreatedMs = new Date(cc.created_at).getTime() || cloudUpdatedMs;

      if (!existingLocal) {
        importedCount += 1;
      } else if (cloudUpdatedMs > existingLocal.updatedAt) {
        updatedCount += 1;
      }

      toStoreCols.push({
        id: targetLocalId,
        name: cc.name,
        description: cc.description || '',
        icon: sanitizeCollectionIcon(cc.icon),
        color: sanitizeCollectionColor(cc.color),
        visibility: cc.visibility === 'public' ? 'public' : 'private',
        publicSlug: cc.visibility === 'public' ? cc.public_slug : null,
        cloudId: cc.id,
        lastSyncedAt: Date.now(),
        createdAt: existingLocal?.createdAt ?? cloudCreatedMs,
        updatedAt: Math.max(existingLocal?.updatedAt ?? 0, cloudUpdatedMs),
      });

      const members = cloudRows.filter((r) => r.collection_id === cc.id);
      for (const m of members) {
        toStoreItems.push({
          collectionId: targetLocalId,
          projectId: m.cloud_project_id,
          addedAt: new Date(m.added_at).getTime() || Date.now(),
          position: m.position,
          publishable: Boolean(m.is_publishable),
        });
      }
    }

    if (toStoreCols.length > 0) {
      // Restore metadata + items while preserving visibility from cloud for owner's synced rows
      await restoreCollectionsBatch(toStoreCols, toStoreItems);
      for (const col of toStoreCols) {
        if (col.visibility === 'public' && col.publicSlug) {
          await updateCollection(col.id, {
            visibility: 'public',
            publicSlug: col.publicSlug,
            cloudId: col.cloudId,
            lastSyncedAt: col.lastSyncedAt,
          });
        }
      }
    }

    return { importedCount, updatedCount };
  } catch (err) {
    if (isLikelyNetworkFailure(err)) {
      throw new CloudCollectionOfflineError();
    }
    throw err;
  }
};

export interface PublishCollectionParams {
  collection: CollectionRecord;
  /** Strictly the project IDs explicitly selected by the owner for public visibility. */
  publishableProjectIds: string[];
  localProjects: ProjectRecord[];
  cloudProjects?: CloudProjectRecord[];
}

export interface PublishCollectionResult {
  collection: CollectionRecord;
  publicSlug: string;
  publishedProjectCount: number;
  skippedSensitiveFilesCount: number;
  redactedSecretsCount: number;
}

/**
 * Publishes an authenticated owner's collection with ONLY explicitly selected
 * publishable projects. Automatically sanitizes files and strips sensitive metadata.
 */
export const publishCollection = async (
  params: PublishCollectionParams,
): Promise<PublishCollectionResult> => {
  const { client, userId } = await requireAuthenticatedClient();
  const { collection, publishableProjectIds, localProjects, cloudProjects = [] } = params;

  const selectedIds = Array.from(
    new Set(publishableProjectIds.filter((id) => typeof id === 'string' && id.trim().length > 0)),
  );
  if (selectedIds.length === 0) {
    throw new Error('Select at least one publishable project before publishing a collection.');
  }

  try {
    const allMemberships = await listCollectionItems(collection.id);
    const memberSet = new Set(allMemberships.map((m) => m.projectId));
    const localById = new Map(localProjects.map((p) => [p.id, p]));
    const cloudById = new Map(cloudProjects.map((cp) => [cp.id, cp]));

    const sanitizedSnapshots: Array<{
      position: number;
      payload: ReturnType<typeof sanitizeProjectForPublicCollection>;
    }> = [];
    let skippedSensitiveFilesCount = 0;
    let redactedSecretsCount = 0;

    for (let idx = 0; idx < selectedIds.length; idx += 1) {
      const pid = selectedIds[idx];
      if (!memberSet.has(pid)) continue;

      const localProj = localById.get(pid);
      const cloudProj = cloudById.get(pid);
      let files: ProjectFile[] = [];
      let projectName = 'Untitled Project';
      let projectType: ProjectType = 'plain';
      let editorStyle: EditorStyle = 'vscode';
      let entry: string | null = 'index.html';

      if (localProj) {
        if (localProj.importSource?.isPrivate) {
          throw new Error(
            `Project "${localProj.name}" was imported from a private GitHub repository and cannot be published to a public collection.`,
          );
        }
        files = await readProjectFiles(localProj.id);
        projectName = localProj.name;
        projectType = localProj.projectType;
        editorStyle = localProj.editorStyle;
        entry = localProj.entry || 'index.html';
      } else if (cloudProj) {
        const loaded = await loadCloudProjectFiles(cloudProj.storage_path);
        if (loaded.isPrivateRepo) {
          throw new Error(
            `Project "${cloudProj.name}" was imported from a private GitHub repository and cannot be published to a public collection.`,
          );
        }
        files = loaded.files;
        projectName = cloudProj.name;
        projectType = cloudProj.project_type;
        editorStyle = cloudProj.editor_style;
        entry = loaded.entry || cloudProj.entry || 'index.html';
      } else {
        continue;
      }

      const sanitized = sanitizeProjectForPublicCollection({
        sourceProjectKey: pid,
        projectName,
        projectType,
        editorStyle,
        entry,
        files,
      });

      skippedSensitiveFilesCount += sanitized.skippedSensitiveFiles.length;
      redactedSecretsCount += sanitized.redactedMatchesCount;
      sanitizedSnapshots.push({ position: idx, payload: sanitized });
    }

    if (sanitizedSnapshots.length === 0) {
      throw new Error('No valid publishable projects found in this collection.');
    }

    const cloudId = collection.cloudId || collection.id;
    const publicSlug =
      collection.visibility === 'public' && isValidPublicSlug(collection.publicSlug)
        ? collection.publicSlug
        : generatePublicCollectionSlug();
    const publishedAtIso = new Date().toISOString();

    const { data: existingCloud } = await client
      .from('project_collections')
      .select('id, revision')
      .eq('id', cloudId)
      .maybeSingle();

    if (!existingCloud) {
      const { error: insertErr } = await client.from('project_collections').insert({
        id: cloudId,
        owner_id: userId,
        name: collection.name.trim(),
        description: sanitizeCollectionDescription(collection.description),
        icon: sanitizeCollectionIcon(collection.icon),
        color: sanitizeCollectionColor(collection.color),
        visibility: 'public',
        public_slug: publicSlug,
        revision: 1,
        published_at: publishedAtIso,
      });
      if (insertErr) {
        throw new Error(`Failed to publish collection: ${insertErr.message}`);
      }
    } else {
      const nextRev = ((existingCloud as { revision?: number }).revision ?? 1) + 1;
      const { error: updateErr } = await client
        .from('project_collections')
        .update({
          name: collection.name.trim(),
          description: sanitizeCollectionDescription(collection.description),
          icon: sanitizeCollectionIcon(collection.icon),
          color: sanitizeCollectionColor(collection.color),
          visibility: 'public',
          public_slug: publicSlug,
          revision: nextRev,
          published_at: publishedAtIso,
        })
        .eq('id', cloudId);
      if (updateErr) {
        throw new Error(`Failed to update published collection: ${updateErr.message}`);
      }
    }

    // Replace public_collection_items strictly with explicitly selected sanitized snapshots
    const { error: clearErr } = await client
      .from('public_collection_items')
      .delete()
      .eq('collection_id', cloudId);
    if (clearErr) {
      throw new Error(`Failed to refresh public collection snapshot: ${clearErr.message}`);
    }

    const rowsToInsert = sanitizedSnapshots.map(({ position, payload }) => ({
      collection_id: cloudId,
      owner_id: userId,
      source_project_key: payload.sourceProjectKey,
      project_name: payload.projectName,
      project_type: payload.projectType,
      editor_style: payload.editorStyle,
      entry: payload.entry,
      file_count: payload.fileCount,
      position,
      sanitized_files: payload.files,
      published_at: publishedAtIso,
    }));

    const { error: insertItemsErr } = await client
      .from('public_collection_items')
      .insert(rowsToInsert);
    if (insertItemsErr) {
      throw new Error(`Failed to store public project snapshots: ${insertItemsErr.message}`);
    }

    const updatedLocal = await updateCollection(collection.id, {
      visibility: 'public',
      publicSlug,
      cloudId,
      lastSyncedAt: Date.now(),
    });

    return {
      collection: updatedLocal || {
        ...collection,
        visibility: 'public',
        publicSlug,
        cloudId,
        lastSyncedAt: Date.now(),
      },
      publicSlug,
      publishedProjectCount: rowsToInsert.length,
      skippedSensitiveFilesCount,
      redactedSecretsCount,
    };
  } catch (err) {
    if (isLikelyNetworkFailure(err)) {
      throw new CloudCollectionOfflineError();
    }
    throw err;
  }
};

/**
 * Revokes public access immediately by deleting public snapshot items and
 * switching the collection back to private (`public_slug = null`).
 */
export const unpublishCollection = async (
  collection: CollectionRecord,
): Promise<CollectionRecord> => {
  const { client } = await requireAuthenticatedClient();
  const cloudId = collection.cloudId || collection.id;

  try {
    await client.from('public_collection_items').delete().eq('collection_id', cloudId);

    const { error } = await client
      .from('project_collections')
      .update({
        visibility: 'private',
        public_slug: null,
        published_at: null,
      })
      .eq('id', cloudId);

    if (error) {
      throw new Error(`Failed to unpublish collection: ${error.message}`);
    }

    const updated = await updateCollection(collection.id, {
      visibility: 'private',
      publicSlug: null,
      lastSyncedAt: Date.now(),
    });

    return (
      updated || {
        ...collection,
        visibility: 'private',
        publicSlug: null,
        lastSyncedAt: Date.now(),
      }
    );
  } catch (err) {
    if (isLikelyNetworkFailure(err)) {
      throw new CloudCollectionOfflineError();
    }
    throw err;
  }
};

export const deleteCloudCollection = async (cloudId: string): Promise<boolean> => {
  const client = getSupabaseClient();
  if (!client || !cloudId) return false;
  const {
    data: { session },
  } = await client.auth.getSession();
  if (!session?.user?.id) return false;

  const { error } = await client.from('project_collections').delete().eq('id', cloudId);
  if (error) {
    console.warn('[CloudCollectionService] deleteCloudCollection notice:', error.message);
    return false;
  }
  return true;
};

/**
 * Loads a published read-only collection by its public slug WITHOUT requiring login.
 * Returns `not_found` for private, revoked, invalid, or nonexistent slugs (anti-enumeration).
 */
export const getPublicCollectionBySlug = async (
  slug: string,
): Promise<PublicCollectionFetchResult> => {
  if (!isValidPublicSlug(slug)) {
    return { status: 'not_found' };
  }

  const client = getSupabaseClient();
  if (!client) {
    return { status: 'unconfigured' };
  }

  try {
    const { data, error } = await client.rpc('get_public_collection_by_slug', {
      p_slug: slug,
    });

    if (error) {
      if (isLikelyNetworkFailure(error)) {
        return {
          status: 'error',
          message: 'Unable to reach collection service. Check your connection and try again.',
        };
      }
      return {
        status: 'error',
        message: 'Public collection service is currently unavailable.',
      };
    }

    if (!data || typeof data !== 'object') {
      return { status: 'not_found' };
    }

    const raw = data as {
      collection?: Partial<PublicCollectionViewData['collection']>;
      projects?: Array<Partial<PublicCollectionProjectView>>;
    };

    if (!raw.collection || !raw.collection.id || !raw.collection.name) {
      return { status: 'not_found' };
    }

    const normalizedProjects: PublicCollectionProjectView[] = Array.isArray(raw.projects)
      ? raw.projects
          .filter((p) => Boolean(p && p.projectName && Array.isArray(p.files)))
          .map((p, index) => ({
            id: String(p.id || `pub-${index}`),
            sourceProjectKey: String(p.sourceProjectKey || p.id || `pub-${index}`),
            projectName: String(p.projectName),
            projectType:
              p.projectType === 'react' || p.projectType === 'vue' ? p.projectType : 'plain',
            editorStyle: p.editorStyle === 'plain' ? 'plain' : 'vscode',
            entry: typeof p.entry === 'string' && p.entry ? p.entry : 'index.html',
            fileCount: Array.isArray(p.files) ? p.files.length : 0,
            position: typeof p.position === 'number' ? p.position : index,
            files: (p.files as ProjectFile[]) || [],
            publishedAt: String(p.publishedAt || raw.collection?.publishedAt || ''),
          }))
      : [];

    return {
      status: 'ok',
      data: {
        collection: {
          id: String(raw.collection.id),
          name: String(raw.collection.name),
          description: String(raw.collection.description || ''),
          icon: sanitizeCollectionIcon(raw.collection.icon),
          color: sanitizeCollectionColor(raw.collection.color),
          publicSlug: String(raw.collection.publicSlug || slug),
          publishedAt: String(raw.collection.publishedAt || ''),
          updatedAt: String(raw.collection.updatedAt || ''),
        },
        projects: normalizedProjects,
      },
    };
  } catch (err) {
    if (isLikelyNetworkFailure(err)) {
      return {
        status: 'error',
        message: 'Network appears offline. Unable to load public collection.',
      };
    }
    return {
      status: 'error',
      message: err instanceof Error ? err.message : 'Failed to load public collection.',
    };
  }
};

export const ensureLocalCollectionLoaded = async (
  collectionId: string,
): Promise<CollectionRecord | null> => getCollection(collectionId);
