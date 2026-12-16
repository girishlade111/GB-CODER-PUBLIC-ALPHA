/**
 * Unified Project Template Registry (Phase 12)
 *
 * Authoritative centralized registry for all framework starters, ready-made
 * website templates, preserved legacy static templates, and custom user templates.
 *
 * Design Guarantees:
 * - Zero eager template payload imports: every generator/payload loads lazily on demand.
 * - Preserves existing ProjectType ('plain' | 'react' | 'vue') and editorStyle ('plain' | 'vscode').
 * - Enforces metadata validation, duplicate-ID detection, alias collision checks,
 *   and path traversal safety on all generated files.
 * - Truthfully classifies runtime verification statuses:
 *   verified | experimental | cli-only | simulated | unsupported | planned.
 */

import {
  ALL_UNIFIED_CATEGORIES,
  type CodeTemplate,
  type TemplateCategory,
  type TemplateCategoryInfo,
  type TemplateCompatibilityInfo,
  type TemplateFramework,
  type TemplateKind,
  type TemplateLoader,
  type TemplateLoaderOptions,
  type TemplatePayload,
  type TemplateRegistryEntry,
  type TemplateRegistryValidationIssue,
  type TemplateRegistryValidationResult,
  type TemplateSupportStatus,
  type TemplateVerificationStatus,
  type UnifiedTemplateCategory,
  type UnifiedTemplateDescriptor,
} from './templateTypes';
import { languageForPath, type ProjectFile } from '../../types/files';
import {
  BUILTIN_REGISTRY_ENTRIES,
  CORE_WEBSITE_CATEGORIES,
} from './templateCatalogData';
import {
  PINNED_REMOTE_TEMPLATES,
  isPinnedOfficialArtifact,
} from './pinnedRemoteManifest';

export * from './templateTypes';
export { CORE_WEBSITE_CATEGORIES };

const CUSTOM_TEMPLATES_STORAGE_KEY = 'gbcoder_custom_templates';
const FAVORITE_TEMPLATES_STORAGE_KEY = 'gb-coder:favorite-templates';
const RECENT_TEMPLATES_STORAGE_KEY = 'gb-coder:recent-templates';

const VALID_UNIFIED_CATEGORY_SET = new Set<string>(ALL_UNIFIED_CATEGORIES);

/**
 * Validates a template relative file path.
 * Rejects path traversal (..), absolute paths, Windows drive paths, leading slashes, and null bytes.
 */
export function validateTemplatePath(path: string): { valid: boolean; reason?: string } {
  if (!path || typeof path !== 'string') {
    return { valid: false, reason: 'Path must be a non-empty string' };
  }
  if (path.includes('\0')) {
    return { valid: false, reason: 'Path contains forbidden null byte' };
  }
  if (/^[a-zA-Z]:/.test(path)) {
    return { valid: false, reason: 'Absolute Windows drive path is forbidden' };
  }
  if (path.startsWith('/') || path.startsWith('\\')) {
    return { valid: false, reason: 'Leading slashes not allowed in relative template paths' };
  }

  const normalized = path.replace(/\\/g, '/');
  const segments = normalized.split('/');
  for (const segment of segments) {
    if (segment === '..') {
      return { valid: false, reason: 'Path traversal (..) is strictly forbidden' };
    }
    if (segment === '.') {
      return { valid: false, reason: 'Current directory reference (.) in path segment is forbidden' };
    }
  }

  return { valid: true };
}

/**
 * Validates metadata completeness for a single template descriptor.
 */
export function validateRegistryEntry(
  descriptor: UnifiedTemplateDescriptor,
): TemplateRegistryValidationIssue[] {
  const issues: TemplateRegistryValidationIssue[] = [];
  const id = descriptor?.id || '<missing-id>';

  if (!descriptor.id || !/^[a-z0-9][a-z0-9._-]*$/i.test(descriptor.id)) {
    issues.push({
      templateId: id,
      field: 'id',
      message: 'Template ID must be a non-empty slug (alphanumeric, dot, underscore, hyphen).',
    });
  }
  if (!descriptor.name?.trim() || !descriptor.title?.trim()) {
    issues.push({
      templateId: id,
      field: 'name',
      message: 'Template must define non-empty name and title.',
    });
  }
  if (!descriptor.description?.trim()) {
    issues.push({
      templateId: id,
      field: 'description',
      message: 'Template must define a non-empty description.',
    });
  }
  if (descriptor.kind !== 'starter' && descriptor.kind !== 'website') {
    issues.push({
      templateId: id,
      field: 'kind',
      message: `Invalid template kind "${String(descriptor.kind)}". Expected "starter" or "website".`,
    });
  }
  if (!Array.isArray(descriptor.categories) || descriptor.categories.length === 0) {
    issues.push({
      templateId: id,
      field: 'categories',
      message: 'Template must belong to at least one unified category.',
    });
  } else {
    for (const cat of descriptor.categories) {
      if (!VALID_UNIFIED_CATEGORY_SET.has(cat)) {
        issues.push({
          templateId: id,
          field: 'categories',
          message: `Unknown unified category "${String(cat)}".`,
        });
      }
    }
  }
  if (!['plain', 'react', 'vue'].includes(descriptor.projectType)) {
    issues.push({
      templateId: id,
      field: 'projectType',
      message: `Invalid projectType "${String(descriptor.projectType)}".`,
    });
  }
  if (!['plain', 'vscode'].includes(descriptor.recommendedEditor)) {
    issues.push({
      templateId: id,
      field: 'recommendedEditor',
      message: `Invalid recommendedEditor "${String(descriptor.recommendedEditor)}".`,
    });
  }
  if (!['npm', 'pnpm', 'yarn'].includes(descriptor.packageManager)) {
    issues.push({
      templateId: id,
      field: 'packageManager',
      message: `Invalid packageManager "${String(descriptor.packageManager)}".`,
    });
  }
  if (
    descriptor.verificationStatus === 'verified' &&
    (descriptor.supportStatus === 'planned_phase_1e' || descriptor.supportStatus === 'planned_phase_1f')
  ) {
    issues.push({
      templateId: id,
      field: 'verificationStatus',
      message: 'Planned templates cannot claim verified compatibility.',
    });
  }
  return issues;
}

