import React, { useEffect, useMemo, useState } from 'react';
import { Eye, Layers, Plus, RotateCcw, Search, Star, X } from 'lucide-react';
import { VscBadge, VscButton, VscCard, VscEmptyState, VscSelect } from '../ui/vscPrimitives';
import type { CodeTemplate, TemplateCategoryInfo } from '../../services/templates/unifiedTemplateRegistry';
import {
  renderProjectTypeIcon,
  renderStarterIcon,
  useStarterCatalog,
  type FrameworkStarterSpec,
  type StarterCategory,
} from './dashboardTemplatesCatalog';

export interface DashboardTemplatesViewProps {
  onSelectStarter: (starter: FrameworkStarterSpec) => void;
  onSelectWebsiteTemplate: (template: CodeTemplate) => void;
  onOpenTemplateGallery: () => void;
}

export const DashboardTemplatesView: React.FC<DashboardTemplatesViewProps> = ({
  onSelectStarter,
  onSelectWebsiteTemplate,
  onOpenTemplateGallery,
}) => {
  const [starterCategory, setStarterCategory] = useState<'All' | StarterCategory>('All');
  const [starterLanguage, setStarterLanguage] = useState<'All' | 'JavaScript' | 'TypeScript'>('All');
  const [searchQuery, setSearchQuery] = useState('');
  const [websiteCategory, setWebsiteCategory] = useState<string>('all');
  const [websiteTemplates, setWebsiteTemplates] = useState<CodeTemplate[]>([]);
  const [websiteCategories, setWebsiteCategories] = useState<
    Array<TemplateCategoryInfo & { count: number }>
  >([]);
  const [favorites, setFavorites] = useState<string[]>([]);
  const [isLoadingTemplates, setIsLoadingTemplates] = useState(true);

  useEffect(() => {
    let cancelled = false;
    void import('../../services/templates/unifiedTemplateRegistry')
      .then(({ unifiedTemplateRegistry }) => {
        if (cancelled) return;
        const websites = unifiedTemplateRegistry
          .listTemplates({
            kind: 'website',
            includePlanned: false,
            includeLegacy: true,
          })
          .map((d) => unifiedTemplateRegistry.toCodeTemplate(d));
        setWebsiteTemplates(websites);
        setWebsiteCategories(unifiedTemplateRegistry.getWebsiteCategoryCounts({ includeLegacy: true }));
        setFavorites(unifiedTemplateRegistry.getFavorites());
      })
      .finally(() => {
        if (!cancelled) setIsLoadingTemplates(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const { starters: frameworkStarters, categories: availableCategories } = useStarterCatalog();

  const filteredStarters = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return frameworkStarters.filter((starter) => {
      if (starterCategory !== 'All' && !starter.categories.includes(starterCategory)) {
        return false;
      }
      if (starterLanguage !== 'All' && !starter.language.toLowerCase().includes(starterLanguage.toLowerCase())) {
        return false;
      }
      if (!q) return true;
      return (
        starter.id.toLowerCase().includes(q) ||
        starter.name.toLowerCase().includes(q) ||
        starter.framework.toLowerCase().includes(q) ||
        starter.languageVariant.toLowerCase().includes(q) ||
        starter.description.toLowerCase().includes(q) ||
        starter.tags.some((tag) => tag.toLowerCase().includes(q))
      );
    });
  }, [frameworkStarters, starterCategory, starterLanguage, searchQuery]);

  const filteredWebsiteTemplates = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return websiteTemplates.filter((tpl) => {
      if (websiteCategory === 'favorites' && !favorites.includes(tpl.id)) {
        return false;
      } else if (
        websiteCategory !== 'all' &&
        websiteCategory !== 'favorites' &&
        tpl.category !== websiteCategory &&
        tpl.projectType !== websiteCategory
      ) {
        return false;
      }
      if (!q) return true;
      return (
        tpl.name.toLowerCase().includes(q) ||
        tpl.description.toLowerCase().includes(q) ||
        tpl.category.toLowerCase().includes(q) ||
        tpl.tags?.some((tag) => tag.toLowerCase().includes(q))
      );
    });
  }, [websiteTemplates, websiteCategory, favorites, searchQuery]);

  const hasFilters = Boolean(
    searchQuery.trim() || starterCategory !== 'All' || starterLanguage !== 'All' || websiteCategory !== 'all',
  );

  return (
    <div className="mx-auto w-full max-w-6xl px-4 py-6 sm:px-6 space-y-6" data-testid="templates-view">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-lg font-semibold text-content-primary">Templates & Starters</h1>
          <p className="mt-0.5 text-xs text-content-secondary">
            Start from a verified framework environment or a ready-made website template. All projects open in VS Code IDE.
          </p>
        </div>
        <VscButton
          variant="secondary"
          size="sm"
          onClick={onOpenTemplateGallery}
          data-testid="templates-open-gallery-btn"
          icon={<Eye className="h-3.5 w-3.5" aria-hidden />}
        >
          Live Preview Gallery
        </VscButton>
      </div>

      {/* Search & Reset */}
      <div className="flex flex-wrap items-center gap-2.5 rounded-[6px] border border-stroke-subtle bg-surface-base p-3">
        <div className="relative min-w-[220px] flex-1">
          <Search className="pointer-events-none absolute left-2.5 top-2.5 h-3.5 w-3.5 text-content-muted" aria-hidden />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search framework starters and website templates..."
            aria-label="Search templates"
            data-testid="templates-search-input"
            className="h-8 w-full rounded-[4px] border border-[var(--vscode-input-border)] bg-[var(--vscode-input-background)] pl-8 pr-7 text-xs text-[var(--vscode-input-foreground)] placeholder:text-[var(--vscode-input-placeholderForeground)] focus:border-accent focus:outline-none"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Clear template search"
              className="absolute right-2 top-2 text-content-muted hover:text-content-primary"
            >
              <X className="h-3.5 w-3.5" aria-hidden />
            </button>
          )}
        </div>
        {hasFilters && (
          <VscButton
            variant="ghost"
            size="sm"
            onClick={() => {
              setSearchQuery('');
              setStarterCategory('All');
              setStarterLanguage('All');
              setWebsiteCategory('all');
            }}
            icon={<RotateCcw className="h-3.5 w-3.5" aria-hidden />}
          >
            Reset
          </VscButton>
        )}
      </div>

      {/* Section 1: Framework Starters */}
      <section aria-labelledby="framework-starters-heading" className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 id="framework-starters-heading" className="text-sm font-semibold text-content-primary">
              Framework Starters
            </h2>
            <p className="text-[11px] text-content-muted">
              Only runtimes currently supported in GB Coder are shown.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-1.5" role="tablist" aria-label="Starter categories">
            <button
              type="button"
              role="tab"
              aria-selected={starterCategory === 'All'}
              onClick={() => setStarterCategory('All')}
              className={`rounded-[4px] border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                starterCategory === 'All'
                  ? 'border-accent bg-accent-subtle text-accent'
                  : 'border-stroke-subtle bg-surface-base text-content-secondary hover:bg-surface-hover'
              }`}
            >
              All ({frameworkStarters.length})
            </button>
            {availableCategories.map((cat) => (
              <button
                key={cat}
                type="button"
                role="tab"
                aria-selected={starterCategory === cat}
                onClick={() => setStarterCategory(cat)}
                className={`rounded-[4px] border px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  starterCategory === cat
                    ? 'border-accent bg-accent-subtle text-accent'
                    : 'border-stroke-subtle bg-surface-base text-content-secondary hover:bg-surface-hover'
                }`}
              >
                {cat}
              </button>
            ))}
            <span className="mx-1 h-4 w-px bg-stroke-subtle" aria-hidden />
            {(['All', 'JavaScript', 'TypeScript'] as const).map((lang) => (
              <button
                key={lang}
                type="button"
                onClick={() => setStarterLanguage(lang)}
                className={`rounded-[4px] border px-2 py-1 text-[11px] font-medium transition-colors ${
                  starterLanguage === lang
                    ? 'border-accent bg-accent-subtle text-accent'
                    : 'border-stroke-subtle bg-surface-base text-content-secondary hover:bg-surface-hover'
                }`}
              >
                {lang === 'All' ? 'All Languages' : lang}
              </button>
            ))}
          </div>
        </div>

        {filteredStarters.length === 0 ? (
          <VscEmptyState
            icon={<Layers className="h-5 w-5" aria-hidden />}
            title="No matching framework starters"
            description="Try a different search query or switch starter category."
          />
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {filteredStarters.map((starter) => (
              <VscCard
                key={starter.id}
                interactive
                onClick={() => onSelectStarter(starter)}
                data-testid={`starter-card-${starter.id}`}
                className="flex flex-col justify-between p-3.5 bg-surface-base"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[4px] bg-accent-subtle text-accent">
                        {renderStarterIcon(starter.iconKey, 'h-4 w-4')}
                      </span>
                      <div className="min-w-0">
                        <h3 className="truncate text-xs font-semibold text-content-primary">
                          {starter.name}
                        </h3>
                        <p className="truncate text-[11px] text-content-muted">
                          {starter.languageVariant}
                        </p>
                      </div>
                    </div>
                    <VscBadge
                      tone={
                        starter.verificationStatus === 'verified'
                          ? 'success'
                          : starter.verificationStatus === 'cli-only'
                            ? 'accent'
                            : starter.verificationStatus === 'unsupported'
                              ? 'neutral'
                              : 'warning'
                      }
                    >
                      {starter.verificationStatus === 'verified'
                        ? starter.runtimeType === 'wasm-sandbox'
                          ? 'WASM Sandbox'
                          : starter.executionKind === 'web-server'
                            ? 'Web Server'
                            : 'Verified'
                        : starter.verificationStatus === 'cli-only'
                          ? starter.executionKind === 'test-runner'
                            ? 'Test Runner'
                            : 'CLI Only'
                          : starter.verificationStatus === 'unsupported'
                            ? 'Edit Only'
                            : 'Experimental'}
                    </VscBadge>
                  </div>
                  <p className="mt-2.5 text-xs leading-relaxed text-content-secondary">
                    {starter.description}
                  </p>
                </div>

                <div className="mt-3 flex items-center justify-between border-t border-stroke-subtle pt-2.5 text-[11px] text-content-muted">
                  <span className="truncate">{starter.compatibilityLabel}</span>
                  <span className="inline-flex items-center gap-1 font-medium text-accent shrink-0">
                    <Plus className="h-3 w-3" aria-hidden />
                    Use
                  </span>
                </div>
              </VscCard>
            ))}
          </div>
        )}
      </section>

      {/* Section 2: Ready-Made Website Templates */}
      <section aria-labelledby="website-templates-heading" className="space-y-3 border-t border-stroke-subtle pt-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 id="website-templates-heading" className="text-sm font-semibold text-content-primary">
              Ready-Made Website Templates
            </h2>
            <p className="text-[11px] text-content-muted">
              Complete multi-section website scaffolds across SaaS, AI, e-commerce, and portfolios.
            </p>
          </div>
          <div className="w-48">
            <VscSelect
              value={websiteCategory}
              onChange={setWebsiteCategory}
              ariaLabel="Filter ready-made website templates by category"
              options={[
                { value: 'all', label: `All Categories (${websiteTemplates.length})` },
                ...(favorites.length > 0
                  ? [{ value: 'favorites', label: `Favorites (${favorites.length})` }]
                  : []),
                ...websiteCategories
                  .filter((cat) => cat.count > 0)
                  .map((cat) => ({ value: cat.id, label: `${cat.name} (${cat.count})` })),
              ]}
            />
          </div>
        </div>

        {isLoadingTemplates ? (
          <div className="rounded-[6px] border border-stroke-subtle bg-surface-base py-10 text-center text-xs text-content-muted">
            Loading ready-made templates...
          </div>
        ) : filteredWebsiteTemplates.length === 0 ? (
          <VscEmptyState
            icon={<Search className="h-5 w-5" aria-hidden />}
            title="No matching website templates"
            description="Adjust your search or category filter to see available website templates."
          />
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {filteredWebsiteTemplates.map((tpl) => {
              const isFav = favorites.includes(tpl.id);
              return (
                <VscCard
                  key={tpl.id}
                  interactive
                  onClick={() => onSelectWebsiteTemplate(tpl)}
                  data-testid={`website-template-card-${tpl.id}`}
                  className="flex flex-col justify-between p-3.5 bg-surface-base"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-2.5 min-w-0">
                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[4px] bg-surface-overlay text-content-secondary">
                          {renderProjectTypeIcon(tpl.projectType, 'h-4 w-4')}
                        </span>
                        <div className="min-w-0">
                          <h3 className="truncate text-xs font-semibold text-content-primary">
                            {tpl.name}
                          </h3>
                          <p className="truncate text-[11px] text-content-muted capitalize">
                            {tpl.category} · {tpl.difficulty}
                          </p>
                        </div>
                      </div>
                      {isFav && (
                        <Star className="h-3.5 w-3.5 shrink-0 fill-current text-warning" aria-label="Favorite" />
                      )}
                    </div>
                    <p className="mt-2.5 line-clamp-2 text-xs leading-relaxed text-content-secondary">
                      {tpl.description}
                    </p>
                  </div>

                  <div className="mt-3 flex items-center justify-between border-t border-stroke-subtle pt-2.5 text-[11px]">
                    <VscBadge tone="neutral">{tpl.projectType.toUpperCase()}</VscBadge>
                    <span className="font-medium text-accent">Create Project</span>
                  </div>
                </VscCard>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
};

export default DashboardTemplatesView;
