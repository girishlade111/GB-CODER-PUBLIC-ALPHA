import { parsePackageJson as parseExistingPackageJson } from '../import/projectDetection';

/**
 * Passive Manifest & Configuration Parsers (MR-02).
 *
 * Strictly zero execution, zero eval, zero network I/O, bounded input length.
 * Reuses existing `parsePackageJson` from `projectDetection.ts`.
 */

export const MAX_MANIFEST_PARSE_BYTES = 512 * 1024;

export type ManifestKind =
  | 'package.json'
  | 'pnpm-workspace.yaml'
  | 'lerna.json'
  | 'nx.json'
  | 'turbo.json'
  | 'lockfile'
  | 'pyproject.toml'
  | 'requirements.txt'
  | 'composer.json'
  | 'Gemfile'
  | 'Cargo.toml'
  | 'go.mod'
  | 'pom.xml'
  | 'build.gradle'
  | 'dotnet-project'
  | 'dotnet-solution'
  | 'pubspec.yaml'
  | 'Package.swift'
  | 'build.zig'
  | 'CMakeLists.txt'
  | 'Makefile'
  | 'Dockerfile'
  | 'docker-compose'
  | 'wordpress-config';

export interface ParsedManifest {
  kind: ManifestKind;
  path: string;
  languages: string[];
  packageManager?: string;
  dependencies: Record<string, string>;
  devDependencies: Record<string, string>;
  scripts: Record<string, string>;
  workspaces: string[];
  entryPoints: string[];
  frameworkHints: string[];
  databaseHints: string[];
  nativeDependencyWarnings: string[];
  parseError?: string;
  truncated?: boolean;
}

const PYTHON_NATIVE_DEPS = new Set([
  'torch',
  'pytorch',
  'tensorflow',
  'psycopg2',
  'psycopg2-binary',
  'mysqlclient',
  'opencv-python',
  'opencv-python-headless',
  'playwright',
  'selenium',
  'grpcio',
  'uvloop',
  'greenlet',
  'pycuda',
]);

const NODE_NATIVE_DEPS = new Set([
  'node-gyp',
  'node-pty',
  'better-sqlite3',
  'sharp',
  'lmdb',
  'sqlite3',
  'canvas',
  'fsevents',
  'bcrypt',
  'argon2',
  're2',
  'node-sass',
  '@grpc/grpc-js',
  'playwright',
  'puppeteer',
  'electron',
]);

const DATABASE_DEP_HINTS: Array<{ pattern: RegExp; db: string }> = [
  { pattern: /^(?:pg|postgres|@electric-sql\/pglite|psycopg2(?:-binary)?|psycopg|asyncpg)$/i, db: 'postgresql' },
  { pattern: /^(?:sqlite3|better-sqlite3|sql\.js|libsql|@libsql\/client)$/i, db: 'sqlite' },
  { pattern: /^(?:duckdb|@duckdb\/duckdb-wasm)$/i, db: 'duckdb' },
  { pattern: /^(?:mysql|mysql2|mysqlclient|pymysql)$/i, db: 'mysql' },
  { pattern: /^(?:mongoose|mongodb|pymongo)$/i, db: 'mongodb' },
  { pattern: /^(?:prisma|@prisma\/client|drizzle-orm|typeorm|sequelize|sqlalchemy)$/i, db: 'sql-orm' },
  { pattern: /^(?:redis|ioredis|@upstash\/redis)$/i, db: 'redis' },
];

function boundedContent(raw: string | undefined): { text: string; truncated: boolean } {
  const input = typeof raw === 'string' ? raw : '';
  if (input.length <= MAX_MANIFEST_PARSE_BYTES) {
    return { text: input, truncated: false };
  }
  return { text: input.slice(0, MAX_MANIFEST_PARSE_BYTES), truncated: true };
}

function baseManifest(kind: ManifestKind, path: string, languages: string[] = []): ParsedManifest {
  return {
    kind,
    path,
    languages,
    dependencies: {},
    devDependencies: {},
    scripts: {},
    workspaces: [],
    entryPoints: [],
    frameworkHints: [],
    databaseHints: [],
    nativeDependencyWarnings: [],
  };
}

