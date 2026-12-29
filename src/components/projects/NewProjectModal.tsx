import React, { Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { lazyWithRecovery } from '../../utils/loadChunk';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  FileArchive,
  FilePlus2,
  FolderGit2,
  FolderOpen,
  Github,
  Layers,
  Loader2,
  Search,
  Sparkles,
  Upload,
  X,
} from 'lucide-react';
import {
  EditorStyle,
  ProjectRecord,
  validateProjectName,
} from '../../services/projects/projectDatabase';
import type {
  CodeTemplate,
  RemoteLoadProgress,
  TemplatePayload,
} from '../../services/templates/unifiedTemplateRegistry';
import {
  VscBadge,
  VscButton,
  VscCard,
  VscDialog,
  VscEmptyState,
  VscInput,
} from '../ui/vscPrimitives';
import {
  FEATURED_WEBSITE_TEMPLATES,
  getStarterStatusBadge,
  renderProjectTypeIcon,
  renderStarterIcon,
  useStarterCatalog,
  type FrameworkStarterSpec,
  type StarterCategory,
} from './dashboardTemplatesCatalog';
const GitHubRepoBrowserModal = lazyWithRecovery(
  () => import('../github/GitHubRepoBrowserModal'),
  'GitHub repository browser',
);
import PublicGitHubImportSection from '../github/PublicGitHubImportSection';

export type NewProjectTemplate =
  | 'starter'
  | 'blank'
  | 'empty'
  | 'react'
  | 'vue'
  | 'template'
  | 'unified';

export interface NewProjectSubmitPayload {
  name: string;
  editorStyle: EditorStyle;
  template: NewProjectTemplate;
  unifiedTemplateId?: string;
  selectedTemplate?: {
    meta: CodeTemplate;
    payload?: TemplatePayload;
  };
}

export type NewProjectCreationTab = 'templates' | 'empty' | 'github' | 'upload';
type CreationTab = NewProjectCreationTab;

interface NewProjectModalProps {
  /** Pre-filled default, e.g. `Untitled Project 2`. */
  suggestedName: string;
  existingProjects?: ProjectRecord[];
  /** Optional starting tab (e.g. `'github'` from Dashboard quick action). */
  initialTab?: CreationTab;
  onCancel: () => void;
  onCreate: (
    input: NewProjectSubmitPayload,
    options?: { signal?: AbortSignal; onProgress?: (progress: RemoteLoadProgress) => void },
  ) => Promise<boolean | void> | boolean | void;
  /** Opens the full Template Gallery modal */
  onOpenTemplates?: () => void;
  /** Optional pre-selected template from the gallery */
  initialTemplate?: {
    meta: CodeTemplate;
    payload?: TemplatePayload;
  } | null;
  /** Optional pre-selected starter from Dashboard Home / Templates view */
  initialStarter?: FrameworkStarterSpec | null;
  /** Optional website template ID shortcut */
  initialWebsiteTemplateId?: string | null;
  /** Shared folder/ZIP import pipeline (`useImportDrop().importFiles`) */
  onImportFiles?: (files: File[]) => Promise<void>;
  /** Fallback trigger to open ImportModal */
  onOpenImportModal?: () => void;
  /** Notifies parent when GitHub import created a project */
  onGitHubImportSuccess?: (projectId: string, editorStyle: EditorStyle) => void;
}

