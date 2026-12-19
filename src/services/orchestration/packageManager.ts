/**
 * MR-13 Unified Engine-Aware Package Manager & Framework Compatibility Evaluator.
 *
 * Re-evaluates PyPI, Composer, RubyGems, webR, and Wasmer ecosystems honestly
 * under restrictive browser sandbox CSP. Zero unrestricted outbound fetches.
 */

export type PackageEcosystemId = 'pyodide' | 'composer' | 'rubygems' | 'webr' | 'wasmer';

export interface PackageCatalogEntry {
  name: string;
  ecosystem: PackageEcosystemId;
  pinnedVersion: string;
  status: 'supported-local' | 'allowlisted-cdn' | 'blocked-csp' | 'unsupported-native';
  license: string;
  notes: string;
}

export interface FrameworkReEvaluation {
  framework: string;
  ecosystem: 'python' | 'php' | 'ruby' | 'r';
  serverStatus: 'unsupported-sockets';
  localHandlerStatus: 'supported-in-process' | 'unsupported';
  dependencyStatus: 'compatible-pinned' | 'missing-lockfile' | 'native-ext-blocked' | 'csp-blocked';
  notes: string;
}

export const FRAMEWORK_COMPATIBILITY_EVALUATION: readonly FrameworkReEvaluation[] = [
  {
    framework: 'Flask',
    ecosystem: 'python',
    serverStatus: 'unsupported-sockets',
    localHandlerStatus: 'unsupported',
    dependencyStatus: 'missing-lockfile',
    notes: 'Not included in Pyodide 0.27.8 lockfile; app.run() TCP sockets unsupported. Pure-Python WSGI handlers run in-process.',
  },
  {
    framework: 'FastAPI',
    ecosystem: 'python',
    serverStatus: 'unsupported-sockets',
    localHandlerStatus: 'unsupported',
    dependencyStatus: 'missing-lockfile',
    notes: 'Not included in Pyodide 0.27.8 lockfile (uvicorn/pydantic-core native); pure-Python ASGI handlers run in-process.',
  },
  {
    framework: 'Django',
    ecosystem: 'python',
    serverStatus: 'unsupported-sockets',
    localHandlerStatus: 'unsupported',
    dependencyStatus: 'missing-lockfile',
    notes: 'Not included in Pyodide 0.27.8 lockfile; runserver and external DB drivers unsupported.',
  },
  {
    framework: 'Laravel',
    ecosystem: 'php',
    serverStatus: 'unsupported-sockets',
    localHandlerStatus: 'unsupported',
    dependencyStatus: 'csp-blocked',
    notes: 'Composer network installs blocked by sandbox CSP; pre-vendored pure-PHP routes require manual vendor/ files.',
  },
  {
    framework: 'Symfony',
    ecosystem: 'php',
    serverStatus: 'unsupported-sockets',
    localHandlerStatus: 'unsupported',
    dependencyStatus: 'csp-blocked',
    notes: 'Requires Composer dependency tree; no live Packagist installs inside sandbox.',
  },
  {
    framework: 'Slim',
    ecosystem: 'php',
    serverStatus: 'unsupported-sockets',
    localHandlerStatus: 'supported-in-process',
    dependencyStatus: 'csp-blocked',
    notes: 'Works in-process with PHP-WASM when pure-PHP vendor/autoload.php is vendored in workspace.',
  },
  {
    framework: 'Sinatra',
    ecosystem: 'ruby',
    serverStatus: 'unsupported-sockets',
    localHandlerStatus: 'supported-in-process',
    dependencyStatus: 'csp-blocked',
    notes: 'Pure-Ruby Rack call(env) works locally if vendored under vendor/; Bundler network installs blocked.',
  },
  {
    framework: 'Rails',
    ecosystem: 'ruby',
    serverStatus: 'unsupported-sockets',
    localHandlerStatus: 'unsupported',
    dependencyStatus: 'native-ext-blocked',
    notes: 'Blocked by native C gems (nokogiri, pg, sqlite3, bootsnap, puma) and POSIX forks.',
  },
  {
    framework: 'Hanami',
    ecosystem: 'ruby',
    serverStatus: 'unsupported-sockets',
    localHandlerStatus: 'unsupported',
    dependencyStatus: 'native-ext-blocked',
    notes: 'Blocked by native C extension dependencies and Bundler network installs.',
  },
];

