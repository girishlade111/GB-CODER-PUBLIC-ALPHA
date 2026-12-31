import { satisfies, valid, validRange } from 'semver';
import type { ProjectFile } from '../../types/files';
import { buildNodeDependencySnapshot, normalizeWorkspacePath, resolveDependencyRootForPath } from './dependencySnapshot';

type Manifest = {
  name?: string;
  version?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
  peerDependenciesMeta?: Record<string, { optional?: boolean }>;
  overrides?: Record<string, unknown>;
  resolutions?: Record<string, unknown>;
};
type LockPackage = Manifest & { link?: boolean; resolved?: string; optional?: boolean };
const groups = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'] as const;
const canonical = (value: Record<string, unknown> = {}) =>
  JSON.stringify(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
const join = (...parts: string[]) => parts.filter(Boolean).join('/');
const parent = (path: string) => path.split('/').slice(0, -1).join('/');
const safeName = /^(?:@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i;

export interface InstalledDependencyVerification {
  installed: boolean;
  fingerprint: string;
  reason: string;
  evidence: Array<{ name: string; requested: string; version: string; path: string; lockPath: string }>;
}

/**
 * Passive npm lock-v2/v3 verification. Only reads JSON metadata at direct
 * resolution candidates, never imports package code or walks node_modules.
 * Unsupported managers/specs/configurations fail closed.
 */
export async function verifyInstalledDependencyScope(options: {
  workspaceRoot: string;
  files: ProjectFile[];
  extraDependencies?: Record<string, string>;
  readFile: (path: string) => Promise<string | null>;
}): Promise<InstalledDependencyVerification> {
  const requestedRoot = normalizeWorkspacePath(options.workspaceRoot).replace(/\/+$/, '');
  const root = resolveDependencyRootForPath(join(requestedRoot, 'package.json'), options.files)?.workspaceRoot ?? requestedRoot;
  const snapshot = buildNodeDependencySnapshot({
    files: options.files, workspaceRoot: root, targetId: root ? `wc:${root}` : 'wc:root',
    extraDependencies: options.extraDependencies,
  });
  const evidence: InstalledDependencyVerification['evidence'] = [];
  const result = (installed: boolean, reason: string) => ({ installed, fingerprint: snapshot.fingerprint, reason, evidence });
  if (!snapshot.valid || !snapshot.manifestPaths.length) return result(false, snapshot.parseError || 'No manifest to verify');
  if (snapshot.packageManager !== 'npm' || snapshot.hasConflictingLockfiles) {
    return result(false, 'Installed-state verification requires an unambiguous npm lockfile v2/v3');
  }
  const reads = new Map<string, Promise<string | null>>();
  const read = (path: string) => {
    let pending = reads.get(path);
    if (!pending) { pending = options.readFile(path); reads.set(path, pending); }
    return pending;
  };
  try {
    // Source fingerprint describes intent only. Compare the actual runtime
    // manifests/configuration before inspecting the resolved and installed state.
    const runtimeFiles = await Promise.all(options.files.map(async (file) => {
      const path = normalizeWorkspacePath(file.path);
      if (!snapshot.manifestPaths.includes(path) && !/^(?:.*\/)?(?:\.npmrc|pnpm-workspace\.ya?ml|\.yarnrc\.yml)$/.test(path)) return file;
      const content = await read(path);
      if (content === null) throw new Error(`Runtime file missing: ${path}`);
      return { ...file, content };
    }));
    const actual = buildNodeDependencySnapshot({
      files: runtimeFiles, workspaceRoot: root, targetId: snapshot.targetId,
      extraDependencies: options.extraDependencies,
    });
    if (!actual.valid || actual.manifestHash !== snapshot.manifestHash) return result(false, 'Runtime manifests differ from requested revision');
    const npmrc = await read(join(root, '.npmrc')) || '';
    if (/^\s*(?:omit|only|production|optional|workspaces|workspace|package-lock)\s*=/mi.test(npmrc)) {
      return result(false, 'Dependency-group/workspace npm configuration requires explicit verification support');
    }
    let lockPath = join(root, 'npm-shrinkwrap.json');
    let lockText = await read(lockPath);
    if (lockText === null) { lockPath = join(root, 'package-lock.json'); lockText = await read(lockPath); }
    if (!lockText) return result(false, 'No authoritative runtime npm lockfile');
    const lock = JSON.parse(lockText) as { lockfileVersion?: number; packages?: Record<string, LockPackage> };
    if (![2, 3].includes(lock.lockfileVersion || 0) || !lock.packages) return result(false, 'Unsupported npm lockfile format');
    const packages = lock.packages;
    for (const manifestPath of snapshot.manifestPaths) {
      const manifest = JSON.parse((await read(manifestPath))!) as Manifest;
      if (Object.keys(manifest.overrides || {}).length || Object.keys(manifest.resolutions || {}).length) {
        return result(false, 'Override/resolution verification is not supported');
      }
      const dir = parent(manifestPath);
      const relativeDir = root ? dir.slice(root.length).replace(/^\//, '') : dir;
      const lockedManifest = packages[relativeDir];
      if (!lockedManifest) return result(false, `Lockfile lacks workspace ${dir || '/'}`);
      for (const group of groups) {
        if (canonical(manifest[group]) !== canonical(lockedManifest[group])) {
          return result(false, `Lockfile ${group} differ from requested manifest at ${manifestPath}`);
        }
      }
      // Optional dependencies override dependencies; dev dependencies are needed
      // by the IDE. Legacy peer policy is explicit in the existing installer.
      const direct = { ...manifest.peerDependencies, ...manifest.devDependencies, ...manifest.dependencies, ...manifest.optionalDependencies };
      for (const [name, requested] of Object.entries(direct)) {
        if (!safeName.test(name) || name === '..' || typeof requested !== 'string') return result(false, 'Invalid dependency declaration');
        const peerOnly = name in (manifest.peerDependencies || {}) &&
          !(name in (manifest.dependencies || {})) && !(name in (manifest.devDependencies || {})) &&
          !(name in (manifest.optionalDependencies || {}));
        const optional = name in (manifest.optionalDependencies || {}) ||
          (peerOnly && manifest.peerDependenciesMeta?.[name]?.optional === true);
        const alias = /^npm:((?:@[^/]+\/)?[^@]+)@(.+)$/.exec(requested);
        const packageName = alias?.[1] || name;
        let range = alias?.[2] || requested;
        if (range.startsWith('workspace:')) range = range.slice(10);
        if (!validRange(range)) return result(false, `Unsupported dependency specifier for ${name}`);
        let cursor = dir;
        let found: { pkg: Manifest; path: string; locked: LockPackage } | null = null;
        let omittedLock: LockPackage | undefined;
        while (true) {
          const candidate = join(cursor, 'node_modules', name);
          const lockCandidate = root ? candidate.slice(root.length + 1) : candidate;
          omittedLock ??= packages[lockCandidate];
          const text = await read(join(candidate, 'package.json'));
          if (text !== null) {
            const relative = root ? candidate.startsWith(`${root}/`) ? candidate.slice(root.length + 1) : null : candidate;
            if (relative === null || !packages[relative]) return result(false, `Installed ${name} has no authoritative lock entry`);
            let locked = packages[relative];
            if (locked.link) {
              const resolved = locked.resolved || '';
              if (!snapshot.manifestPaths.includes(join(root, resolved, 'package.json'))) return result(false, `Unverified workspace link for ${name}`);
              locked = packages[resolved];
              if (!locked) return result(false, `Missing workspace lock entry for ${name}`);
              // Both the link-visible package and workspace source must match.
              const source = JSON.parse((await read(join(root, resolved, 'package.json'))) || 'null') as Manifest | null;
              const installed = JSON.parse(text) as Manifest;
              if (!source || source.name !== installed.name || source.version !== installed.version) return result(false, `Workspace link mismatch for ${name}`);
            }
            found = { pkg: JSON.parse(text) as Manifest, path: candidate, locked };
            break;
          }
          if (cursor === root || !cursor) break;
          cursor = parent(cursor);
        }
        if (!found) {
          if (optional && omittedLock?.optional && omittedLock.version &&
              valid(omittedLock.version) && satisfies(omittedLock.version, range)) continue;
          if (peerOnly && (optional || /^\s*legacy-peer-deps\s*=\s*true/mi.test(npmrc))) continue;
          return result(false, `Missing installed direct dependency ${name} in ${dir || '/'}`);
        }
        const { pkg, locked, path } = found;
        if (pkg.name !== packageName || !pkg.version || !valid(pkg.version) ||
            !satisfies(pkg.version, range) || pkg.version !== locked.version) {
          return result(false, `Installed/locked version does not satisfy ${name}@${requested}`);
        }
        evidence.push({ name, requested, version: pkg.version, path, lockPath });
      }
    }
    // Detect mutation during asynchronous metadata reads; no success from a mixed revision.
    for (const [path, value] of reads) {
      if (await options.readFile(path) !== await value) return result(false, 'Runtime dependency state changed during verification');
    }
    return result(true, 'Requested direct graph matches runtime manifests, npm lockfile and installed package metadata');
  } catch {
    return result(false, 'Dependency metadata is missing, malformed or unreadable');
  }
}