const NewProjectModal: React.FC<NewProjectModalProps> = ({
  suggestedName,
  existingProjects = [],
  initialTab = 'templates',
  onCancel,
  onCreate,
  onOpenTemplates,
  initialTemplate = null,
  initialStarter = null,
  initialWebsiteTemplateId = null,
  onImportFiles,
  onOpenImportModal,
  onGitHubImportSuccess,
}) => {
  const [activeTab, setActiveTab] = useState<CreationTab>(initialTab);
  const [isPublicGitHubBusy, setIsPublicGitHubBusy] = useState(false);
  const [name, setName] = useState(suggestedName);
  const [nameTouched, setNameTouched] = useState(false);

  const initialStarterMode: NewProjectTemplate =
    initialTab === 'empty'
      ? 'empty'
      : initialTemplate
        ? 'template'
        : initialStarter?.unifiedTemplateId
          ? 'unified'
          : initialStarter?.builtinTemplate ?? 'starter';

  const [template, setTemplate] = useState<NewProjectTemplate>(initialStarterMode);
  const [selectedUnifiedId, setSelectedUnifiedId] = useState<string | undefined>(
    initialStarter?.unifiedTemplateId,
  );
  const [selectedGalleryTemplate, setSelectedGalleryTemplate] = useState<{
    meta: CodeTemplate;
    payload?: TemplatePayload;
  } | null>(initialTemplate);
  const [isLoadingShortcut, setIsLoadingShortcut] = useState(false);

  // Search & category filter for framework starters
  const [starterSearch, setStarterSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<'All' | StarterCategory>('All');
  const [selectedLanguage, setSelectedLanguage] = useState<'All' | 'JavaScript' | 'TypeScript'>('All');
  const { starters: frameworkStarters, categories: availableCategories } = useStarterCatalog();

  // Import & GitHub workflow states
  const [showGitHubBrowser, setShowGitHubBrowser] = useState(false);
  const [isUploadingFiles, setIsUploadingFiles] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [loadProgress, setLoadProgress] = useState<RemoteLoadProgress | null>(null);
  const abortControllerRef = useRef<AbortController | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const nameValidation = useMemo(
    () => validateProjectName(name, existingProjects),
    [name, existingProjects],
  );

  // Load website template shortcut if requested
  useEffect(() => {
    if (!initialWebsiteTemplateId) return;
    let cancelled = false;
    setIsLoadingShortcut(true);
    void import('../../services/templates/unifiedTemplateRegistry')
      .then(async ({ unifiedTemplateRegistry }) => {
        const descriptor = unifiedTemplateRegistry.getTemplate(initialWebsiteTemplateId);
        const payload = await unifiedTemplateRegistry.loadPayload(initialWebsiteTemplateId);
        if (!cancelled && descriptor && payload) {
          setSelectedGalleryTemplate({
            meta: unifiedTemplateRegistry.toCodeTemplate(descriptor),
            payload,
          });
          setTemplate('template');
          setSelectedUnifiedId(undefined);
        }
      })
      .finally(() => {
        if (!cancelled) setIsLoadingShortcut(false);
      });
    return () => {
      cancelled = true;
    };
  }, [initialWebsiteTemplateId]);

  useEffect(() => {
    if (activeTab === 'templates' || activeTab === 'empty') {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [activeTab]);

  const filteredStarters = useMemo(() => {
    const q = starterSearch.trim().toLowerCase();
    return frameworkStarters.filter((item) => {
      if (selectedCategory !== 'All' && !item.categories.includes(selectedCategory)) {
        return false;
      }
      if (selectedLanguage !== 'All' && !item.language.toLowerCase().includes(selectedLanguage.toLowerCase())) {
        return false;
      }
      if (!q) return true;
      return (
        item.id.toLowerCase().includes(q) ||
        item.name.toLowerCase().includes(q) ||
        item.framework.toLowerCase().includes(q) ||
        item.languageVariant.toLowerCase().includes(q) ||
        item.description.toLowerCase().includes(q) ||
        item.tags.some((tag) => tag.toLowerCase().includes(q))
      );
    });
  }, [frameworkStarters, starterSearch, selectedCategory, selectedLanguage]);

  const handleSelectStarter = (starter: FrameworkStarterSpec) => {
    setSelectedGalleryTemplate(null);
    setSubmitError(null);
    if (starter.unifiedTemplateId) {
      setTemplate('unified');
      setSelectedUnifiedId(starter.unifiedTemplateId);
    } else if (starter.builtinTemplate) {
      setTemplate(starter.builtinTemplate);
      setSelectedUnifiedId(undefined);
    }
  };

  const handleSelectWebsiteShortcut = async (templateId: string) => {
    setIsLoadingShortcut(true);
    setSubmitError(null);
    try {
      const { unifiedTemplateRegistry } = await import('../../services/templates/unifiedTemplateRegistry');
      const descriptor = unifiedTemplateRegistry.getTemplate(templateId);
      const payload = await unifiedTemplateRegistry.loadPayload(templateId);
      if (descriptor && payload) {
        setSelectedGalleryTemplate({
          meta: unifiedTemplateRegistry.toCodeTemplate(descriptor),
          payload,
        });
        setTemplate('template');
        setSelectedUnifiedId(undefined);
      } else {
        setSubmitError('Could not load the selected website template.');
      }
    } catch {
      setSubmitError('Failed to load website template.');
    } finally {
      setIsLoadingShortcut(false);
    }
  };

  const handleSubmit = async (event?: React.FormEvent) => {
    if (event) event.preventDefault();
    if (isSubmitting) return;

    setNameTouched(true);
    if (!nameValidation.valid) return;

    const trimmed = name.trim();
    const finalName = trimmed.length > 0 ? trimmed : suggestedName;

    setIsSubmitting(true);
    setSubmitError(null);
    setLoadProgress(null);

    const controller = new AbortController();
    abortControllerRef.current = controller;

    try {
      const result = await onCreate(
        {
          name: finalName,
          editorStyle: 'vscode',
          template,
          unifiedTemplateId: template === 'unified' ? selectedUnifiedId : undefined,
          selectedTemplate:
            template === 'template' && selectedGalleryTemplate ? selectedGalleryTemplate : undefined,
        },
        {
          signal: controller.signal,
          onProgress: (progress) => setLoadProgress(progress),
        },
      );

      if (result === false) {
        setSubmitError(
          'Could not create project from template. Please verify network connection or try again.',
        );
        setIsSubmitting(false);
        setLoadProgress(null);
      }
    } catch (err) {
      const msg = (err as Error).message || 'Failed to create project in local storage.';
      setSubmitError(msg);
      setIsSubmitting(false);
      setLoadProgress(null);
    } finally {
      abortControllerRef.current = null;
    }
  };

  const handleLocalUpload = async (fileList: FileList | null) => {
    if (!fileList || fileList.length === 0) return;
    if (!onImportFiles) {
      onCancel();
      onOpenImportModal?.();
      return;
    }
    setIsUploadingFiles(true);
    setUploadError(null);
    try {
      const files = Array.from(fileList);
      await onImportFiles(files);
      onCancel();
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : 'Failed to read selected files.');
      setIsUploadingFiles(false);
    }
  };

  const isStarterSelected = (starter: FrameworkStarterSpec): boolean => {
    if (template === 'template') return false;
    if (template === 'unified') {
      return selectedUnifiedId === starter.unifiedTemplateId;
    }
    return Boolean(starter.builtinTemplate && template === starter.builtinTemplate);
  };

  return (
    <>
      <VscDialog
        isOpen
        onClose={() => {
          if (!isSubmitting && !isPublicGitHubBusy) onCancel();
        }}
        title="New Project"
        subtitle="Start from a framework starter, website template, GitHub repo, or local files"
        icon={<Sparkles className="h-4 w-4" aria-hidden />}
        testId="new-project-modal"
        maxWidthClass="max-w-3xl"
        footer={
          activeTab === 'templates' || activeTab === 'empty' ? (
            <div className="flex w-full flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-content-muted">
                All projects open in the VS Code IDE and save locally.
              </span>
              <div className="flex items-center gap-2">
                <VscButton
                  variant="secondary"
                  size="sm"
                  onClick={() => {
                    if (isSubmitting) {
                      abortControllerRef.current?.abort();
                      return;
                    }
                    onCancel();
                  }}
                  data-testid="new-project-cancel"
                >
                  {isSubmitting ? 'Cancel Download' : 'Cancel'}
                </VscButton>
                <VscButton
                  variant="primary"
                  size="sm"
                  loading={isSubmitting}
                  disabled={isSubmitting || isLoadingShortcut || !nameValidation.valid}
                  onClick={() => void handleSubmit()}
                  data-testid="new-project-create"
                >
                  {isSubmitting ? loadProgress?.message || 'Preparing...' : 'Create Project'}
                </VscButton>
              </div>
            </div>
          ) : (
            <VscButton
              variant="secondary"
              size="sm"
              onClick={onCancel}
              data-testid="new-project-cancel"
            >
              Close
            </VscButton>
          )
        }
      >
        <div className="space-y-4">
          {/* Top-level StackBlitz-style Creation Mode Tabs */}
          <div
            role="tablist"
            aria-label="Project creation method"
            className="flex flex-wrap items-center gap-1.5 border-b border-stroke-subtle pb-3"
          >
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'templates'}
              onClick={() => {
                setActiveTab('templates');
                if (template === 'empty') setTemplate('starter');
                setSubmitError(null);
              }}
              data-testid="new-project-tab-templates"
              className={`inline-flex items-center gap-1.5 rounded-[4px] border px-3 py-1.5 text-xs font-medium transition-colors ${
                activeTab === 'templates'
                  ? 'border-accent bg-accent-subtle text-accent'
                  : 'border-stroke-subtle bg-surface-base text-content-secondary hover:bg-surface-hover hover:text-content-primary'
              }`}
            >
              <Layers className="h-3.5 w-3.5" aria-hidden />
              <span>Templates</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'empty'}
              onClick={() => {
                setActiveTab('empty');
                setTemplate('empty');
                setSelectedGalleryTemplate(null);
                setSelectedUnifiedId(undefined);
                setSubmitError(null);
              }}
              data-testid="new-project-tab-empty"
              className={`inline-flex items-center gap-1.5 rounded-[4px] border px-3 py-1.5 text-xs font-medium transition-colors ${
                activeTab === 'empty'
                  ? 'border-accent bg-accent-subtle text-accent'
                  : 'border-stroke-subtle bg-surface-base text-content-secondary hover:bg-surface-hover hover:text-content-primary'
              }`}
            >
              <FilePlus2 className="h-3.5 w-3.5" aria-hidden />
              <span>Empty Project</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'github'}
              onClick={() => setActiveTab('github')}
              data-testid="new-project-tab-github"
              className={`inline-flex items-center gap-1.5 rounded-[4px] border px-3 py-1.5 text-xs font-medium transition-colors ${
                activeTab === 'github'
                  ? 'border-accent bg-accent-subtle text-accent'
                  : 'border-stroke-subtle bg-surface-base text-content-secondary hover:bg-surface-hover hover:text-content-primary'
              }`}
            >
              <Github className="h-3.5 w-3.5" aria-hidden />
              <span>GitHub Import</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'upload'}
              onClick={() => setActiveTab('upload')}
              data-testid="new-project-tab-upload"
              className={`inline-flex items-center gap-1.5 rounded-[4px] border px-3 py-1.5 text-xs font-medium transition-colors ${
                activeTab === 'upload'
                  ? 'border-accent bg-accent-subtle text-accent'
                  : 'border-stroke-subtle bg-surface-base text-content-secondary hover:bg-surface-hover hover:text-content-primary'
              }`}
            >
              <Upload className="h-3.5 w-3.5" aria-hidden />
              <span>Upload</span>
            </button>
          </div>

          {/* TAB 1: TEMPLATES */}
          {activeTab === 'templates' && (
            <form className="space-y-5" onSubmit={handleSubmit}>
              {submitError && (
                <div
                  className="flex items-start gap-2 rounded-[4px] border border-danger/30 bg-danger-subtle p-3 text-xs text-danger"
                  data-testid="new-project-error"
                  role="alert"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                  <span>{submitError}</span>
                </div>
              )}

              {/* Project Name Input */}
              <div>
                <VscInput
                  ref={inputRef}
                  id="new-project-name"
                  label="Project name"
                  value={name}
                  disabled={isSubmitting}
                  onChange={(event) => {
                    setName(event.target.value);
                    setNameTouched(true);
                    setSubmitError(null);
                  }}
                  data-testid="new-project-name"
                  autoComplete="off"
                  placeholder="e.g. my-vite-app"
                  error={nameTouched && !nameValidation.valid ? nameValidation.error : undefined}
                  hint={
                    nameTouched && nameValidation.isDuplicate && nameValidation.valid
                      ? 'A project with this name already exists.'
                      : undefined
                  }
                />
              </div>

              {/* Selected Website Template Summary (when selected from gallery/shortcuts) */}
              {selectedGalleryTemplate && template === 'template' ? (
                <div className="rounded-[6px] border border-accent bg-accent-subtle p-3.5">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-start gap-2.5 min-w-0">
                      <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-[4px] border border-stroke-subtle bg-surface-base text-accent">
                        {renderProjectTypeIcon(selectedGalleryTemplate.meta.projectType, 'h-4 w-4')}
                      </span>
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <VscBadge tone="accent">Website Template</VscBadge>
                          <VscBadge tone="neutral">
                            {selectedGalleryTemplate.meta.projectType.toUpperCase()}
                          </VscBadge>
                        </div>
                        <h3 className="mt-1 text-xs font-semibold text-content-primary">
                          {selectedGalleryTemplate.meta.name}
                        </h3>
                        <p className="mt-0.5 text-[11px] text-content-secondary line-clamp-2">
                          {selectedGalleryTemplate.meta.description}
                        </p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedGalleryTemplate(null);
                        setTemplate('starter');
                      }}
                      aria-label="Clear selected website template"
                      className="rounded-[4px] p-1 text-content-muted hover:bg-surface-hover hover:text-content-primary"
                    >
                      <X className="h-3.5 w-3.5" aria-hidden />
                    </button>
                  </div>

                  {selectedGalleryTemplate.meta.projectType === 'nextjs' && (
                    <div className="mt-2.5 flex items-start gap-1.5 border-t border-accent/20 pt-2 text-[11px] text-warning">
                      <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
                      <span>
                        Next.js simulation: client components preview in browser; server routes
                        require runtime support.
                      </span>
                    </div>
                  )}
                </div>
              ) : (
                <>
                  {/* Searchable Framework Starters */}
                  <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <p className="text-xs font-semibold text-content-primary">
                        Framework Starters
                      </p>
                      <div className="relative w-full sm:w-56">
                        <Search
                          className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-content-muted"
                          aria-hidden
                        />
                        <input
                          type="text"
                          value={starterSearch}
                          onChange={(e) => setStarterSearch(e.target.value)}
                          placeholder="Filter starters..."
                          aria-label="Search framework starters"
                          data-testid="new-project-starter-search"
                          className="h-7 w-full rounded-[4px] border border-[var(--vscode-input-border)] bg-[var(--vscode-input-background)] pl-8 pr-6 text-xs text-[var(--vscode-input-foreground)] placeholder:text-[var(--vscode-input-placeholderForeground)] focus:border-accent focus:outline-none"
                        />
                        {starterSearch && (
                          <button
                            type="button"
                            onClick={() => setStarterSearch('')}
                            aria-label="Clear starter filter"
                            className="absolute right-1.5 top-1.5 text-content-muted hover:text-content-primary"
                          >
                            <X className="h-3.5 w-3.5" aria-hidden />
                          </button>
                        )}
                      </div>
                    </div>

                    {/* Category Tabs (empty categories hidden automatically) */}
                    <div
                      className="flex flex-wrap items-center gap-1.5"
                      role="tablist"
                      aria-label="Framework starter categories"
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={selectedCategory === 'All'}
                        onClick={() => setSelectedCategory('All')}
                        data-testid="starter-category-All"
                        className={`rounded-[4px] border px-2 py-1 text-[11px] font-medium transition-colors ${
                          selectedCategory === 'All'
                            ? 'border-accent bg-accent-subtle text-accent'
                            : 'border-stroke-subtle bg-surface-base text-content-secondary hover:bg-surface-hover'
                        }`}
                      >
                        All
                      </button>
                      {availableCategories.map((category) => (
                        <button
                          key={category}
                          type="button"
                          role="tab"
                          aria-selected={selectedCategory === category}
                          onClick={() => setSelectedCategory(category)}
                          data-testid={`starter-category-${category}`}
                          className={`rounded-[4px] border px-2 py-1 text-[11px] font-medium transition-colors ${
                            selectedCategory === category
                              ? 'border-accent bg-accent-subtle text-accent'
                              : 'border-stroke-subtle bg-surface-base text-content-secondary hover:bg-surface-hover'
                          }`}
                        >
                          {category}
                        </button>
                      ))}
                      <span className="mx-0.5 h-3.5 w-px bg-stroke-subtle" aria-hidden />
                      {(['All', 'JavaScript', 'TypeScript'] as const).map((lang) => (
                        <button
                          key={lang}
                          type="button"
                          onClick={() => setSelectedLanguage(lang)}
                          data-testid={`starter-language-${lang}`}
                          className={`rounded-[4px] border px-2 py-1 text-[11px] font-medium transition-colors ${
                            selectedLanguage === lang
                              ? 'border-accent bg-accent-subtle text-accent'
                              : 'border-stroke-subtle bg-surface-base text-content-secondary hover:bg-surface-hover'
                          }`}
                        >
                          {lang === 'All' ? 'JS & TS' : lang}
                        </button>
                      ))}
                    </div>

                    {/* Starter Cards Grid */}
                    {filteredStarters.length === 0 ? (
                      <VscEmptyState
                        icon={<Search className="h-4 w-4" aria-hidden />}
                        title="No matching starters"
                        description="Try another keyword or reset the category filter."
                      />
                    ) : (
                      <div
                        className="grid grid-cols-1 gap-2 sm:grid-cols-2"
                        role="radiogroup"
                        aria-label="Framework starters"
                      >
                        {filteredStarters.map((starter) => {
                          const selected = isStarterSelected(starter);
                          const testIdSuffix = starter.builtinTemplate ?? starter.id;
                          return (
                            <button
                              key={starter.id}
                              type="button"
                              role="radio"
                              aria-checked={selected}
                              disabled={isSubmitting}
                              onClick={() => handleSelectStarter(starter)}
                              data-testid={`new-project-template-${testIdSuffix}`}
                              className={`flex items-start justify-between gap-2.5 rounded-[6px] border p-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
                                selected
                                  ? 'border-accent bg-accent-subtle ring-1 ring-accent'
                                  : 'border-stroke-subtle bg-surface-base hover:border-stroke-strong hover:bg-surface-hover'
                              }`}
                            >
                              <div className="flex min-w-0 items-start gap-2.5">
                                <span
                                  className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-[4px] ${
                                    selected
                                      ? 'bg-accent text-accent-fg'
                                      : 'bg-surface-overlay text-content-secondary'
                                  }`}
                                  aria-hidden
                                >
                                  {renderStarterIcon(starter.iconKey, 'h-4 w-4')}
                                </span>
                                <div className="min-w-0">
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="text-xs font-semibold text-content-primary">
                                      {starter.name}
                                    </span>
                                    {(() => {
                                      const statusBadge = getStarterStatusBadge(starter);
                                      return <VscBadge tone={statusBadge.tone}>{statusBadge.label}</VscBadge>;
                                    })()}
                                  </div>
                                  <p className="mt-0.5 text-[10.5px] font-medium text-content-muted">
                                    {starter.languageVariant} · {starter.compatibilityLabel}
                                  </p>
                                  <p className="mt-1 line-clamp-1 text-[11px] text-content-secondary">
                                    {starter.description}
                                  </p>
                                </div>
                              </div>
                              {selected && (
                                <Check className="mt-0.5 h-4 w-4 shrink-0 text-accent" aria-hidden />
                              )}
                            </button>
                          );
                        })}
                      </div>
                    )}
                    {(() => {
                      const activeStarter = frameworkStarters.find((item) => isStarterSelected(item));
                      if (
                        activeStarter &&
                        (activeStarter.verificationStatus === 'unsupported' ||
                          activeStarter.runtimeType === 'wasm-sandbox' ||
                          activeStarter.framework === 'webcontainer-api')
                      ) {
                        return (
                          <div
                            className="flex items-start gap-2 rounded-[4px] border border-warning/30 bg-warning-subtle/40 p-2.5 text-[11px] text-content-secondary"
                            data-testid="new-project-starter-runtime-notice"
                          >
                            <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-warning" aria-hidden />
                            <span>{activeStarter.runtimeNotes}</span>
                          </div>
                        );
                      }
                      return null;
                    })()}
                  </div>

                  {/* Distinct Ready-Made Website Templates Section */}
                  <div className="space-y-2.5 border-t border-stroke-subtle pt-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-xs font-semibold text-content-primary">
                          Ready-Made Website Templates
                        </p>
                        <p className="text-[11px] text-content-muted">
                          Pre-designed multi-section layouts for SaaS, AI, and landing pages.
                        </p>
                      </div>
                      {onOpenTemplates && (
                        <button
                          type="button"
                          onClick={onOpenTemplates}
                          disabled={isSubmitting}
                          data-testid="new-project-browse-templates"
                          className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"
                        >
                          <Layers className="h-3.5 w-3.5" aria-hidden />
                          <span>Browse Template Gallery</span>
                        </button>
                      )}
                    </div>

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                      {FEATURED_WEBSITE_TEMPLATES.slice(0, 3).map((tpl) => (
                        <button
                          key={tpl.id}
                          type="button"
                          disabled={isSubmitting || isLoadingShortcut}
                          onClick={() => void handleSelectWebsiteShortcut(tpl.id)}
                          data-testid={`new-project-website-${tpl.id}`}
                          className="flex flex-col justify-between rounded-[6px] border border-stroke-subtle bg-surface-base p-2.5 text-left transition-colors hover:border-stroke-strong hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
                        >
                          <div className="flex items-center justify-between gap-1.5">
                            <span className="truncate text-xs font-medium text-content-primary">
                              {tpl.name}
                            </span>
                            <VscBadge tone="neutral">{tpl.projectType.toUpperCase()}</VscBadge>
                          </div>
                          <span className="mt-1 text-[10.5px] text-content-muted">
                            {tpl.categoryLabel}
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>
                </>
              )}
            </form>
          )}

          {/* TAB: EMPTY PROJECT */}
          {activeTab === 'empty' && (
            <form className="space-y-5" onSubmit={handleSubmit} data-testid="new-project-empty-panel">
              {submitError && (
                <div
                  className="flex items-start gap-2 rounded-[4px] border border-danger/30 bg-danger-subtle p-3 text-xs text-danger"
                  data-testid="new-project-error"
                  role="alert"
                >
                  <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
                  <span>{submitError}</span>
                </div>
              )}

              <div className="flex items-start gap-3 rounded-[6px] border border-stroke-subtle bg-surface-base p-4">
                <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[6px] border border-stroke-subtle bg-accent-subtle text-accent">
                  <FilePlus2 className="h-5 w-5" aria-hidden />
                </span>
                <div className="min-w-0 space-y-1">
                  <h3 className="text-sm font-semibold text-content-primary">
                    Empty Project
                  </h3>
                  <p className="text-xs leading-relaxed text-content-secondary">
                    Start from scratch with no files or dependencies.
                  </p>
                </div>
              </div>

              <div>
                <VscInput
                  ref={inputRef}
                  id="new-project-name"
                  label="Project name"
                  value={name}
                  disabled={isSubmitting}
                  onChange={(event) => {
                    setName(event.target.value);
                    setNameTouched(true);
                    setSubmitError(null);
                  }}
                  data-testid="new-project-name"
                  autoComplete="off"
                  placeholder="e.g. my-empty-project"
                  error={nameTouched && !nameValidation.valid ? nameValidation.error : undefined}
                  hint={
                    nameTouched && nameValidation.isDuplicate && nameValidation.valid
                      ? 'A project with this name already exists.'
                      : undefined
                  }
                />
              </div>

              <div className="rounded-[6px] border border-stroke-subtle bg-surface-base px-4 py-3 text-[11px] leading-relaxed text-content-secondary">
                No starter files, folders, dependencies, or runtime servers will be generated. Create your first file or folder once the workspace opens.
              </div>
            </form>
          )}

          {/* TAB 2: GITHUB IMPORT */}
          {activeTab === 'github' && (
            <div className="space-y-4" data-testid="new-project-github-panel">
              <PublicGitHubImportSection
                existingProjects={existingProjects}
                onBusyChange={setIsPublicGitHubBusy}
                onOpenAuthenticatedBrowser={() => setShowGitHubBrowser(true)}
                onImportSuccess={(newId, editorStyle) => {
                  onCancel();
                  onGitHubImportSuccess?.(newId, editorStyle);
                }}
              />

              <VscCard className="p-4 bg-surface-base space-y-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-2.5">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[4px] bg-accent-subtle text-accent">
                      <FolderGit2 className="h-4 w-4" aria-hidden />
                    </span>
                    <div>
                      <div className="flex items-center gap-2">
                        <h3 className="text-xs font-semibold text-content-primary">
                          Authenticated GitHub Repository Browser
                        </h3>
                        <VscBadge tone="neutral">Private &amp; Owned Repos</VscBadge>
                      </div>
                      <p className="mt-1 text-xs leading-relaxed text-content-secondary">
                        Browse your public or private repositories via GitHub App or Personal Access
                        Token, choose a branch, and import into local or Supabase cloud storage.
                      </p>
                    </div>
                  </div>
                </div>
                <div className="flex justify-end">
                  <VscButton
                    variant="secondary"
                    size="sm"
                    onClick={() => setShowGitHubBrowser(true)}
                    data-testid="new-project-open-github-browser"
                    icon={<Github className="h-3.5 w-3.5" aria-hidden />}
                  >
                    Browse GitHub Repositories
                  </VscButton>
                </div>
              </VscCard>
            </div>
          )}

          {/* TAB 3: UPLOAD */}
          {activeTab === 'upload' && (
            <div className="space-y-4" data-testid="new-project-upload-panel">
              {uploadError && (
                <div
                  className="flex items-center gap-2 rounded-[4px] border border-danger/30 bg-danger-subtle p-3 text-xs text-danger"
                  role="alert"
                >
                  <AlertCircle className="h-4 w-4 shrink-0" aria-hidden />
                  <span>{uploadError}</span>
                </div>
              )}

              <input
                ref={folderInputRef}
                type="file"
                // @ts-expect-error webkitdirectory is supported by Chromium/WebKit browsers
                webkitdirectory=""
                directory=""
                multiple
                className="hidden"
                onChange={(e) => void handleLocalUpload(e.target.files)}
              />
              <input
                ref={fileInputRef}
                type="file"
                multiple
                accept=".zip,.html,.htm,.css,.js,.mjs,.cjs,.jsx,.ts,.tsx,.vue,.json,.md,.txt,.svg,.png,.jpg,.jpeg,.webp"
                className="hidden"
                onChange={(e) => void handleLocalUpload(e.target.files)}
              />

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <VscCard
                  interactive
                  onClick={() => !isUploadingFiles && folderInputRef.current?.click()}
                  data-testid="new-project-upload-folder"
                  className="p-4 bg-surface-base flex flex-col justify-between gap-3"
                >
                  <div className="flex items-start gap-3">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[4px] bg-accent-subtle text-accent">
                      <FolderOpen className="h-4 w-4" aria-hidden />
                    </span>
                    <div>
                      <h3 className="text-xs font-semibold text-content-primary">
                        Upload Project Folder
                      </h3>
                      <p className="mt-1 text-[11px] leading-relaxed text-content-secondary">
                        Select a directory from disk. Framework type and entry files are detected
                        before opening.
                      </p>
                    </div>
                  </div>
                  <div className="flex justify-end">
                    <VscButton
                      variant="secondary"
                      size="xs"
                      loading={isUploadingFiles}
                      onClick={(e) => {
                        e.stopPropagation();
                        folderInputRef.current?.click();
                      }}
                    >
                      Choose Folder
                    </VscButton>
                  </div>
                </VscCard>

                <VscCard
                  interactive
                  onClick={() => !isUploadingFiles && fileInputRef.current?.click()}
                  data-testid="new-project-upload-zip"
                  className="p-4 bg-surface-base flex flex-col justify-between gap-3"
                >
                  <div className="flex items-start gap-3">
                    <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[4px] bg-accent-subtle text-accent">
                      <FileArchive className="h-4 w-4" aria-hidden />
                    </span>
                    <div>
                      <h3 className="text-xs font-semibold text-content-primary">
                        Upload ZIP or Files
                      </h3>
                      <p className="mt-1 text-[11px] leading-relaxed text-content-secondary">
                        Import a .zip archive or source files directly into the import review flow.
                      </p>
                    </div>
                  </div>
                  <div className="flex justify-end">
                    <VscButton
                      variant="secondary"
                      size="xs"
                      loading={isUploadingFiles}
                      onClick={(e) => {
                        e.stopPropagation();
                        fileInputRef.current?.click();
                      }}
                    >
                      Choose ZIP / Files
                    </VscButton>
                  </div>
                </VscCard>
              </div>

              {onOpenImportModal && (
                <div className="flex items-center justify-between rounded-[6px] border border-stroke-subtle bg-surface-base px-4 py-3">
                  <div className="text-xs text-content-secondary">
                    Need to paste a Gist/raw file URL or drag-and-drop onto a dropzone?
                  </div>
                  <VscButton
                    variant="ghost"
                    size="xs"
                    onClick={() => {
                      onCancel();
                      onOpenImportModal();
                    }}
                    data-testid="new-project-open-full-import"
                  >
                    Open Full Importer
                  </VscButton>
                </div>
              )}

              {isUploadingFiles && (
                <div className="flex items-center gap-2 text-xs text-content-muted">
                  <Loader2 className="h-3.5 w-3.5 animate-spin text-accent" aria-hidden />
                  <span>Preparing files for review...</span>
                </div>
              )}
            </div>
          )}
        </div>
      </VscDialog>

      {showGitHubBrowser && (
        <Suspense fallback={null}>
          <GitHubRepoBrowserModal
            isOpen={showGitHubBrowser}
            onClose={() => setShowGitHubBrowser(false)}
            onSwitchToPublicUrlImport={() => setShowGitHubBrowser(false)}
            onOpenExistingProject={(record) => {
              setShowGitHubBrowser(false);
              onCancel();
              onGitHubImportSuccess?.(record.id, record.editorStyle);
            }}
            onImportSuccess={(newId, editorStyle) => {
              setShowGitHubBrowser(false);
              onCancel();
              onGitHubImportSuccess?.(newId, editorStyle);
            }}
          />
        </Suspense>
      )}
    </>
  );
};

export default NewProjectModal;