export const CURATED_ECOSYSTEM_PACKAGES: readonly PackageCatalogEntry[] = [
  { name: 'numpy', ecosystem: 'pyodide', pinnedVersion: 'pyodide-0.27.8', status: 'supported-local', license: 'BSD-3-Clause', notes: 'Pinned in Pyodide 0.27.8 lockfile.' },
  { name: 'pandas', ecosystem: 'pyodide', pinnedVersion: 'pyodide-0.27.8', status: 'supported-local', license: 'BSD-3-Clause', notes: 'Pinned in Pyodide 0.27.8 lockfile.' },
  { name: 'scipy', ecosystem: 'pyodide', pinnedVersion: 'pyodide-0.27.8', status: 'supported-local', license: 'BSD-3-Clause', notes: 'Pinned in Pyodide 0.27.8 lockfile.' },
  { name: 'matplotlib', ecosystem: 'pyodide', pinnedVersion: 'pyodide-0.27.8', status: 'supported-local', license: 'PSF-based', notes: 'Pinned in Pyodide 0.27.8 lockfile.' },
  { name: 'ggplot2', ecosystem: 'webr', pinnedVersion: '4.0.3 (repo.r-wasm.org)', status: 'allowlisted-cdn', license: 'MIT', notes: 'Browser-verified live install in webR 0.6.1 (MR-13, 7628ms).' },
  { name: 'dplyr', ecosystem: 'webr', pinnedVersion: '1.2.1 (repo.r-wasm.org)', status: 'allowlisted-cdn', license: 'MIT', notes: 'Browser-verified live install in webR 0.6.1 (MR-13, 2029ms).' },
  { name: 'tidyr', ecosystem: 'webr', pinnedVersion: '1.3.2 (repo.r-wasm.org)', status: 'allowlisted-cdn', license: 'MIT', notes: 'Browser-verified live install in webR 0.6.1 (MR-13, 7038ms).' },
  { name: 'readr', ecosystem: 'webr', pinnedVersion: '2.2.0 (repo.r-wasm.org)', status: 'allowlisted-cdn', license: 'MIT', notes: 'Browser-verified live install in webR 0.6.1 (MR-13, 10332ms).' },
  { name: 'slim/slim', ecosystem: 'composer', pinnedVersion: 'vendor-only', status: 'blocked-csp', license: 'MIT', notes: 'Packagist blocked by sandbox CSP; vendor manually.' },
  { name: 'sinatra', ecosystem: 'rubygems', pinnedVersion: 'vendor-only', status: 'blocked-csp', license: 'MIT', notes: 'RubyGems blocked by sandbox CSP; vendor manually.' },
  { name: 'nokogiri', ecosystem: 'rubygems', pinnedVersion: 'n/a', status: 'unsupported-native', license: 'MIT', notes: 'Requires native C libxml2/libxslt extension.' },
  { name: 'wasmer/bash', ecosystem: 'wasmer', pinnedVersion: 'blocked', status: 'blocked-csp', license: 'varies', notes: 'External Wasmer registry downloads disabled by sandbox policy.' },
];

export interface PackageOperationResult {
  ok: boolean;
  ecosystem: PackageEcosystemId;
  name: string;
  action: 'install' | 'remove' | 'update';
  version?: string;
  cached?: boolean;
  message: string;
}

export class UnifiedPackageManager {
  private installed = new Map<string, { ecosystem: PackageEcosystemId; name: string; version: string }>();

  public search(query: string, ecosystem?: PackageEcosystemId): PackageCatalogEntry[] {
    const q = (query || '').trim().toLowerCase();
    return CURATED_ECOSYSTEM_PACKAGES.filter((p) => {
      if (ecosystem && p.ecosystem !== ecosystem) return false;
      if (!q) return true;
      return p.name.toLowerCase().includes(q) || p.notes.toLowerCase().includes(q);
    });
  }