function detectDatabaseHints(depNames: string[]): string[] {
  const found = new Set<string>();
  for (const name of depNames) {
    for (const rule of DATABASE_DEP_HINTS) {
      if (rule.pattern.test(name)) {
        found.add(rule.db);
      }
    }
  }
  return Array.from(found).sort();
}

function safeParseJsonObject(raw: string): { data: Record<string, unknown> | null; error?: string } {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { data: null, error: 'Manifest JSON root must be an object.' };
    }
    return { data: parsed as Record<string, unknown> };
  } catch (err) {
    return { data: null, error: err instanceof Error ? err.message : 'Malformed JSON.' };
  }
}

export function classifyManifestKind(cleanPath: string): ManifestKind | null {
  const lower = cleanPath.toLowerCase();
  const base = lower.split('/').pop() || lower;

  if (base === 'package.json') return 'package.json';
  if (base === 'pnpm-workspace.yaml' || base === 'pnpm-workspace.yml') return 'pnpm-workspace.yaml';
  if (base === 'lerna.json') return 'lerna.json';
  if (base === 'nx.json') return 'nx.json';
  if (base === 'turbo.json') return 'turbo.json';
  if (
    base === 'package-lock.json' ||
    base === 'pnpm-lock.yaml' ||
    base === 'pnpm-lock.yml' ||
    base === 'yarn.lock' ||
    base === 'bun.lockb' ||
    base === 'bun.lock' ||
    base === 'npm-shrinkwrap.json'
  ) {
    return 'lockfile';
  }
  if (base === 'pyproject.toml') return 'pyproject.toml';
  if (/^requirements(?:[-_.a-z0-9]+)?\.txt$/i.test(base)) return 'requirements.txt';
  if (base === 'composer.json') return 'composer.json';
  if (base === 'gemfile') return 'Gemfile';
  if (base === 'cargo.toml') return 'Cargo.toml';
  if (base === 'go.mod') return 'go.mod';
  if (base === 'pom.xml') return 'pom.xml';
  if (base === 'build.gradle' || base === 'build.gradle.kts') return 'build.gradle';
  if (/\.(?:csproj|fsproj|vbproj)$/i.test(base)) return 'dotnet-project';
  if (/\.sln$/i.test(base)) return 'dotnet-solution';
  if (base === 'pubspec.yaml' || base === 'pubspec.yml') return 'pubspec.yaml';
  if (base === 'package.swift') return 'Package.swift';
  if (base === 'build.zig') return 'build.zig';
  if (base === 'cmakelists.txt') return 'CMakeLists.txt';
  if (base === 'makefile' || base === 'gnumakefile') return 'Makefile';
  if (base === 'dockerfile' || base.startsWith('dockerfile.')) return 'Dockerfile';
  if (/^docker-compose(?:\.[a-z0-9_-]+)?\.ya?ml$/i.test(base)) return 'docker-compose';
  if (base === 'blueprint.json' || base === 'wp-config.php') return 'wordpress-config';
  return null;
}

