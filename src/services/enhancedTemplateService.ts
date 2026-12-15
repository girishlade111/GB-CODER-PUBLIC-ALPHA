/**
 * Enhanced Code Templates Service (Compatibility Facade over unifiedTemplateRegistry).
 *
 * Delegates all metadata, lazy payload loading, custom template persistence,
 * favorites, recents, and compatibility checks to unifiedTemplateRegistry.ts
 * while preserving the existing public API surface.
 */

import {
  CORE_WEBSITE_CATEGORIES,
  unifiedTemplateRegistry,
  type CodeTemplate,
  type TemplateCategory,
  type TemplateCategoryInfo,
  type TemplatePayload,
} from './templates/unifiedTemplateRegistry';

export type { CodeTemplate, TemplateCategory, TemplateCategoryInfo, TemplatePayload };

export const TEMPLATE_CATEGORIES: TemplateCategoryInfo[] = CORE_WEBSITE_CATEGORIES;

class EnhancedTemplateService {
  private static instance: EnhancedTemplateService;

  public static getInstance(): EnhancedTemplateService {
    if (!EnhancedTemplateService.instance) {
      EnhancedTemplateService.instance = new EnhancedTemplateService();
    }
    return EnhancedTemplateService.instance;
  }

  public saveCustomTemplate(template: CodeTemplate, payload: TemplatePayload): void {
    unifiedTemplateRegistry.saveCustomTemplate(template, payload);
  }

  public getCustomTemplates(): CodeTemplate[] {
    return unifiedTemplateRegistry.getCustomTemplates();
  }

  public deleteCustomTemplate(id: string): void {
    unifiedTemplateRegistry.deleteCustomTemplate(id);
  }

  public registerTemplate(
    meta: CodeTemplate,
    payload: TemplatePayload | (() => Promise<TemplatePayload>),
  ): void {
    const descriptor = unifiedTemplateRegistry.descriptorFromCodeTemplate(meta, { custom: true });
    unifiedTemplateRegistry.registerTemplate(
      descriptor,
      typeof payload === 'function' ? payload : () => payload,
      { overwrite: true },
    );
  }

  /**
   * Returns metadata for the 54 core website templates plus any dynamically registered templates.
   */
  public getAllTemplatesMetadata(): CodeTemplate[] {
    return unifiedTemplateRegistry
      .listTemplates({
        kind: 'website',
        includePlanned: false,
        includeLegacy: false,
      })
      .map((d) => unifiedTemplateRegistry.toCodeTemplate(d));
  }

  public getTemplatesByCategory(category: TemplateCategory): CodeTemplate[] {
    return this.getAllTemplatesMetadata().filter((t) => t.category === category);
  }

  public searchTemplates(query: string): CodeTemplate[] {
    const lowercaseQuery = query.toLowerCase();
    return this.getAllTemplatesMetadata().filter(
      (t) =>
        t.name.toLowerCase().includes(lowercaseQuery) ||
        t.description.toLowerCase().includes(lowercaseQuery) ||
        t.tags.some((tag) => tag.toLowerCase().includes(lowercaseQuery)) ||
        t.category.toLowerCase().includes(lowercaseQuery),
    );
  }

  public async getTemplateById(id: string): Promise<TemplatePayload | null> {
    try {
      return await unifiedTemplateRegistry.loadPayload(id);
    } catch (error) {
      console.error(`Failed to load template ${id}:`, error);
      return null;
    }
  }

  public getCategoriesWithCounts(): Array<TemplateCategoryInfo & { count: number }> {
    const all = this.getAllTemplatesMetadata();
    return TEMPLATE_CATEGORIES.map((cat) => ({
      ...cat,
      count: all.filter((t) => t.category === cat.id).length,
    }));
  }

  public getStats() {
    const all = this.getAllTemplatesMetadata();
    return {
      total: all.length,
      categories: TEMPLATE_CATEGORIES.length,
    };
  }

  public getFavorites(): string[] {
    return unifiedTemplateRegistry.getFavorites();
  }

  public isFavorite(id: string): boolean {
    return unifiedTemplateRegistry.isFavorite(id);
  }

  public toggleFavorite(id: string): boolean {
    return unifiedTemplateRegistry.toggleFavorite(id);
  }

  public getRecentTemplateIds(): string[] {
    return unifiedTemplateRegistry.getRecentTemplateIds();
  }

  public recordRecentTemplate(id: string): void {
    unifiedTemplateRegistry.recordRecentTemplate(id);
  }

  public validateTemplateCompatibility(template: CodeTemplate): {
    compatible: boolean;
    reason?: string;
    recommendedEditor: 'plain' | 'vscode';
    requiresSandbox?: boolean;
    runtimeNote?: string;
  } {
    const compat = unifiedTemplateRegistry.getCompatibility(template);
    return {
      compatible: compat.compatible,
      reason: compat.reason,
      recommendedEditor: compat.recommendedEditor,
      ...(compat.requiresSandbox !== undefined ? { requiresSandbox: compat.requiresSandbox } : {}),
      ...(compat.runtimeNote !== undefined ? { runtimeNote: compat.runtimeNote } : {}),
    };
  }
}

export const enhancedTemplateService = EnhancedTemplateService.getInstance();