/**
 * Validates an entire list of template descriptors for metadata completeness,
 * duplicate IDs, and alias collisions.
 */
export function validateTemplateRegistry(
  descriptors: UnifiedTemplateDescriptor[],
): TemplateRegistryValidationResult {
  const issues: TemplateRegistryValidationIssue[] = [];
  const seenIds = new Map<string, string>();
  const seenAliases = new Map<string, string>();

  for (const d of descriptors) {
    issues.push(...validateRegistryEntry(d));
    const normId = (d.id || '').toLowerCase();
    if (normId) {
      if (seenIds.has(normId)) {
        issues.push({
          templateId: d.id,
          field: 'id',
          message: `Duplicate template ID "${d.id}".`,
        });
      } else {
        seenIds.set(normId, d.id);
      }
    }

    for (const alias of d.aliases || []) {
      const normAlias = alias.trim().toLowerCase();
      if (!normAlias) continue;
      if (seenIds.has(normAlias)) {
        issues.push({
          templateId: d.id,
          field: 'aliases',
          message: `Alias "${alias}" collides with existing template ID "${seenIds.get(normAlias)}".`,
        });
      } else if (seenAliases.has(normAlias)) {
        issues.push({
          templateId: d.id,
          field: 'aliases',
          message: `Alias "${alias}" collides with template "${seenAliases.get(normAlias)}".`,
        });
      } else {
        seenAliases.set(normAlias, d.id);
      }
    }
  }

  return {
    valid: issues.length === 0,
    issues,
  };
}

export function isRemoteTemplatePinnedTrusted(descriptor: UnifiedTemplateDescriptor): boolean {
  if (descriptor.source !== 'remote') return !descriptor.custom;
  if (!descriptor.remoteMetadata?.trustVerifiedByPinnedManifest) return false;
  return isPinnedOfficialArtifact({
    id: descriptor.id,
    version: descriptor.remoteMetadata.version,
    sha256: descriptor.remoteMetadata.sha256,
    archiveSize: descriptor.remoteMetadata.archiveSize,
  });
}

function createRemoteTemplateLoader(descriptor: UnifiedTemplateDescriptor): TemplateLoader {
  return async (options?: TemplateLoaderOptions): Promise<TemplatePayload> => {
    const { loadRemoteTemplatePayload } = await import('./remoteTemplateLoader');
    const result = await loadRemoteTemplatePayload(descriptor, options);
    return result.payload;
  };
}

class UnifiedTemplateRegistry {
  private entries = new Map<string, TemplateRegistryEntry>();
  private aliasIndex = new Map<string, string>();
  private customLoaded = false;
  private listeners = new Set<() => void>();
  private revision = 0;

  constructor(initialEntries: TemplateRegistryEntry[]) {
    for (const entry of initialEntries) {
      this.registerInternal(
        {
          ...entry.descriptor,
          source: entry.descriptor.source || 'bundled',
        },
        entry.loader,
        { overwrite: false },
      );
    }
    for (const remoteDescriptor of PINNED_REMOTE_TEMPLATES) {
      this.registerInternal(
        remoteDescriptor,
        createRemoteTemplateLoader(remoteDescriptor),
        { overwrite: false },
      );
    }
    const validation = validateTemplateRegistry(this.listAllRawDescriptors());
    if (!validation.valid) {
      const first = validation.issues[0];
      throw new Error(
        `Unified template registry validation failed (${validation.issues.length} issue(s)): [${first.templateId}] ${first.message}`,
      );
    }
  }

  public subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  public getSnapshot(): number {
    return this.revision;
  }

  private notifyListeners(): void {
    this.revision += 1;
    for (const listener of this.listeners) {
      try {
        listener();
      } catch {
        // Ignore subscriber errors
      }
    }
  }