export function parsePackageJsonManifest(path: string, rawContent?: string): ParsedManifest {
  const m = baseManifest('package.json', path, ['javascript']);
  const { text, truncated } = boundedContent(rawContent);
  m.truncated = truncated;
  if (!text.trim()) {
    m.parseError = 'Empty package.json.';
    return m;
  }

  // Reuse existing parser, plus explicit JSON error reporting for malformed manifests.
  const existing = parseExistingPackageJson(text);
  const rawCheck = safeParseJsonObject(text);
  if (!existing && rawCheck.error) {
    m.parseError = rawCheck.error;
    return m;
  }

  const data = rawCheck.data ?? (existing as Record<string, unknown>);
  const readRecord = (val: unknown): Record<string, string> => {
    if (!val || typeof val !== 'object' || Array.isArray(val)) return {};
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (typeof v === 'string') out[k] = v;
    }
    return out;
  };

  m.dependencies = readRecord(data.dependencies);
  m.devDependencies = readRecord(data.devDependencies);
  m.scripts = readRecord(data.scripts);

  if (typeof data.packageManager === 'string') {
    const pmMatch = /^(npm|pnpm|yarn|bun)@/i.exec(data.packageManager.trim());
    if (pmMatch) m.packageManager = pmMatch[1].toLowerCase();
  }

  if (Array.isArray(data.workspaces)) {
    m.workspaces = data.workspaces.filter((w): w is string => typeof w === 'string');
  } else if (
    data.workspaces &&
    typeof data.workspaces === 'object' &&
    Array.isArray((data.workspaces as { packages?: unknown }).packages)
  ) {
    m.workspaces = ((data.workspaces as { packages: unknown[] }).packages).filter(
      (w): w is string => typeof w === 'string',
    );
  }

  for (const field of ['main', 'module', 'types']) {
    if (typeof data[field] === 'string' && data[field].trim()) {
      m.entryPoints.push(data[field].trim());
    }
  }
  if (typeof data.bin === 'string' && data.bin.trim()) {
    m.entryPoints.push(data.bin.trim());
  } else if (data.bin && typeof data.bin === 'object' && !Array.isArray(data.bin)) {
    for (const val of Object.values(data.bin as Record<string, unknown>)) {
      if (typeof val === 'string' && val.trim()) m.entryPoints.push(val.trim());
    }
  }

  const allDeps = [...Object.keys(m.dependencies), ...Object.keys(m.devDependencies)];
  if (allDeps.some((d) => d === 'typescript' || d.startsWith('@types/'))) {
    m.languages.push('typescript');
  }
  const JS_FRAMEWORK_HINTS: Array<[string, string]> = [
    ['react', 'react'],
    ['vue', 'vue'],
    ['@angular/core', 'angular'],
    ['svelte', 'svelte'],
    ['solid-js', 'solid'],
    ['@solidjs/start', 'solid'],
    ['preact', 'preact'],
    ['next', 'nextjs'],
    ['nuxt', 'nuxt'],
    ['@sveltejs/kit', 'sveltekit'],
    ['@remix-run/react', 'remix'],
    ['@react-router/dev', 'remix'],
    ['astro', 'astro'],
    ['gatsby', 'gatsby'],
    ['vite', 'vite'],
    ['express', 'express'],
    ['fastify', 'fastify'],
    ['@nestjs/core', 'nestjs'],
    ['hono', 'hono'],
    ['koa', 'koa'],
  ];
  const hintSet = new Set<string>();
  for (const [dep, hint] of JS_FRAMEWORK_HINTS) {
    if (allDeps.includes(dep)) hintSet.add(hint);
  }
  m.frameworkHints = Array.from(hintSet).sort();
  m.databaseHints = detectDatabaseHints(allDeps);

  for (const dep of allDeps) {
    if (NODE_NATIVE_DEPS.has(dep.toLowerCase())) {
      m.nativeDependencyWarnings.push(
        `Dependency "${dep}" requires native OS binaries or host bindings unsupported in browser WebContainer.`,
      );
    }
  }

  return m;
}

function parseYamlListField(text: string, sectionKey: string): string[] {
  const lines = text.split(/\r?\n/);
  const items: string[] = [];
  let inSection = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    if (new RegExp(`^${sectionKey}\\s*:`).test(trimmed)) {
      inSection = true;
      continue;
    }
    if (inSection) {
      const itemMatch = /^-\s+['"]?([^'"]+)['"]?$/.exec(trimmed);
      if (itemMatch) {
        items.push(itemMatch[1].trim());
      } else if (/^[a-zA-Z0-9_-]+\s*:/.test(trimmed)) {
        break;
      }
    }
  }
  return items;
}

