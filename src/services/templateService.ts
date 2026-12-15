/**
 * Legacy Template Service Shim (Phase 12).
 *
 * All 10 unique static templates from this legacy file have been preserved
 * under src/services/templates/legacy/legacyStaticTemplates.ts and registered
 * lazily in unifiedTemplateRegistry.ts. Use unifiedTemplateRegistry directly
 * for all new code.
 */

import {
  unifiedTemplateRegistry,
  type UnifiedTemplateDescriptor,
} from './templates/unifiedTemplateRegistry';

export interface ProjectTemplate {
  id: string;
  name: string;
  description: string;
  category: 'basic' | 'ui' | 'interactive' | 'fullstack' | 'framework';
  icon: string;
  html: string;
  css: string;
  javascript: string;
  tags: string[];
}

function toLegacySummary(d: UnifiedTemplateDescriptor): ProjectTemplate {
  return {
    id: d.id,
    name: d.name,
    description: d.description,
    category: d.category === 'basic' ? 'basic' : 'ui',
    icon: d.icon,
    html: '',
    css: '',
    javascript: '',
    tags: d.tags,
  };
}

class TemplateService {
  getAllTemplates(): ProjectTemplate[] {
    return unifiedTemplateRegistry
      .listTemplates({ includePlanned: false })
      .filter((t) => t.legacy || t.id === 'blank' || t.id === 'hello-world')
      .map(toLegacySummary);
  }

  getTemplateById(id: string): ProjectTemplate | undefined {
    const d = unifiedTemplateRegistry.getTemplate(id);
    return d ? toLegacySummary(d) : undefined;
  }

  getTemplatesByCategory(category: string): ProjectTemplate[] {
    return this.getAllTemplates().filter((t) => t.category === category);
  }

  async loadTemplateContent(id: string): Promise<ProjectTemplate | undefined> {
    const d = unifiedTemplateRegistry.getTemplate(id);
    if (!d) return undefined;
    const payload = await unifiedTemplateRegistry.loadPayload(d.id);
    if (!payload || !('html' in payload)) return undefined;
    return {
      ...toLegacySummary(d),
      html: payload.html,
      css: payload.css,
      javascript: payload.javascript,
    };
  }
}

export const templateService = new TemplateService();
