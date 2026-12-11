/**
 * Phase 07: Private & Public Project Collections Unit + Integration Test Suite
 *
 * Tests:
 * - Collection CRUD, validation, duplicate safety, non-destructive delete
 * - Multi-collection membership, deleted project reference handling
 * - Backup & Restore with collections and SHA-256 verification
 * - Secret & metadata sanitization for public sharing
 * - Route parsing (/app/collections, /app/collections/:id, /app/collections/public/:slug)
 * - Mocked Supabase cloud sync, ownership isolation, conflict detection, offline handling
 * - Explicit publishing, unauthenticated public viewing, revocation, anti-enumeration
 * - SQL migration security & RLS contract checks
 *
 * Run with: node scripts/phase07-collections-tests.mjs
 */

import { test, describe, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { build } from 'esbuild';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import JSZip from 'jszip';
import 'fake-indexeddb/auto';

const outdir = mkdtempSync(join(tmpdir(), 'gb-phase07-'));

await build({
  stdin: {
    contents: `
      export * from './src/services/projects/projectDatabase.ts';
      export * from './src/services/collections/collectionTypes.ts';
      export * from './src/services/collections/collectionSanitizer.ts';
      export * from './src/services/collections/collectionDatabase.ts';
      export * from './src/services/collections/cloudCollectionService.ts';
      export * from './src/services/auth/supabaseClient.ts';
      export * from './src/services/backup/backupExportService.ts';
      export * from './src/services/backup/backupRestoreService.ts';
      export * from './src/utils/appRoutes.ts';
    `,
    resolveDir: process.cwd(),
    loader: 'ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  outfile: join(outdir, 'bundle.mjs'),
  logLevel: 'error',
});

function makeStorage() {
  const map = new Map();
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => void map.set(k, String(v)),
    removeItem: (k) => void map.delete(k),
    clear: () => map.clear(),
    get length() {
      return map.size;
    },
  };
}

const memoryStorage = makeStorage();
globalThis.window = globalThis.window ?? {
  setTimeout: globalThis.setTimeout.bind(globalThis),
  clearTimeout: globalThis.clearTimeout.bind(globalThis),
  localStorage: memoryStorage,
  indexedDB: globalThis.indexedDB,
  crypto: globalThis.crypto,
  location: { origin: 'http://localhost:5173', pathname: '/app/collections' },
  dispatchEvent: () => true,
  addEventListener: () => {},
  removeEventListener: () => {},
};
globalThis.localStorage = memoryStorage;

const mod = await import(pathToFileURL(join(outdir, 'bundle.mjs')).href);

after(() => {
  mod._resetSupabaseClient();
  rmSync(outdir, { recursive: true, force: true });
});

async function clearLocalState() {
  const cols = await mod.listCollections();
  for (const c of cols) {
    await mod.deleteCollection(c.id);
  }
  const projs = await mod.listProjects();
  for (const p of projs) {
    await mod.deleteProject(p.id);
  }
}

/**
 * In-memory mock Supabase client enforcing table-level RLS and RPC boundaries.
 */
function createMockSupabase() {
  const state = {
    currentUserId: null,
    offline: false,
    cloudProjects: [],
    projectCollections: [],
    collectionProjects: [],
    publicCollectionItems: [],
  };

  const makeQuery = (table) => {
    const filters = [];
    let pendingOp = 'select';
    let payload = null;
    let orderCol = null;
    let orderAsc = true;

    const matchRow = (row) => filters.every(([col, val]) => row[col] === val);

    const exec = async () => {
      if (state.offline) {
        return { data: null, error: { message: 'TypeError: Failed to fetch' } };
      }

      const uid = state.currentUserId;
      if (!uid) {
        return { data: null, error: { message: 'permission denied for table ' + table } };
      }

      if (table === 'cloud_projects') {
        const rows = state.cloudProjects.filter((r) => r.owner_id === uid && matchRow(r));
        return { data: rows, error: null };
      }

      if (table === 'project_collections') {
        if (pendingOp === 'select') {
          let rows = state.projectCollections.filter((r) => r.owner_id === uid && matchRow(r));
          if (orderCol) {
            rows = [...rows].sort((a, b) =>
              orderAsc
                ? String(a[orderCol]).localeCompare(String(b[orderCol]))
                : String(b[orderCol]).localeCompare(String(a[orderCol])),
            );
          }
          return { data: rows.map((r) => ({ ...r })), error: null };
        }
        if (pendingOp === 'insert') {
          const row = {
            ...payload,
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
            published_at: payload.visibility === 'public' ? new Date().toISOString() : null,
          };
          if (row.owner_id !== uid) {
            return { data: null, error: { message: 'new row violates row-level security policy' } };
          }
          state.projectCollections.push(row);
          return { data: [{ ...row }], error: null };
        }
        if (pendingOp === 'update') {
          const matched = [];
          for (let i = 0; i < state.projectCollections.length; i += 1) {
            const r = state.projectCollections[i];
            if (r.owner_id === uid && matchRow(r)) {
              const updated = { ...r, ...payload, updated_at: new Date().toISOString() };
              state.projectCollections[i] = updated;
              matched.push({ ...updated });
            }
          }
          return { data: matched, error: null };
        }
        if (pendingOp === 'delete') {
          const deletedIds = new Set();
          state.projectCollections = state.projectCollections.filter((r) => {
            if (r.owner_id === uid && matchRow(r)) {
              deletedIds.add(r.id);
              return false;
            }
            return true;
          });
          state.collectionProjects = state.collectionProjects.filter(
            (m) => !deletedIds.has(m.collection_id),
          );
          state.publicCollectionItems = state.publicCollectionItems.filter(
            (i) => !deletedIds.has(i.collection_id),
          );
          return { data: null, error: null };
        }
      }

      if (table === 'collection_projects') {
        if (pendingOp === 'select') {
          const rows = state.collectionProjects.filter((r) => r.owner_id === uid && matchRow(r));
          return { data: rows.map((r) => ({ ...r })), error: null };
        }
        if (pendingOp === 'insert') {
          const items = Array.isArray(payload) ? payload : [payload];
          for (const item of items) {
            const ownsCol = state.projectCollections.some(
              (c) => c.id === item.collection_id && c.owner_id === uid,
            );
            const ownsProj = state.cloudProjects.some(
              (p) => p.id === item.cloud_project_id && p.owner_id === uid,
            );
            if (!ownsCol || !ownsProj || item.owner_id !== uid) {
              return { data: null, error: { message: 'new row violates row-level security policy' } };
            }
            state.collectionProjects.push({
              ...item,
              added_at: new Date().toISOString(),
            });
          }
          return { data: items, error: null };
        }
        if (pendingOp === 'delete') {
          state.collectionProjects = state.collectionProjects.filter(
            (r) => !(r.owner_id === uid && matchRow(r)),
          );
          return { data: null, error: null };
        }
      }

      if (table === 'public_collection_items') {
        if (pendingOp === 'select') {
          const rows = state.publicCollectionItems.filter((r) => r.owner_id === uid && matchRow(r));
          return { data: rows.map((r) => ({ ...r })), error: null };
        }
        if (pendingOp === 'insert') {
          const items = Array.isArray(payload) ? payload : [payload];
          const inserted = items.map((item, idx) => ({
            id: `pub-item-${Date.now()}-${idx}`,
            ...item,
          }));
          for (const item of inserted) {
            const ownsCol = state.projectCollections.some(
              (c) => c.id === item.collection_id && c.owner_id === uid,
            );
            if (!ownsCol || item.owner_id !== uid) {
              return { data: null, error: { message: 'new row violates row-level security policy' } };
            }
            state.publicCollectionItems.push(item);
          }
          return { data: inserted, error: null };
        }
        if (pendingOp === 'delete') {
          state.publicCollectionItems = state.publicCollectionItems.filter(
            (r) => !(r.owner_id === uid && matchRow(r)),
          );
          return { data: null, error: null };
        }
      }

      return { data: [], error: null };
    };

    const builder = {
      select() {
        return builder;
      },
      insert(data) {
        pendingOp = 'insert';
        payload = data;
        return builder;
      },
      update(data) {
        pendingOp = 'update';
        payload = data;
        return builder;
      },
      delete() {
        pendingOp = 'delete';
        return builder;
      },
      eq(col, val) {
        filters.push([col, val]);
        return builder;
      },
      order(col, opts) {
        orderCol = col;
        orderAsc = opts?.ascending !== false;
        return builder;
      },
      async single() {
        const res = await exec();
        if (res.error) return res;
        return { data: res.data?.[0] ?? null, error: null };
      },
      async maybeSingle() {
        const res = await exec();
        if (res.error) return res;
        return { data: res.data?.[0] ?? null, error: null };
      },
      then(onFulfilled, onRejected) {
        return exec().then(onFulfilled, onRejected);
      },
    };
    return builder;
  };

  const client = {
    auth: {
      async getSession() {
        return {
          data: {
            session: state.currentUserId ? { user: { id: state.currentUserId } } : null,
          },
          error: null,
        };
      },
    },
    from(table) {
      return makeQuery(table);
    },
    async rpc(fnName, args) {
      if (state.offline) {
        return { data: null, error: { message: 'TypeError: Failed to fetch' } };
      }
      if (fnName === 'get_public_collection_by_slug') {
        const slug = args?.p_slug;
        if (!slug || !/^[A-Za-z0-9][A-Za-z0-9_-]{7,63}$/.test(slug)) {
          return { data: null, error: null };
        }
        const col = state.projectCollections.find(
          (c) => c.public_slug === slug && c.visibility === 'public',
        );
        if (!col) {
          return { data: null, error: null };
        }
        const items = state.publicCollectionItems
          .filter((i) => i.collection_id === col.id)
          .sort((a, b) => a.position - b.position)
          .map((i) => ({
            id: i.id,
            sourceProjectKey: i.source_project_key,
            projectName: i.project_name,
            projectType: i.project_type,
            editorStyle: i.editor_style,
            entry: i.entry,
            fileCount: i.file_count,
            position: i.position,
            files: i.sanitized_files,
            publishedAt: i.published_at,
          }));
        return {
          data: {
            collection: {
              id: col.id,
              name: col.name,
              description: col.description,
              icon: col.icon,
              color: col.color,
              publicSlug: col.public_slug,
              publishedAt: col.published_at,
              updatedAt: col.updated_at,
            },
            projects: items,
          },
          error: null,
        };
      }
      return { data: null, error: { message: `Unknown RPC: ${fnName}` } };
    },
  };

  return { state, client };
}

describe('Phase 07 — Private & Public Project Collections Suite', () => {
  beforeEach(async () => {
    mod._resetSupabaseClient();
    await clearLocalState();
  });

  test('1. Collection CRUD, validation, private-by-default & timestamps', async () => {
    assert.equal(await mod.createCollection({ name: '   ' }), null);
    assert.equal(await mod.createCollection({ name: 'bad\u0007name' }), null);

    const created = await mod.createCollection({
      name: '  React Starters  ',
      description: 'Curated React templates',
      icon: 'rocket',
      color: 'teal',
    });
    assert.ok(created);
    assert.equal(created.name, 'React Starters');
    assert.equal(created.description, 'Curated React templates');
    assert.equal(created.icon, 'rocket');
    assert.equal(created.color, 'teal');
    assert.equal(created.visibility, 'private');
    assert.equal(created.publicSlug, null);
    assert.ok(created.createdAt > 0);
    assert.ok(created.updatedAt >= created.createdAt);

    const renamed = await mod.renameCollection(created.id, 'Frontend Starters');
    assert.ok(renamed);
    assert.equal(renamed.name, 'Frontend Starters');

    const loaded = await mod.getCollection(created.id);
    assert.equal(loaded?.name, 'Frontend Starters');
  });

  test('2. Multi-collection membership, duplicate collection & non-destructive delete', async () => {
    const p1 = await mod.createProject({
      name: 'App One',
      editorStyle: 'vscode',
      projectType: 'react',
      files: [{ path: 'src/App.tsx', content: 'export default () => 1;', language: 'typescript' }],
    });
    const p2 = await mod.createProject({
      name: 'App Two',
      editorStyle: 'vscode',
      projectType: 'vue',
      files: [{ path: 'src/App.vue', content: '<template/>', language: 'html' }],
    });
    assert.ok(p1 && p2);

    const c1 = await mod.createCollection({ name: 'Collection A', projectIds: [p1.id] });
    const c2 = await mod.createCollection({ name: 'Collection B' });
    assert.ok(c1 && c2);

    await mod.setProjectCollections(p1.id, [c1.id, c2.id]);
    await mod.addProjectToCollection(c2.id, p2.id);

    const p1Collections = await mod.getCollectionsForProject(p1.id);
    assert.equal(p1Collections.length, 2);

    // Duplicate collection keeps project references without duplicating project files
    const dup = await mod.duplicateCollection(c2.id);
    assert.ok(dup);
    assert.equal(dup.name, 'Collection B (Copy)');
    assert.equal(dup.visibility, 'private');
    const dupItems = await mod.listCollectionItems(dup.id);
    assert.deepEqual(
      dupItems.map((i) => i.projectId).sort(),
      [p1.id, p2.id].sort(),
    );
    assert.equal((await mod.listProjects()).length, 2);

    // Deleting a collection must NEVER delete its projects
    const deletedOk = await mod.deleteCollection(c1.id);
    assert.equal(deletedOk, true);
    assert.equal(await mod.getCollection(c1.id), null);
    assert.ok(await mod.getProject(p1.id));
    assert.equal((await mod.readProjectFiles(p1.id)).length, 1);
  });

  test('3. Deleted project references handled gracefully and cleaned up', async () => {
    const p1 = await mod.createProject({
      name: 'Temp Project',
      editorStyle: 'vscode',
      projectType: 'plain',
      files: [{ path: 'index.html', content: '<p>temp</p>', language: 'html' }],
    });
    const col = await mod.createCollection({ name: 'Cleanup Test', projectIds: [p1.id] });
    assert.ok(p1 && col);

    // Deleting project via projectDatabase removes its memberships automatically
    await mod.deleteProject(p1.id);
    assert.equal((await mod.listCollectionItems(col.id)).length, 0);

    // Simulate a dangling stale projectId directly in memberships
    await mod.addProjectToCollection(col.id, 'missing-project-id');
    const pAlive = await mod.createProject({
      name: 'Alive Project',
      editorStyle: 'vscode',
      projectType: 'plain',
      files: [{ path: 'index.html', content: '<p>ok</p>', language: 'html' }],
    });
    await mod.addProjectToCollection(col.id, pAlive.id);

    const items = await mod.listCollectionItems(col.id);
    const projects = await mod.listProjects();
    const resolved = mod.resolveCollectionProjects(items, projects);
    assert.equal(resolved.resolved.length, 1);
    assert.equal(resolved.resolved[0].project.id, pAlive.id);
    assert.deepEqual(resolved.missingProjectIds, ['missing-project-id']);

    const pruned = await mod.pruneMissingProjectReferences(
      col.id,
      new Set(projects.map((p) => p.id)),
    );
    assert.equal(pruned, 1);
    assert.equal((await mod.listCollectionItems(col.id)).length, 1);
  });

  test('4. Backup & Restore preserves collections and remaps conflicted project IDs', async () => {
    const proj = await mod.createProject({
      name: 'Backup Member',
      editorStyle: 'vscode',
      projectType: 'react',
      files: [{ path: 'index.html', content: '<div/>', language: 'html' }],
    });
    const col = await mod.createCollection({
      name: 'Saved Stack',
      description: 'Backup me',
      icon: 'layers',
      color: 'amber',
      projectIds: [proj.id],
    });
    assert.ok(proj && col);

    const exported = await mod.exportAllProjects({ download: false });
    assert.equal(exported.manifest.collectionsIncluded, true);
    assert.equal(exported.manifest.exportedCollectionCount, 1);

    const zip = await new JSZip().loadAsync(await exported.blob.arrayBuffer());
    assert.ok(zip.file('collections/index.json'));

    // Conflict restore (same DB still has proj & col): creates safe copies and remaps membership!
    const analysis = await mod.analyzeBackupArchive(await exported.blob.arrayBuffer());
    assert.equal(analysis.plan.hasCollections, true);
    assert.equal(analysis.plan.exportedCollectionCount, 1);

    const restoreRes = await mod.executeRestorePlan(analysis, { restoreCollections: true });
    assert.equal(restoreRes.success, true);
    assert.equal(restoreRes.restoredCollectionCount, 1);

    const allCols = await mod.listCollections();
    assert.equal(allCols.length, 2);
    const restoredCol = allCols.find((c) => c.name === 'Saved Stack (Restored)');
    assert.ok(restoredCol);
    assert.equal(restoredCol.visibility, 'private');
    const restoredItems = await mod.listCollectionItems(restoredCol.id);
    assert.equal(restoredItems.length, 1);
    assert.notEqual(restoredItems[0].projectId, proj.id);
    assert.ok(await mod.getProject(restoredItems[0].projectId));
  });

  test('5. Secret & sensitive metadata sanitizer strips credentials for public sharing', () => {
    const sanitized = mod.sanitizeProjectForPublicCollection({
      sourceProjectKey: 'proj-1',
      projectName: 'Demo Project',
      projectType: 'react',
      editorStyle: 'vscode',
      entry: 'src/main.tsx',
      files: [
        { path: '.env', content: 'SECRET_KEY=topsecret', language: 'plaintext' },
        { path: '.env.local', content: 'VITE_TOKEN=123', language: 'plaintext' },
        { path: '.env.example', content: 'VITE_TOKEN=your_token_here', language: 'plaintext' },
        { path: '.git/config', content: '[remote "origin"] url=https://x-access-token:ghp_123456789012345678901234@github.com/a/b.git', language: 'plaintext' },
        { path: 'certs/private.pem', content: '-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----', language: 'plaintext' },
        {
          path: 'src/config.ts',
          content:
            'const a = "sk-proj-abcdefghijklmnopqrstuvwxyz12345"; const g = "ghp_abcdefghijklmnopqrstuvwxyz1234"; const s = "sb_secret_abcdefghijklmno"; const u = "https://alice:hunter2@api.example.com/v1";',
          language: 'typescript',
        },
      ],
    });

    const paths = sanitized.files.map((f) => f.path);
    assert.ok(!paths.includes('.env'));
    assert.ok(!paths.includes('.env.local'));
    assert.ok(!paths.includes('.git/config'));
    assert.ok(!paths.includes('certs/private.pem'));
    assert.ok(paths.includes('.env.example'));
    assert.ok(paths.includes('src/config.ts'));

    const configFile = sanitized.files.find((f) => f.path === 'src/config.ts');
    assert.ok(configFile);
    assert.ok(!configFile.content.includes('sk-proj-'));
    assert.ok(!configFile.content.includes('ghp_'));
    assert.ok(!configFile.content.includes('sb_secret_'));
    assert.ok(!configFile.content.includes('hunter2'));
    assert.ok(sanitized.redactedMatchesCount >= 4);
  });

  test('6. Route parsing handles collection list, detail, public, and invalid URLs', () => {
    assert.deepEqual(mod.parseAppRoute('/app/collections'), { kind: 'collections' });
    assert.deepEqual(mod.parseAppRoute('/app/collections/col-123'), {
      kind: 'collection-detail',
      collectionId: 'col-123',
    });
    assert.deepEqual(mod.parseAppRoute('/app/collections/public/AbCdEfGh12345678'), {
      kind: 'public-collection',
      slug: 'AbCdEfGh12345678',
    });
    assert.equal(mod.parseAppRoute('/app/collections/public/short').kind, 'collection-invalid');
    assert.equal(mod.parseAppRoute('/app/collections/a/b/c').kind, 'collection-invalid');
    assert.equal(mod.getDashboardSection('/app/collections/col-123'), 'collections');
    assert.equal(mod.getDashboardSection('/app/collections/public/AbCdEfGh12345678'), 'collections');
  });

  test('7. Guest mode isolation, ownership RLS, conflict & offline handling, and revocable public sharing', async () => {
    const mock = createMockSupabase();
    mod._setMockSupabaseClient(mock.client);

    // Local projects & collection created as guest
    const pubProj = await mod.createProject({
      name: 'Public Starter',
      editorStyle: 'vscode',
      projectType: 'plain',
      files: [
        { path: 'index.html', content: '<h1>Public Starter</h1>', language: 'html' },
        { path: '.env', content: 'API_KEY=secret', language: 'plaintext' },
      ],
    });
    const privProj = await mod.createProject({
      name: 'Secret Internal App',
      editorStyle: 'vscode',
      projectType: 'react',
      files: [{ path: 'src/App.tsx', content: 'secret app', language: 'typescript' }],
    });
    const col = await mod.createCollection({
      name: 'Mixed Collection',
      description: 'Contains 1 publishable and 1 private project',
      projectIds: [pubProj.id, privProj.id],
    });

    // Guest mode cannot sync or publish
    assert.deepEqual(await mod.listCloudCollections(), []);
    await assert.rejects(() => mod.syncCollectionToCloud(col, []), /Sign in with GitHub/);
    await assert.rejects(
      () =>
        mod.publishCollection({
          collection: col,
          publishableProjectIds: [pubProj.id],
          localProjects: [pubProj, privProj],
        }),
      /Sign in with GitHub/,
    );
    assert.equal(mock.state.projectCollections.length, 0);

    // Sign in as User A; seed one cloud project owned by User A and one owned by User B
    mock.state.currentUserId = 'user-a';
    mock.state.cloudProjects.push(
      { id: pubProj.id, owner_id: 'user-a', name: pubProj.name },
      { id: 'user-b-cloud-proj', owner_id: 'user-b', name: 'Other User Project' },
    );

    const items = await mod.listCollectionItems(col.id);
    const syncRes = await mod.syncCollectionToCloud(col, items);
    assert.equal(syncRes.syncedCloudProjectCount, 1);
    assert.equal(syncRes.skippedLocalOnlyCount, 1); // privProj local code was NOT auto-uploaded!

    // Revision conflict test
    await assert.rejects(
      () => mod.syncCollectionToCloud(col, items, { expectedRevision: 999 }),
      /Collection sync conflict/,
    );

    // Publish ONLY pubProj (privProj must NOT appear publicly)
    const pubRes = await mod.publishCollection({
      collection: col,
      publishableProjectIds: [pubProj.id],
      localProjects: [pubProj, privProj],
    });
    assert.ok(mod.isValidPublicSlug(pubRes.publicSlug));
    assert.equal(pubRes.publishedProjectCount, 1);
    assert.equal(pubRes.skippedSensitiveFilesCount, 1);

    // Unauthenticated guest (session = null) can view the published collection
    mock.state.currentUserId = null;
    const publicFetch = await mod.getPublicCollectionBySlug(pubRes.publicSlug);
    assert.equal(publicFetch.status, 'ok');
    assert.equal(publicFetch.data.projects.length, 1);
    assert.equal(publicFetch.data.projects[0].projectName, 'Public Starter');
    assert.ok(publicFetch.data.projects[0].files.every((f) => f.path !== '.env'));
    assert.equal(publicFetch.data.collection.owner_id, undefined);

    // User B cannot modify or delete User A's collection
    mock.state.currentUserId = 'user-b';
    assert.equal(await mod.deleteCloudCollection(pubRes.collection.cloudId), true);
    assert.equal(mock.state.projectCollections.length, 1); // Still intact!

    // User A unpublishes -> public link immediately returns not_found (anti-enumeration)
    mock.state.currentUserId = 'user-a';
    await mod.unpublishCollection(pubRes.collection);

    mock.state.currentUserId = null;
    const revokedFetch = await mod.getPublicCollectionBySlug(pubRes.publicSlug);
    assert.equal(revokedFetch.status, 'not_found');

    // Offline resilience: local collections remain intact
    mock.state.currentUserId = 'user-a';
    mock.state.offline = true;
    await assert.rejects(() => mod.syncCollectionToCloud(col, items), /Network appears offline/);
    assert.ok(await mod.getCollection(col.id));
  });

  test('8. SQL migration enforces RLS, least-privilege grants, and safe public RPC', () => {
    const sql = readFileSync(
      'supabase/migrations/20261211000000_phase7_project_collections.sql',
      'utf8',
    );
    assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.project_collections/);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.collection_projects/);
    assert.match(sql, /CREATE TABLE IF NOT EXISTS public\.public_collection_items/);
    assert.match(sql, /ENABLE ROW LEVEL SECURITY/);
    assert.match(sql, /REVOKE ALL ON public\.project_collections FROM anon/);
    assert.match(sql, /REVOKE ALL ON public\.collection_projects FROM anon/);
    assert.match(sql, /REVOKE ALL ON public\.public_collection_items FROM anon/);
    assert.match(sql, /c\.owner_id = auth\.uid\(\)/);
    assert.match(sql, /p\.owner_id = auth\.uid\(\)/);
    assert.match(sql, /CREATE OR REPLACE FUNCTION public\.get_public_collection_by_slug/);
    assert.match(sql, /CREATE OR REPLACE FUNCTION public\.cleanup_unpublished_collection_items/);
  });
});