function parsePyprojectToml(path: string, rawContent?: string): ParsedManifest {
  const m = baseManifest('pyproject.toml', path, ['python']);
  const { text, truncated } = boundedContent(rawContent);
  m.truncated = truncated;
  if (!text.trim()) return m;

  m.packageManager = /\[tool\.poetry\]/i.test(text) ? 'poetry' : /\[tool\.uv\]/i.test(text) ? 'uv' : 'pip';

  const lines = text.split(/\r?\n/);
  let section = '';
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const secMatch = /^\[([^\]]+)\]$/.exec(trimmed);
    if (secMatch) {
      section = secMatch[1].toLowerCase();
      continue;
    }
    if (section === 'tool.poetry.dependencies' || section === 'project.optional-dependencies') {
      const kv = /^([A-Za-z0-9_.-]+)\s*=\s*(.+)$/.exec(trimmed);
      if (kv && kv[1].toLowerCase() !== 'python') {
        m.dependencies[kv[1]] = kv[2].replace(/^['"]|['"]$/g, '').trim();
      }
    } else if (section === 'project.scripts' || section === 'tool.poetry.scripts') {
      const kv = /^([A-Za-z0-9_.-]+)\s*=\s*['"]?([^'"]+)['"]?$/.exec(trimmed);
      if (kv) m.scripts[kv[1]] = kv[2].trim();
    } else if (section === 'project' && /^dependencies\s*=\s*\[/i.test(trimmed)) {
      const bracketMatch = /\[([^\]]*)\]/.exec(trimmed);
      if (bracketMatch) {
        for (const token of bracketMatch[1].split(',')) {
          const cleaned = token.trim().replace(/^['"]|['"]$/g, '');
          const name = /^([A-Za-z0-9_.-]+)/.exec(cleaned)?.[1];
          if (name) m.dependencies[name] = cleaned.slice(name.length).trim() || '*';
        }
      }
    }
  }

  // Framework and native dep detection
  const depNames = Object.keys(m.dependencies);
  for (const fw of ['django', 'flask', 'fastapi', 'streamlit', 'pytest', 'uvicorn']) {
    if (depNames.some((d) => d.toLowerCase() === fw) || new RegExp(`["']${fw}[\\s><=!~'"]`, 'i').test(text)) {
      m.frameworkHints.push(fw);
    }
  }
  m.databaseHints = detectDatabaseHints(depNames);
  for (const dep of depNames) {
    if (PYTHON_NATIVE_DEPS.has(dep.toLowerCase())) {
      m.nativeDependencyWarnings.push(
        `Python package "${dep}" depends on native C/CUDA/OS bindings unsupported in Pyodide.`,
      );
    }
  }
  return m;
}

function parseRequirementsTxt(path: string, rawContent?: string): ParsedManifest {
  const m = baseManifest('requirements.txt', path, ['python']);
  const { text, truncated } = boundedContent(rawContent);
  m.truncated = truncated;
  m.packageManager = 'pip';

  for (const line of text.split(/\r?\n/)) {
    const clean = line.split('#')[0].trim();
    if (!clean || clean.startsWith('-')) continue;
    const match = /^([A-Za-z0-9_.-]+)(?:\[[^\]]*\])?\s*(.*)$/.exec(clean);
    if (!match) continue;
    const pkg = match[1];
    m.dependencies[pkg] = match[2].trim() || '*';
    if (PYTHON_NATIVE_DEPS.has(pkg.toLowerCase())) {
      m.nativeDependencyWarnings.push(
        `Python package "${pkg}" depends on native C/CUDA/OS bindings unsupported in Pyodide.`,
      );
    }
  }

  const depNames = Object.keys(m.dependencies);
  for (const fw of ['django', 'flask', 'fastapi', 'streamlit', 'pytest', 'uvicorn']) {
    if (depNames.some((d) => d.toLowerCase() === fw)) m.frameworkHints.push(fw);
  }
  m.databaseHints = detectDatabaseHints(depNames);
  return m;
}

function parseComposerJson(path: string, rawContent?: string): ParsedManifest {
  const m = baseManifest('composer.json', path, ['php']);
  const { text, truncated } = boundedContent(rawContent);
  m.truncated = truncated;
  m.packageManager = 'composer';
  const { data, error } = safeParseJsonObject(text);
  if (error || !data) {
    m.parseError = error;
    return m;
  }
  for (const [k, v] of Object.entries((data.require ?? {}) as Record<string, unknown>)) {
    if (typeof v === 'string') m.dependencies[k] = v;
  }
  for (const [k, v] of Object.entries((data['require-dev'] ?? {}) as Record<string, unknown>)) {
    if (typeof v === 'string') m.devDependencies[k] = v;
  }
  for (const [k, v] of Object.entries((data.scripts ?? {}) as Record<string, unknown>)) {
    if (typeof v === 'string') m.scripts[k] = v;
  }
  const deps = Object.keys(m.dependencies);
  if (deps.some((d) => d.includes('laravel/framework'))) m.frameworkHints.push('laravel');
  if (deps.some((d) => d.includes('symfony/'))) m.frameworkHints.push('symfony');
  if (deps.some((d) => d.includes('wordpress') || d.includes('wpackagist'))) m.frameworkHints.push('wordpress');
  return m;
}

function parseGemfile(path: string, rawContent?: string): ParsedManifest {
  const m = baseManifest('Gemfile', path, ['ruby']);
  const { text, truncated } = boundedContent(rawContent);
  m.truncated = truncated;
  m.packageManager = 'bundler';
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*gem\s+['"]([^'"]+)['"](?:\s*,\s*['"]([^'"]+)['"])?/.exec(line);
    if (match) m.dependencies[match[1]] = match[2] || '*';
  }
  for (const fw of ['rails', 'sinatra', 'jekyll', 'rspec']) {
    if (m.dependencies[fw]) m.frameworkHints.push(fw);
  }
  return m;
}