  public listInstalled(ecosystem?: PackageEcosystemId) {
    return [...this.installed.values()].filter((p) => !ecosystem || p.ecosystem === ecosystem);
  }

  public checkCompatibility(ecosystem: PackageEcosystemId, name: string): PackageCatalogEntry | null {
    return (
      CURATED_ECOSYSTEM_PACKAGES.find(
        (p) => p.ecosystem === ecosystem && p.name.toLowerCase() === name.trim().toLowerCase(),
      ) ?? null
    );
  }

  public async install(
    ecosystem: PackageEcosystemId,
    name: string,
    onProgress?: (label: string) => void,
    installer?: (pkgName: string) => Promise<void>,
  ): Promise<PackageOperationResult> {
    const entry = this.checkCompatibility(ecosystem, name);
    if (entry && (entry.status === 'blocked-csp' || entry.status === 'unsupported-native')) {
      return {
        ok: false,
        ecosystem,
        name,
        action: 'install',
        message: `Install blocked (${entry.status}): ${entry.notes}`,
      };
    }
    if (!entry && (ecosystem === 'composer' || ecosystem === 'rubygems' || ecosystem === 'wasmer')) {
      return {
        ok: false,
        ecosystem,
        name,
        action: 'install',
        message: `External ${ecosystem} registry downloads are blocked by sandbox CSP. Use vendored local packages.`,
      };
    }
    const key = `${ecosystem}:${name}`;
    if (this.installed.has(key)) {
      return {
        ok: true,
        ecosystem,
        name,
        action: 'install',
        version: this.installed.get(key)!.version,
        cached: true,
        message: `${name} already installed/cached.`,
      };
    }
    onProgress?.(`Installing ${name} (${ecosystem})...`);
    if (installer) {
      await installer(name);
    }
    const version = entry?.pinnedVersion ?? 'pinned';
    this.installed.set(key, { ecosystem, name, version });
    return {
      ok: true,
      ecosystem,
      name,
      action: 'install',
      version,
      cached: false,
      message: `Installed ${name} (${version}).`,
    };
  }

  public async update(
    ecosystem: PackageEcosystemId,
    name: string,
    onProgress?: (label: string) => void,
    installer?: (pkgName: string) => Promise<void>,
  ): Promise<PackageOperationResult> {
    const entry = this.checkCompatibility(ecosystem, name);
    if (entry && (entry.status === 'blocked-csp' || entry.status === 'unsupported-native')) {
      return {
        ok: false,
        ecosystem,
        name,
        action: 'update',
        message: `Update blocked (${entry.status}): ${entry.notes}`,
      };
    }
    if (!entry && (ecosystem === 'composer' || ecosystem === 'rubygems' || ecosystem === 'wasmer')) {
      return {
        ok: false,
        ecosystem,
        name,
        action: 'update',
        message: `External ${ecosystem} registry updates are blocked by sandbox CSP. Use vendored local packages.`,
      };
    }
    const key = `${ecosystem}:${name}`;
    onProgress?.(`Updating ${name} (${ecosystem})...`);
    if (installer) {
      await installer(name);
    }
    const version = entry?.pinnedVersion ?? 'pinned';
    this.installed.set(key, { ecosystem, name, version });
    return {
      ok: true,
      ecosystem,
      name,
      action: 'update',
      version,
      cached: false,
      message: `Updated ${name} (${version}).`,
    };
  }

  public getOfflineCacheInfo(): { count: number; ecosystems: Record<string, number> } {
    const ecosystems: Record<string, number> = {};
    for (const item of this.installed.values()) {
      ecosystems[item.ecosystem] = (ecosystems[item.ecosystem] ?? 0) + 1;
    }
    return { count: this.installed.size, ecosystems };
  }

  public remove(ecosystem: PackageEcosystemId, name: string): PackageOperationResult {
    const key = `${ecosystem}:${name}`;
    const existed = this.installed.delete(key);
    return {
      ok: existed,
      ecosystem,
      name,
      action: 'remove',
      message: existed ? `Removed ${name}.` : `${name} was not installed.`,
    };
  }
}

export const defaultUnifiedPackageManager = new UnifiedPackageManager();