  private ensureCustomTemplatesLoaded(): void {
    if (this.customLoaded) return;
    this.customLoaded = true;
    try {
      if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
      const raw = localStorage.getItem(CUSTOM_TEMPLATES_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as Array<CodeTemplate & { payload?: TemplatePayload }>;
      if (!Array.isArray(parsed)) return;
      for (const item of parsed) {
        if (!item?.id || !item?.name || !item?.payload) continue;
        const { payload, ...meta } = item;
        const descriptor = this.descriptorFromCodeTemplate(meta, { custom: true });
        this.registerInternal(descriptor, () => payload, { overwrite: true });
      }
    } catch {
      // Ignore malformed custom template storage
    }
  }

  private listAllRawDescriptors(): UnifiedTemplateDescriptor[] {
    return Array.from(this.entries.values(), (entry) => entry.descriptor);
  }

  private registerInternal(
    descriptor: UnifiedTemplateDescriptor,
    loader: TemplateLoader,
    options: { overwrite?: boolean } = {},
  ): void {
    const id = descriptor.id.trim();
    const existing = this.entries.get(id);
    if (existing && !options.overwrite) {
      throw new Error(`Duplicate template ID cannot be registered: "${id}"`);
    }

    if (existing) {
      for (const oldAlias of existing.descriptor.aliases || []) {
        this.aliasIndex.delete(oldAlias.trim().toLowerCase());
      }
    }

    const normalized: UnifiedTemplateDescriptor = {
      ...descriptor,
      id,
      categories: Array.from(new Set(descriptor.categories)),
      tags: Array.from(new Set(descriptor.tags || [])),
    };

    const issues = validateRegistryEntry(normalized);
    if (issues.length > 0) {
      throw new Error(`Invalid template descriptor "${id}": ${issues[0].message}`);
    }

    for (const alias of normalized.aliases || []) {
      const key = alias.trim().toLowerCase();
      if (!key) continue;
      if (this.entries.has(key) && key !== id.toLowerCase()) {
        throw new Error(`Alias "${alias}" on "${id}" collides with an existing template ID.`);
      }
      const owner = this.aliasIndex.get(key);
      if (owner && owner !== id && !options.overwrite) {
        throw new Error(`Alias "${alias}" on "${id}" is already claimed by "${owner}".`);
      }
    }

    this.entries.set(id, { descriptor: normalized, loader });
    for (const alias of normalized.aliases || []) {
      const key = alias.trim().toLowerCase();
      if (key) {
        this.aliasIndex.set(key, id);
      }
    }
  }

  /**
   * Reusable registration API for Phase 13-19 frameworks and plugins.
   */
  public registerTemplate(
    descriptor: UnifiedTemplateDescriptor,
    loader: TemplateLoader,
    options: { overwrite?: boolean } = {},
  ): UnifiedTemplateDescriptor {
    this.ensureCustomTemplatesLoaded();
    this.registerInternal(descriptor, loader, options);
    this.notifyListeners();
    return this.entries.get(descriptor.id.trim())!.descriptor;
  }

  public unregisterTemplate(id: string): boolean {
    this.ensureCustomTemplatesLoaded();
    const existing = this.entries.get(id);
    if (!existing) return false;
    for (const alias of existing.descriptor.aliases || []) {
      this.aliasIndex.delete(alias.trim().toLowerCase());
    }
    this.entries.delete(id);
    this.notifyListeners();
    return true;
  }

  public resolveId(idOrAlias: string): string | undefined {
    this.ensureCustomTemplatesLoaded();
    const clean = (idOrAlias || '').trim();
    if (!clean) return undefined;
    if (this.entries.has(clean)) return clean;
    const byAlias = this.aliasIndex.get(clean.toLowerCase());
    if (byAlias && this.entries.has(byAlias)) return byAlias;
    return undefined;
  }

  public getTemplate(idOrAlias: string): UnifiedTemplateDescriptor | undefined {
    const resolved = this.resolveId(idOrAlias);
    return resolved ? this.entries.get(resolved)?.descriptor : undefined;
  }

  public listTemplates(filter?: {
    kind?: TemplateKind;
    category?: UnifiedTemplateCategory;
    websiteCategory?: string;
    framework?: TemplateFramework;
    supportStatus?: TemplateSupportStatus;
    verificationStatus?: TemplateVerificationStatus;
    search?: string;
    includePlanned?: boolean;
    includeLegacy?: boolean;
    includeCustom?: boolean;
  }): UnifiedTemplateDescriptor[] {
    this.ensureCustomTemplatesLoaded();
    let list = Array.from(this.entries.values(), (e) => e.descriptor);

    if (filter?.includePlanned === false) {
      list = list.filter(
        (t) =>
          t.verificationStatus !== 'planned' &&
          t.supportStatus !== 'planned_phase_1e' &&
          t.supportStatus !== 'planned_phase_1f',
      );
    }
    if (filter?.includeLegacy === false) {
      list = list.filter((t) => !t.legacy);
    }
    if (filter?.includeCustom === false) {
      list = list.filter((t) => !t.custom);
    }
    if (filter?.kind) {
      list = list.filter((t) => t.kind === filter.kind);
    }
    if (filter?.category) {
      list = list.filter((t) => t.categories.includes(filter.category!));
    }
    if (filter?.websiteCategory) {
      list = list.filter(
        (t) =>
          t.websiteCategory === filter.websiteCategory ||
          t.category === filter.websiteCategory ||
          t.projectType === filter.websiteCategory ||
          t.legacyProjectType === filter.websiteCategory,
      );
    }
    if (filter?.framework) {
      list = list.filter((t) => t.framework === filter.framework);
    }
    if (filter?.supportStatus) {
      list = list.filter((t) => t.supportStatus === filter.supportStatus);
    }
    if (filter?.verificationStatus) {
      list = list.filter((t) => t.verificationStatus === filter.verificationStatus);
    }
    if (filter?.search?.trim()) {
      const q = filter.search.trim().toLowerCase();
      list = list.filter(
        (t) =>
          t.name.toLowerCase().includes(q) ||
          t.title.toLowerCase().includes(q) ||
          t.description.toLowerCase().includes(q) ||
          t.framework.toLowerCase().includes(q) ||
          t.languageVariant.toLowerCase().includes(q) ||
          t.category.toLowerCase().includes(q) ||
          t.tags.some((tag) => tag.toLowerCase().includes(q)),
      );
    }

    // Deduplicate by stable ID even when entries belong to multiple categories
    const seen = new Set<string>();
    return list.filter((item) => {
      if (seen.has(item.id)) return false;
      seen.add(item.id);
      return true;
    });
  }

  /**
   * Returns only categories that currently contain at least one matching template.
   * Empty categories remain hidden until runtimes are registered.
   */
  public getUnifiedCategoriesWithCounts(filter?: {
    kind?: TemplateKind;
    includePlanned?: boolean;
    includeLegacy?: boolean;
  }): Array<{ category: UnifiedTemplateCategory; count: number }> {
    const active = this.listTemplates({
      kind: filter?.kind,
      includePlanned: filter?.includePlanned ?? false,
      includeLegacy: filter?.includeLegacy ?? true,
    });
    return ALL_UNIFIED_CATEGORIES.map((category) => ({
      category,
      count: active.filter((item) => item.categories.includes(category)).length,
    })).filter((item) => item.count > 0);
  }

  public getWebsiteCategoryCounts(options: { includeLegacy?: boolean } = {}): Array<
    TemplateCategoryInfo & { count: number }
  > {
    const websites = this.listTemplates({
      kind: 'website',
      includePlanned: false,
      includeLegacy: options.includeLegacy ?? true,
    });
    return CORE_WEBSITE_CATEGORIES.map((cat) => ({
      ...cat,
      count: websites.filter((t) => t.category === cat.id || t.websiteCategory === cat.id).length,
    })).filter((cat) => cat.count > 0);
  }

  public async loadPayload(
    idOrAlias: string,
    options?: TemplateLoaderOptions,
  ): Promise<TemplatePayload | null> {
    const resolved = this.resolveId(idOrAlias);
    if (!resolved) {
      return null;
    }
    const entry = this.entries.get(resolved);
    if (!entry) return null;
    const { descriptor, loader } = entry;
    if (
      descriptor.verificationStatus === 'planned' ||
      descriptor.supportStatus === 'planned_phase_1e' ||
      descriptor.supportStatus === 'planned_phase_1f'
    ) {
      throw new Error(
        `Template "${descriptor.id}" is scheduled for ${descriptor.targetMilestone || 'a future milestone'} and cannot be generated yet.`,
      );
    }
    if (descriptor.verificationStatus === 'unsupported') {
      throw new Error(
        `Template "${descriptor.id}" requires an unsupported runtime and cannot run in browser preview.`,
      );
    }
    return await loader(options);
  }

  public async generateProjectFiles(
    idOrAlias: string,
    options?: TemplateLoaderOptions,
  ): Promise<{
    files: ProjectFile[];
    descriptor: UnifiedTemplateDescriptor;
    trustVerified: boolean;
    fromCache?: boolean;
    verifiedSha256?: string;
  }> {
    const resolved = this.resolveId(idOrAlias);
    if (!resolved) {
      throw new Error(`Template not found in registry: "${idOrAlias}"`);
    }
    const entry = this.entries.get(resolved)!;
    const { descriptor } = entry;

    if (descriptor.source === 'remote' && descriptor.remoteMetadata) {
      const { loadRemoteTemplatePayload } = await import('./remoteTemplateLoader');
      const remoteResult = await loadRemoteTemplatePayload(descriptor, options);
      for (const file of remoteResult.files) {
        const check = validateTemplatePath(file.path);
        if (!check.valid) {
          throw new Error(
            `Unsafe template path in remote template "${descriptor.id}": "${file.path}" (${check.reason})`,
          );
        }
      }
      return {
        files: remoteResult.files,
        descriptor,
        trustVerified: isRemoteTemplatePinnedTrusted(descriptor),
        fromCache: remoteResult.fromCache,
        verifiedSha256: remoteResult.verifiedSha256,
      };
    }

    const generated = await this.generateFiles(resolved, options);
    const files: ProjectFile[] = Object.entries(generated).map(([path, content]) => ({
      path,
      content,
      language: languageForPath(path),
    }));
    return {
      files,
      descriptor,
      trustVerified: isRemoteTemplatePinnedTrusted(descriptor),
    };
  }

  public async generateFiles(
    idOrAlias: string,
    options?: TemplateLoaderOptions,
  ): Promise<Record<string, string>> {
    const resolved = this.resolveId(idOrAlias);
    if (!resolved) {
      throw new Error(`Template not found in registry: "${idOrAlias}"`);
    }
    const entry = this.entries.get(resolved)!;
    const payload = await this.loadPayload(resolved, options);
    if (!payload) {
      throw new Error(`Failed to load template payload for: "${resolved}"`);
    }

    const result: Record<string, string> = {};
    if ('files' in payload && Array.isArray(payload.files)) {
      for (const f of payload.files) {
        const cleanPath = (f.path || '').replace(/^\/+/, '');
        const check = validateTemplatePath(cleanPath);
        if (!check.valid) {
          throw new Error(
            `Unsafe template path in template "${entry.descriptor.id}": "${cleanPath}" (${check.reason})`,
          );
        }
        result[cleanPath] = f.content || '';
      }
      if (
        !result['package.json'] &&
        entry.descriptor.startupConfig.requiresInstall &&
        (entry.descriptor.projectType === 'react' || entry.descriptor.projectType === 'vue')
      ) {
        result['package.json'] = JSON.stringify(
          entry.descriptor.projectType === 'vue'
            ? {
                name: entry.descriptor.id,
                private: true,
                version: '0.0.0',
                type: 'module',
                scripts: { dev: 'vite', build: 'vite build', preview: 'vite preview' },
                dependencies: { vue: '^3.5.13' },
                devDependencies: { '@vitejs/plugin-vue': '^5.2.1', vite: '^5.4.11' },
              }
            : {
                name: entry.descriptor.id,
                private: true,
                version: '0.0.0',
                type: 'module',
                scripts: { dev: 'vite', build: 'vite build', preview: 'vite preview' },
                dependencies: { react: '^18.3.1', 'react-dom': '^18.3.1' },
                devDependencies: { '@vitejs/plugin-react': '^4.3.4', vite: '^5.4.11' },
              },
          null,
          2,
        );
      }
      return result;
    }

    if ('html' in payload) {
      result['index.html'] = payload.html || '';
      result['style.css'] = payload.css || '';
      result['script.js'] = payload.javascript || '';
      return result;
    }

    return result;
  }

  public getCompatibility(idOrMeta: string | CodeTemplate | UnifiedTemplateDescriptor): TemplateCompatibilityInfo {
    const descriptor =
      typeof idOrMeta === 'string'
        ? this.getTemplate(idOrMeta)
        : 'startupConfig' in idOrMeta
          ? idOrMeta
          : this.getTemplate(idOrMeta.id);

    if (descriptor) {
      const isTrustedArtifact = isRemoteTemplatePinnedTrusted(descriptor);
      if (
        descriptor.verificationStatus === 'planned' ||
        descriptor.verificationStatus === 'unsupported'
      ) {
        return {
          compatible: false,
          verificationStatus: descriptor.verificationStatus,
          reason: descriptor.runtimeNotes,
          recommendedEditor: 'vscode',
          requiresSandbox: true,
          requiresInstall: false,
          autoInstall: false,
          autoStart: false,
          runtimeNote: descriptor.runtimeNotes,
        };
      }
      if (descriptor.source === 'remote' && !isTrustedArtifact) {
        return {
          compatible: true,
          verificationStatus:
            descriptor.verificationStatus === 'cli-only' ? 'cli-only' : 'experimental',
          recommendedEditor: 'vscode',
          requiresInstall: descriptor.startupConfig.requiresInstall,
          autoInstall: false,
          autoStart: false,
          runtimeNote:
            'Unpinned external catalog template: requires explicit execution consent before install or run.',
        };
      }
      if (descriptor.verificationStatus === 'simulated') {
        return {
          compatible: true,
          verificationStatus: 'simulated',
          recommendedEditor: 'vscode',
          requiresSandbox: true,
          requiresInstall: descriptor.startupConfig.requiresInstall,
          autoInstall: descriptor.startupConfig.autoInstall,
          autoStart: descriptor.startupConfig.autoStart,
          runtimeNote:
            'Client components execute in browser preview. Full-stack server endpoints require server sandbox.',
        };
      }
      if (descriptor.verificationStatus === 'cli-only') {
        return {
          compatible: true,
          verificationStatus: 'cli-only',
          recommendedEditor: 'vscode',
          requiresInstall: descriptor.startupConfig.requiresInstall,
          autoInstall: descriptor.startupConfig.autoInstall,
          autoStart: false,
          runtimeNote: descriptor.runtimeNotes,
        };
      }
      if (descriptor.verificationStatus === 'experimental') {
        return {
          compatible: true,
          verificationStatus: 'experimental',
          recommendedEditor: 'vscode',
          requiresInstall: descriptor.startupConfig.requiresInstall,
          autoInstall: descriptor.startupConfig.autoInstall,
          autoStart: descriptor.startupConfig.autoStart,
          runtimeNote: descriptor.runtimeNotes,
        };
      }
      if (
        descriptor.projectType === 'plain' &&
        !descriptor.startupConfig.requiresInstall &&
        descriptor.recommendedEditor !== 'vscode'
      ) {
        return {
          compatible: true,
          verificationStatus: 'verified',
          recommendedEditor: 'plain',
          requiresInstall: false,
          autoInstall: false,
          autoStart: descriptor.startupConfig.autoStart,
          runtimeNote: 'Runs directly in browser live preview without bundler or install overhead.',
        };
      }
      return {
        compatible: true,
        verificationStatus: descriptor.verificationStatus,
        recommendedEditor: 'vscode',
        requiresInstall: descriptor.startupConfig.requiresInstall,
        autoInstall: descriptor.startupConfig.autoInstall,
        autoStart: descriptor.startupConfig.autoStart,
        runtimeNote: descriptor.runtimeNotes,
      };
    }

    // Fallback for ad-hoc CodeTemplate objects not yet registered
    const meta = idOrMeta as CodeTemplate;
    if (meta.projectType === 'plain') {
      return {
        compatible: true,
        verificationStatus: 'verified',
        recommendedEditor: 'plain',
        requiresInstall: false,
        autoInstall: false,
        autoStart: true,
        runtimeNote: 'Runs directly in browser live preview without bundler overhead.',
      };
    }
    if (
      meta.category === 'nextjs' ||
      meta.projectType === 'nextjs' ||
      meta.tags?.includes('nextjs')
    ) {
      return {
        compatible: true,
        verificationStatus: 'simulated',
        recommendedEditor: 'vscode',
        requiresSandbox: true,
        requiresInstall: true,
        autoInstall: true,
        autoStart: true,
        runtimeNote:
          'Client components execute in browser preview. Full-stack server endpoints require server sandbox.',
      };
    }
    return {
      compatible: true,
      verificationStatus: 'verified',
      recommendedEditor: 'vscode',
      requiresInstall: true,
      autoInstall: true,
      autoStart: true,
      runtimeNote: 'Vite-ready component tree. Runs in browser bundler and Advanced IDE.',
    };
  }

  public toCodeTemplate(d: UnifiedTemplateDescriptor): CodeTemplate {
    return {
      id: d.id,
      name: d.name,
      description: d.description,
      category: (d.websiteCategory || d.category) as TemplateCategory,
      subcategory: d.subcategory,
      tags: d.tags,
      difficulty: d.difficulty,
      features: d.features,
      projectType: d.projectType,
      author: d.author,
    };
  }

  public descriptorFromCodeTemplate(
    meta: CodeTemplate,
    opts: { custom?: boolean } = {},
  ): UnifiedTemplateDescriptor {
    const isNext = meta.projectType === 'nextjs' || meta.category === 'nextjs';
    const isReact = meta.projectType === 'react' && !isNext;
    const isVue = meta.projectType === 'vue';
    const framework: TemplateFramework = isNext
      ? 'nextjs'
      : isReact
        ? 'react-vite'
        : isVue
          ? 'vue-vite'
          : 'vanilla';

    const cats: UnifiedTemplateCategory[] = ['Ready-Made Websites'];
    if (isReact || isVue || isNext) cats.push('Frontend');
    else cats.push('Vanilla');

    return {
      id: meta.id,
      name: meta.name,
      title: meta.name,
      description: meta.description || 'Custom project template',
      kind: 'website',
      framework,
      language: isReact || isVue || isNext ? 'JavaScript' : 'HTML/CSS/JS',
      languageVariant: isReact
        ? 'JavaScript + JSX'
        : isVue
          ? 'JavaScript + SFC'
          : isNext
            ? 'React (App Router Simulated)'
            : 'HTML5, CSS3, ES2022',
      category: meta.category || 'plain',
      categories: cats,
      websiteCategory: (meta.category || 'plain') as TemplateCategory,
      subcategory: meta.subcategory,
      difficulty: meta.difficulty || 'beginner',
      features: meta.features,
      author: meta.author || 'Custom',
      supportStatus: isNext ? 'client_simulated' : 'ready',
      verificationStatus: isNext ? 'simulated' : 'verified',
      runtimeType: isNext ? 'client-simulated' : 'webcontainer',
      projectType: isNext ? 'react' : (meta.projectType as 'plain' | 'react' | 'vue') || 'plain',
      ...(isNext ? { legacyProjectType: 'nextjs' as const } : {}),
      recommendedEditor: isReact || isVue || isNext ? 'vscode' : 'plain',
      packageManager: 'npm',
      entry: isVue ? 'main.js' : isReact || isNext ? 'main.jsx' : 'index.html',
      startupConfig:
        isReact || isVue || isNext
          ? {
              requiresInstall: true,
              requiresBuildStep: true,
              devCommand: 'npm run dev',
              buildCommand: 'npm run build',
              defaultPort: 5173,
              executionKind: 'dev-server',
              autoInstall: true,
              autoStart: true,
            }
          : {
              requiresInstall: false,
              requiresBuildStep: false,
              devCommand: null,
              buildCommand: null,
              defaultPort: 4173,
              executionKind: 'static-preview',
              autoInstall: false,
              autoStart: true,
            },
      icon: isReact ? 'react' : isVue ? 'vue' : isNext ? 'nextjs' : 'globe',
      iconKey: isReact ? 'react' : isVue ? 'vue' : isNext ? 'nextjs' : 'globe',
      tags: meta.tags || [],
      isOfficial: !opts.custom,
      requiresBuildStep: Boolean(isReact || isVue || isNext),
      runtimeNotes: opts.custom
        ? 'Custom template registered locally.'
        : 'Ready-made website template.',
      custom: opts.custom,
    };
  }

  public saveCustomTemplate(template: CodeTemplate, payload: TemplatePayload): void {
    this.ensureCustomTemplatesLoaded();
    const descriptor = this.descriptorFromCodeTemplate(template, { custom: true });
    this.registerInternal(descriptor, () => payload, { overwrite: true });
    try {
      if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
      const stored = localStorage.getItem(CUSTOM_TEMPLATES_STORAGE_KEY) || '[]';
      const customTemplates = JSON.parse(stored) as Array<CodeTemplate & { payload: TemplatePayload }>;
      const existingIdx = customTemplates.findIndex((t) => t.id === template.id);
      const dataToStore = { ...template, payload };
      if (existingIdx >= 0) {
        customTemplates[existingIdx] = dataToStore;
      } else {
        customTemplates.push(dataToStore);
      }
      localStorage.setItem(CUSTOM_TEMPLATES_STORAGE_KEY, JSON.stringify(customTemplates));
    } catch (err) {
      console.error('Failed to save custom template', err);
    }
  }

  public getCustomTemplates(): CodeTemplate[] {
    this.ensureCustomTemplatesLoaded();
    return this.listTemplates({ includePlanned: false })
      .filter((t) => t.custom)
      .map((t) => this.toCodeTemplate(t));
  }

  public deleteCustomTemplate(id: string): void {
    this.unregisterTemplate(id);
    try {
      if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
      const stored = localStorage.getItem(CUSTOM_TEMPLATES_STORAGE_KEY);
      if (stored) {
        const customTemplates = JSON.parse(stored) as Array<CodeTemplate & { payload: TemplatePayload }>;
        const filtered = customTemplates.filter((t) => t.id !== id);
        localStorage.setItem(CUSTOM_TEMPLATES_STORAGE_KEY, JSON.stringify(filtered));
      }
    } catch (err) {
      console.error('Failed to delete custom template', err);
    }
  }

  public getFavorites(): string[] {
    try {
      if (typeof window === 'undefined' || typeof localStorage === 'undefined') return [];
      const stored = localStorage.getItem(FAVORITE_TEMPLATES_STORAGE_KEY);
      return stored ? (JSON.parse(stored) as string[]) : [];
    } catch {
      return [];
    }
  }

  public isFavorite(id: string): boolean {
    return this.getFavorites().includes(id);
  }

  public toggleFavorite(id: string): boolean {
    try {
      if (typeof window === 'undefined' || typeof localStorage === 'undefined') return false;
      const favs = this.getFavorites();
      const idx = favs.indexOf(id);
      let next: string[];
      let isNowFav = false;
      if (idx >= 0) {
        next = favs.filter((item) => item !== id);
      } else {
        next = [id, ...favs];
        isNowFav = true;
      }
      localStorage.setItem(FAVORITE_TEMPLATES_STORAGE_KEY, JSON.stringify(next));
      return isNowFav;
    } catch {
      return false;
    }
  }

  public getRecentTemplateIds(): string[] {
    try {
      if (typeof window === 'undefined' || typeof localStorage === 'undefined') return [];
      const stored = localStorage.getItem(RECENT_TEMPLATES_STORAGE_KEY);
      return stored ? (JSON.parse(stored) as string[]) : [];
    } catch {
      return [];
    }
  }

  public recordRecentTemplate(id: string): void {
    try {
      if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
      const recents = this.getRecentTemplateIds().filter((item) => item !== id);
      const next = [id, ...recents].slice(0, 10);
      localStorage.setItem(RECENT_TEMPLATES_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignored
    }
  }

  public async syncRemoteCatalog(options?: {
    baseUrl?: string;
    catalogData?: unknown;
    signal?: AbortSignal;
    fetchFn?: typeof fetch;
  }): Promise<{ added: number; updated: number; skipped: number }> {
    const loaderMod = await import('./remoteTemplateLoader');
    const descriptors = options?.catalogData
      ? loaderMod.validateAndNormalizeRemoteCatalog(options.catalogData, {
          cdnBaseUrl: options.baseUrl,
        })
      : await loaderMod.fetchRemoteCatalog({
          baseUrl: options?.baseUrl,
          signal: options?.signal,
          fetchFn: options?.fetchFn,
        });

    let added = 0;
    let updated = 0;
    let skipped = 0;

    for (const remoteDesc of descriptors) {
      const existing = this.entries.get(remoteDesc.id);
      if (existing && existing.descriptor.source !== 'remote') {
        skipped += 1;
        continue;
      }
      try {
        this.registerInternal(remoteDesc, createRemoteTemplateLoader(remoteDesc), {
          overwrite: Boolean(existing),
        });
        if (existing) updated += 1;
        else added += 1;
      } catch {
        skipped += 1;
      }
    }

    if (added > 0 || updated > 0) {
      this.notifyListeners();
    }
    return { added, updated, skipped };
  }

  public getStats() {
    const all = this.listTemplates({ includePlanned: true, includeLegacy: true });
    const active = all.filter((t) => t.verificationStatus !== 'planned');
    const starters = active.filter((t) => t.kind === 'starter');
    const bundledStarters = starters.filter((t) => t.source !== 'remote');
    const remoteStarters = starters.filter((t) => t.source === 'remote');
    const websites = active.filter((t) => t.kind === 'website');
    const coreWebsites = websites.filter((t) => !t.legacy && !t.custom);
    const legacyWebsites = websites.filter((t) => t.legacy);
    const planned = all.filter((t) => t.verificationStatus === 'planned');
    return {
      totalAll: all.length,
      totalActive: active.length,
      starters: starters.length,
      bundledStarters: bundledStarters.length,
      remoteStarters: remoteStarters.length,
      websites: websites.length,
      coreWebsites: coreWebsites.length,
      legacyWebsites: legacyWebsites.length,
      planned: planned.length,
      categoriesVisible: this.getUnifiedCategoriesWithCounts().length,
    };
  }
}

export const unifiedTemplateRegistry = new UnifiedTemplateRegistry(BUILTIN_REGISTRY_ENTRIES);

// ─── Backward-Compatible Module-Level Exports ───────────────────────────────

export function getUnifiedTemplate(id: string): UnifiedTemplateDescriptor | undefined {
  return unifiedTemplateRegistry.getTemplate(id);
}

export function resolveTemplateId(idOrAlias: string): string | undefined {
  return unifiedTemplateRegistry.resolveId(idOrAlias);
}

export function listUnifiedTemplates(filter?: {
  kind?: TemplateKind;
  category?: UnifiedTemplateCategory;
  websiteCategory?: string;
  framework?: TemplateFramework;
  supportStatus?: TemplateSupportStatus;
  verificationStatus?: TemplateVerificationStatus;
  search?: string;
  includePlanned?: boolean;
  includeLegacy?: boolean;
}): UnifiedTemplateDescriptor[] {
  return unifiedTemplateRegistry.listTemplates(filter);
}

export function getTemplatesByFramework(framework: TemplateFramework): UnifiedTemplateDescriptor[] {
  return unifiedTemplateRegistry.listTemplates({ framework });
}

export function getUnifiedCategoriesWithCounts(filter?: {
  kind?: TemplateKind;
  includePlanned?: boolean;
  includeLegacy?: boolean;
}): Array<{ category: UnifiedTemplateCategory; count: number }> {
  return unifiedTemplateRegistry.getUnifiedCategoriesWithCounts(filter);
}

export function registerUnifiedTemplate(
  descriptor: UnifiedTemplateDescriptor,
  loader: TemplateLoader,
  options?: { overwrite?: boolean },
): UnifiedTemplateDescriptor {
  return unifiedTemplateRegistry.registerTemplate(descriptor, loader, options);
}

export function unregisterUnifiedTemplate(id: string): boolean {
  return unifiedTemplateRegistry.unregisterTemplate(id);
}

export async function loadUnifiedTemplatePayload(
  idOrAlias: string,
  options?: TemplateLoaderOptions,
): Promise<TemplatePayload | null> {
  return unifiedTemplateRegistry.loadPayload(idOrAlias, options);
}

export async function generateTemplateFiles(
  templateId: string,
  options?: TemplateLoaderOptions,
): Promise<Record<string, string>> {
  return unifiedTemplateRegistry.generateFiles(templateId, options);
}

export async function generateTemplateProjectFiles(
  templateId: string,
  options?: TemplateLoaderOptions,
): Promise<{
  files: ProjectFile[];
  descriptor: UnifiedTemplateDescriptor;
  trustVerified: boolean;
  fromCache?: boolean;
  verifiedSha256?: string;
}> {
  return unifiedTemplateRegistry.generateProjectFiles(templateId, options);
}

export function subscribeUnifiedRegistry(listener: () => void): () => void {
  return unifiedTemplateRegistry.subscribe(listener);
}

export async function syncRemoteTemplateCatalog(options?: {
  baseUrl?: string;
  catalogData?: unknown;
  signal?: AbortSignal;
  fetchFn?: typeof fetch;
}): Promise<{ added: number; updated: number; skipped: number }> {
  return unifiedTemplateRegistry.syncRemoteCatalog(options);
}