function parseCargoToml(path: string, rawContent?: string): ParsedManifest {
  const m = baseManifest('Cargo.toml', path, ['rust']);
  const { text, truncated } = boundedContent(rawContent);
  m.truncated = truncated;
  m.packageManager = 'cargo';

  let section = '';
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const sec = /^\[([^\]]+)\]$/.exec(trimmed);
    if (sec) {
      section = sec[1].toLowerCase();
      continue;
    }
    if (section === 'workspace' && /^members\s*=\s*\[/.test(trimmed)) {
      const bracket = /\[([^\]]*)\]/.exec(trimmed);
      if (bracket) {
        for (const item of bracket[1].split(',')) {
          const val = item.trim().replace(/^['"]|['"]$/g, '');
          if (val) m.workspaces.push(val);
        }
      }
    } else if (section === 'dependencies' || section === 'dev-dependencies') {
      const kv = /^([A-Za-z0-9_-]+)\s*=\s*(.+)$/.exec(trimmed);
      if (kv) {
        const target = section === 'dependencies' ? m.dependencies : m.devDependencies;
        target[kv[1]] = kv[2].replace(/^['"]|['"]$/g, '').trim();
      }
    } else if (section === 'bin' && /^path\s*=\s*['"]([^'"]+)['"]/.test(trimmed)) {
      const p = /^path\s*=\s*['"]([^'"]+)['"]/.exec(trimmed)?.[1];
      if (p) m.entryPoints.push(p);
    }
  }
  return m;
}

function parseGoMod(path: string, rawContent?: string): ParsedManifest {
  const m = baseManifest('go.mod', path, ['go']);
  const { text, truncated } = boundedContent(rawContent);
  m.truncated = truncated;
  m.packageManager = 'go';
  let inRequire = false;
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('//')) continue;
    if (trimmed === 'require (') {
      inRequire = true;
      continue;
    }
    if (inRequire && trimmed === ')') {
      inRequire = false;
      continue;
    }
    const reqLine = inRequire ? trimmed : /^require\s+(.+)$/.exec(trimmed)?.[1];
    if (reqLine) {
      const parts = reqLine.split(/\s+/);
      if (parts[0]) m.dependencies[parts[0]] = parts[1] || '*';
    }
  }
  return m;
}

function parsePomXml(path: string, rawContent?: string): ParsedManifest {
  const m = baseManifest('pom.xml', path, ['java']);
  const { text, truncated } = boundedContent(rawContent);
  m.truncated = truncated;
  m.packageManager = 'maven';
  if (/spring-boot/i.test(text)) m.frameworkHints.push('spring-boot');
  if (/quarkus/i.test(text)) m.frameworkHints.push('quarkus');
  if (!/<project[\s>]/i.test(text)) m.parseError = 'Missing <project> root element in pom.xml.';
  return m;
}

function parseGradle(path: string, rawContent?: string): ParsedManifest {
  const isKotlin = path.toLowerCase().endsWith('.kts');
  const m = baseManifest('build.gradle', path, isKotlin ? ['kotlin', 'java'] : ['groovy', 'java']);
  const { text, truncated } = boundedContent(rawContent);
  m.truncated = truncated;
  m.packageManager = 'gradle';
  if (/org\.springframework\.boot/i.test(text)) m.frameworkHints.push('spring-boot');
  if (/com\.android\./i.test(text)) m.frameworkHints.push('android');
  return m;
}

function parseDotnetProject(path: string, rawContent?: string): ParsedManifest {
  const lower = path.toLowerCase();
  const lang = lower.endsWith('.fsproj') ? 'fsharp' : lower.endsWith('.vbproj') ? 'vb' : 'csharp';
  const m = baseManifest('dotnet-project', path, [lang, 'dotnet']);
  const { text, truncated } = boundedContent(rawContent);
  m.truncated = truncated;
  m.packageManager = 'dotnet';
  if (/Microsoft\.NET\.Sdk\.Web/i.test(text)) m.frameworkHints.push('aspnet');
  if (/Microsoft\.NET\.Sdk\.BlazorWebAssembly/i.test(text)) m.frameworkHints.push('blazor-wasm');
  const pkgPattern = /<PackageReference\s+[^>]*Include="([^"]+)"(?:[^>]*Version="([^"]+)")?/gi;
  let match: RegExpExecArray | null;
  while ((match = pkgPattern.exec(text)) !== null) {
    m.dependencies[match[1]] = match[2] || '*';
  }
  return m;
}

function parseDotnetSolution(path: string, rawContent?: string): ParsedManifest {
  const m = baseManifest('dotnet-solution', path, ['dotnet']);
  const { text, truncated } = boundedContent(rawContent);
  m.truncated = truncated;
  m.packageManager = 'dotnet';
  const projPattern = /Project\([^)]+\)\s*=\s*"[^"]+",\s*"([^"]+\.(?:cs|fs|vb)proj)"/gi;
  let match: RegExpExecArray | null;
  while ((match = projPattern.exec(text)) !== null) {
    m.workspaces.push(match[1].replace(/\\/g, '/'));
  }
  return m;
}

function parsePubspecYaml(path: string, rawContent?: string): ParsedManifest {
  const m = baseManifest('pubspec.yaml', path, ['dart']);
  const { text, truncated } = boundedContent(rawContent);
  m.truncated = truncated;
  m.packageManager = 'pub';
  if (/^\s*flutter\s*:/m.test(text)) m.frameworkHints.push('flutter');
  return m;
}

function parsePackageSwift(path: string, rawContent?: string): ParsedManifest {
  const m = baseManifest('Package.swift', path, ['swift']);
  const { text, truncated } = boundedContent(rawContent);
  m.truncated = truncated;
  m.packageManager = 'swiftpm';
  if (/vapor/i.test(text)) m.frameworkHints.push('vapor');
  return m;
}

function parseBuildZig(path: string, rawContent?: string): ParsedManifest {
  const m = baseManifest('build.zig', path, ['zig']);
  const { text, truncated } = boundedContent(rawContent);
  m.truncated = truncated;
  m.packageManager = 'zig';
  const exeMatch = /\.name\s*=\s*"([^"]+)"/.exec(text);
  if (exeMatch && /addExecutable/i.test(text)) {
    m.scripts[exeMatch[1]] = 'zig build';
  }
  return m;
}

function parseCMakeLists(path: string, rawContent?: string): ParsedManifest {
  const m = baseManifest('CMakeLists.txt', path, ['c', 'cpp']);
  const { text, truncated } = boundedContent(rawContent);
  m.truncated = truncated;
  m.packageManager = 'cmake';
  const exeMatch = /add_executable\(\s*([A-Za-z0-9_.-]+)/gi;
  let match: RegExpExecArray | null;
  while ((match = exeMatch.exec(text)) !== null) {
    m.scripts[match[1]] = `cmake --build build --target ${match[1]}`;
  }
  return m;
}

function parseMakefile(path: string, rawContent?: string): ParsedManifest {
  const m = baseManifest('Makefile', path, []);
  const { text, truncated } = boundedContent(rawContent);
  m.truncated = truncated;
  m.packageManager = 'make';
  for (const line of text.split(/\r?\n/)) {
    const targetMatch = /^([a-zA-Z0-9_.-]+)\s*:(?![=:])/.exec(line);
    if (targetMatch && !targetMatch[1].startsWith('.')) {
      m.scripts[targetMatch[1]] = `make ${targetMatch[1]}`;
    }
  }
  return m;
}

function parseWorkspaceConfig(kind: ManifestKind, path: string, rawContent?: string): ParsedManifest {
  const m = baseManifest(kind, path, []);
  const { text, truncated } = boundedContent(rawContent);
  m.truncated = truncated;
  if (kind === 'pnpm-workspace.yaml') {
    m.packageManager = 'pnpm';
    m.workspaces = parseYamlListField(text, 'packages');
  } else if (kind === 'lerna.json') {
    const { data, error } = safeParseJsonObject(text);
    if (error) m.parseError = error;
    else if (data && Array.isArray(data.packages)) {
      m.workspaces = data.packages.filter((p): p is string => typeof p === 'string');
    }
  } else if (kind === 'turbo.json') {
    const { data, error } = safeParseJsonObject(text);
    if (error) m.parseError = error;
    else if (data && data.tasks && typeof data.tasks === 'object') {
      for (const taskName of Object.keys(data.tasks as Record<string, unknown>)) {
        m.scripts[taskName] = `turbo run ${taskName}`;
      }
    }
  } else if (kind === 'nx.json') {
    const { error } = safeParseJsonObject(text);
    if (error) m.parseError = error;
  }
  return m;
}

function parseLockfile(path: string): ParsedManifest {
  const m = baseManifest('lockfile', path, []);
  const base = (path.split('/').pop() || path).toLowerCase();
  if (base === 'pnpm-lock.yaml' || base === 'pnpm-lock.yml') m.packageManager = 'pnpm';
  else if (base === 'yarn.lock') m.packageManager = 'yarn';
  else if (base === 'bun.lockb' || base === 'bun.lock') m.packageManager = 'bun';
  else m.packageManager = 'npm';
  return m;
}

/**
 * Passively parses a supported manifest or workspace configuration file.
 * Returns null if the path is not a recognized manifest.
 */
export function parseManifestFile(path: string, content?: string): ParsedManifest | null {
  const kind = classifyManifestKind(path);
  if (!kind) return null;
  switch (kind) {
    case 'package.json':
      return parsePackageJsonManifest(path, content);
    case 'pnpm-workspace.yaml':
    case 'lerna.json':
    case 'nx.json':
    case 'turbo.json':
      return parseWorkspaceConfig(kind, path, content);
    case 'lockfile':
      return parseLockfile(path);
    case 'pyproject.toml':
      return parsePyprojectToml(path, content);
    case 'requirements.txt':
      return parseRequirementsTxt(path, content);
    case 'composer.json':
      return parseComposerJson(path, content);
    case 'Gemfile':
      return parseGemfile(path, content);
    case 'Cargo.toml':
      return parseCargoToml(path, content);
    case 'go.mod':
      return parseGoMod(path, content);
    case 'pom.xml':
      return parsePomXml(path, content);
    case 'build.gradle':
      return parseGradle(path, content);
    case 'dotnet-project':
      return parseDotnetProject(path, content);
    case 'dotnet-solution':
      return parseDotnetSolution(path, content);
    case 'pubspec.yaml':
      return parsePubspecYaml(path, content);
    case 'Package.swift':
      return parsePackageSwift(path, content);
    case 'build.zig':
      return parseBuildZig(path, content);
    case 'CMakeLists.txt':
      return parseCMakeLists(path, content);
    case 'Makefile':
      return parseMakefile(path, content);
    case 'Dockerfile':
    case 'docker-compose': {
      const m = baseManifest(kind, path, []);
      m.nativeDependencyWarnings.push(
        `${kind} requires a container runtime not available in browser-only mode.`,
      );
      return m;
    }
    case 'wordpress-config': {
      const m = baseManifest(kind, path, ['php']);
      m.frameworkHints.push('wordpress');
      return m;
    }
  }
}
