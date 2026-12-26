import React, { useState, useRef, useMemo } from 'react';
import {
  Save,
  FolderOpen,
  Download,
  Trash2,
  Upload,
  Edit3,
  X,
  Check,
  AlertCircle,
  Archive,
  Code2,
  FileCode,
  Palette,
  Globe,
  ChevronDown,
  Sparkles,
  Plus,
  Search,
  Grid,
  List,
  Zap
} from 'lucide-react';
import { CodeSnippet, SnippetType, SnippetScope } from '../types';
import { VscSelect } from './ui/vscPrimitives';
import {
  exportSnippetAsJSON,
  importSnippetFromJSON,
  exportAllSnippets,
  searchSnippets,
  sortSnippets,
  filterByType,
  detectSnippetType,
  getRecommendedSnippets
} from '../utils/snippetUtils';

interface SnippetManagerProps {
  snippets: CodeSnippet[];
  onSave: (name: string, html: string, css: string, javascript: string, description?: string, tags?: string[], category?: string, type?: SnippetType, scope?: SnippetScope) => void;
  onLoad: (snippet: CodeSnippet) => void;
  onInsert: (snippet: CodeSnippet) => void;
  onDelete: (id: string) => void;
  onUpdate: (id: string, updates: Partial<CodeSnippet>) => void;
  currentCode: {
    html: string;
    css: string;
    javascript: string;
  };
  viewMode?: 'inline' | 'sidebar';
  activeTab?: 'list' | 'create';
  onTabChange?: (tab: 'list' | 'create') => void;
}

type SortOption = 'name' | 'date' | 'updated';

const SnippetManager: React.FC<SnippetManagerProps> = ({
  snippets,
  onSave,
  onLoad,
  onInsert,
  onDelete,
  onUpdate,
  currentCode,
  viewMode = 'inline',
  activeTab = 'list',
  onTabChange,
}) => {
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [showSnippets, setShowSnippets] = useState(false);
  const [editingSnippet, setEditingSnippet] = useState<CodeSnippet | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<SortOption>('updated');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [typeFilter, setTypeFilter] = useState<SnippetType | 'all'>('all');
  const [showRecommended, setShowRecommended] = useState(false);
  const [viewLayout, setViewLayout] = useState<'list' | 'grid'>('list');
  const [selectedTag, setSelectedTag] = useState<string>('all');

  // Form states
  const [snippetName, setSnippetName] = useState('');
  const [snippetDescription, setSnippetDescription] = useState('');
  const [snippetTags, setSnippetTags] = useState('');
  const [snippetCategory, setSnippetCategory] = useState('');
  const [snippetType, setSnippetType] = useState<SnippetType>('full');
  const [snippetScope, setSnippetScope] = useState<SnippetScope>('private');
  const [snippetHtml, setSnippetHtml] = useState('');
  const [snippetCss, setSnippetCss] = useState('');
  const [snippetJs, setSnippetJs] = useState('');
  const [copiedId, setCopiedId] = useState<string | null>(null);

  // Import/Export states
  const [importError, setImportError] = useState<string | null>(null);
  const [importSuccess, setImportSuccess] = useState<string | null>(null);

  // Dropdown states for snippet actions
  const [openActionMenu, setOpenActionMenu] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  // Get recommended snippets
  const recommendedSnippets = useMemo(() => getRecommendedSnippets(), []);

  // Get all unique tags
  const allTags = useMemo(() => {
    const tags = new Set<string>();
    snippets.forEach(s => s.tags?.forEach(t => tags.add(t)));
    return Array.from(tags).sort();
  }, [snippets]);

  // Filter and sort snippets
  const filteredSnippets = useMemo(() => {
    let filtered = searchSnippets(snippets, searchQuery);

    if (selectedCategory !== 'all') {
      filtered = filtered.filter(snippet => snippet.category === selectedCategory);
    }

    if (selectedTag !== 'all') {
      filtered = filtered.filter(snippet => snippet.tags?.includes(selectedTag));
    }

    filtered = filterByType(filtered, typeFilter);

    return sortSnippets(filtered, sortBy);
  }, [snippets, searchQuery, selectedCategory, selectedTag, sortBy, typeFilter]);

  // Get unique categories
  const categories = useMemo(() => {
    const cats = [...new Set(snippets.map(s => s.category).filter(Boolean))];
    return ['all', ...cats];
  }, [snippets]);

  const resetForm = () => {
    setSnippetName('');
    setSnippetDescription('');
    setSnippetTags('');
    setSnippetCategory('');
    setSnippetType('full');
    setSnippetScope('private');
    setSnippetHtml('');
    setSnippetCss('');
    setSnippetJs('');
    setEditingSnippet(null);
  };

  const handleSave = () => {
    if (snippetName.trim()) {
      const tags = snippetTags.split(',').map(tag => tag.trim()).filter(Boolean);
      const nextHtml = editingSnippet ? snippetHtml : (snippetHtml || currentCode.html);
      const nextCss = editingSnippet ? snippetCss : (snippetCss || currentCode.css);
      const nextJs = editingSnippet ? snippetJs : (snippetJs || currentCode.javascript);

      if (editingSnippet) {
        // Update existing snippet
        onUpdate(editingSnippet.id, {
          name: snippetName.trim(),
          description: snippetDescription.trim() || undefined,
          tags: tags.length > 0 ? tags : undefined,
          category: snippetCategory.trim() || undefined,
          html: nextHtml,
          css: nextCss,
          javascript: nextJs,
          type: snippetType,
          scope: snippetScope,
          updatedAt: new Date().toISOString(),
        });
      } else {
        // Create new snippet
        onSave(
          snippetName.trim(),
          nextHtml,
          nextCss,
          nextJs,
          snippetDescription.trim() || undefined,
          tags.length > 0 ? tags : undefined,
          snippetCategory.trim() || undefined,
          snippetType,
          snippetScope
        );
      }

      resetForm();
      setIsModalOpen(false);
      if (viewMode === 'sidebar' && onTabChange) {
        onTabChange('list');
      }
    }
  };

  const handleEdit = (snippet: CodeSnippet) => {
    setEditingSnippet(snippet);
    setSnippetName(snippet.name);
    setSnippetDescription(snippet.description || '');
    setSnippetTags(snippet.tags?.join(', ') || '');
    setSnippetCategory(snippet.category || '');
    setSnippetType(snippet.type || detectSnippetType(snippet));
    setSnippetScope(snippet.scope || 'private');
    setSnippetHtml(snippet.html);
    setSnippetCss(snippet.css);
    setSnippetJs(snippet.javascript);

    if (viewMode === 'sidebar' && onTabChange) {
      onTabChange('create');
    } else {
      setIsModalOpen(true);
    }
  };

  const handleCopySnippet = async (snippet: CodeSnippet) => {
    const parts: string[] = [];
    if (snippet.html.trim()) parts.push(snippet.html);
    if (snippet.css.trim()) parts.push(snippet.css);
    if (snippet.javascript.trim()) parts.push(snippet.javascript);
    const payload = parts.join('\n\n');
    try {
      await navigator.clipboard.writeText(payload);
      setCopiedId(snippet.id);
      setTimeout(() => setCopiedId((prev) => (prev === snippet.id ? null : prev)), 2000);
    } catch {
      // Non-fatal in restricted clipboard contexts
    }
  };

  const handleImport = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    setImportError(null);
    setImportSuccess(null);

    try {
      const snippet = await importSnippetFromJSON(file);
      onSave(
        snippet.name,
        snippet.html,
        snippet.css,
        snippet.javascript,
        snippet.description,
        snippet.tags,
        snippet.category,
        snippet.type || detectSnippetType(snippet),
        snippet.scope || 'private'
      );
      setImportSuccess(`Successfully imported "${snippet.name}"`);
      setTimeout(() => setImportSuccess(null), 3000);
    } catch (error) {
      setImportError(error instanceof Error ? error.message : 'Import failed');
      setTimeout(() => setImportError(null), 5000);
    }

    // Reset file input
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleExportAll = () => {
    exportAllSnippets(snippets);
  };

  // Render Create/Edit Form
  const renderForm = () => (
    <div className="space-y-4 p-4">
      <div>
        <label className="block text-sm font-medium text-content-secondary mb-1">
          Name *
        </label>
        <input
          type="text"
          value={snippetName}
          onChange={(e) => setSnippetName(e.target.value)}
          className="w-full bg-product-elevated border border-stroke-dark rounded-md px-3 py-2 text-content-primary focus:outline-none focus:border-accent"
          placeholder="My Awesome Snippet"
        />
      </div>

      <div>
        <label className="block text-sm font-medium text-content-secondary mb-1">
          Description
        </label>
        <textarea
          value={snippetDescription}
          onChange={(e) => setSnippetDescription(e.target.value)}
          className="w-full bg-product-elevated border border-stroke-dark rounded-md px-3 py-2 text-content-primary focus:outline-none focus:border-accent h-20 resize-none"
          placeholder="What does this snippet do?"
        />
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="block text-sm font-medium text-content-secondary mb-1">
            Type *
          </label>
          <div className="grid grid-cols-2 gap-2">
            {(['full', 'html', 'css', 'javascript'] as SnippetType[]).map((type) => (
              <button
                key={type}
                onClick={() => setSnippetType(type)}
                className={`px-2 py-1.5 text-xs rounded-md border transition-colors ${snippetType === type
                  ? 'bg-accent/15 border-accent text-accent'
                  : 'bg-product-elevated border-stroke-dark text-content-secondary hover:border-stroke-dark-strong'
                  }`}
              >
                {type === 'full' ? 'Full Page' : type.toUpperCase()}
              </button>
            ))}
          </div>
        </div>

        <div>
          <label className="block text-sm font-medium text-content-secondary mb-1">
            Scope *
          </label>
          <div className="grid grid-cols-2 gap-2">
            {(['private', 'public'] as SnippetScope[]).map((scope) => (
              <button
                key={scope}
                onClick={() => setSnippetScope(scope)}
                className={`px-2 py-1.5 text-xs rounded-md border transition-colors ${snippetScope === scope
                  ? 'bg-accent/15 border-accent text-accent'
                  : 'bg-product-elevated border-stroke-dark text-content-secondary hover:border-stroke-dark-strong'
                  }`}
              >
                {scope.charAt(0).toUpperCase() + scope.slice(1)}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4">
        <div>
          <label className="block text-sm font-medium text-content-secondary mb-1">
            Category
          </label>
          <input
            type="text"
            value={snippetCategory}
            onChange={(e) => setSnippetCategory(e.target.value)}
            className="w-full bg-product-elevated border border-stroke-dark rounded px-3 py-2 text-content-primary focus:outline-none focus:border-accent"
            placeholder="e.g., UI, Logic"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-content-secondary mb-1">
            Tags
          </label>
          <input
            type="text"
            value={snippetTags}
            onChange={(e) => setSnippetTags(e.target.value)}
            className="w-full bg-product-elevated border border-stroke-dark rounded px-3 py-2 text-content-primary focus:outline-none focus:border-accent"
            placeholder="comma, separated"
          />
        </div>
      </div>

      <div className="space-y-2">
        <p className="text-xs text-content-secondary">
          Code content (optional per language; leave blank when creating to capture the current active file buffer).
        </p>
        {(snippetType === 'full' || snippetType === 'html') && (
          <div>
            <label htmlFor="snippet-code-html" className="block text-xs font-medium text-content-secondary mb-1">
              HTML Code
            </label>
            <textarea
              id="snippet-code-html"
              value={snippetHtml}
              onChange={(e) => setSnippetHtml(e.target.value)}
              className="w-full bg-product-elevated border border-stroke-dark rounded px-3 py-2 text-xs font-mono text-content-primary focus:outline-none focus:border-accent h-20 resize-y"
              placeholder="<section>...</section>"
            />
          </div>
        )}
        {(snippetType === 'full' || snippetType === 'css') && (
          <div>
            <label htmlFor="snippet-code-css" className="block text-xs font-medium text-content-secondary mb-1">
              CSS Code
            </label>
            <textarea
              id="snippet-code-css"
              value={snippetCss}
              onChange={(e) => setSnippetCss(e.target.value)}
              className="w-full bg-product-elevated border border-stroke-dark rounded px-3 py-2 text-xs font-mono text-content-primary focus:outline-none focus:border-accent h-20 resize-y"
              placeholder=".box { display: grid; }"
            />
          </div>
        )}
        {(snippetType === 'full' || snippetType === 'javascript') && (
          <div>
            <label htmlFor="snippet-code-js" className="block text-xs font-medium text-content-secondary mb-1">
              JavaScript Code
            </label>
            <textarea
              id="snippet-code-js"
              value={snippetJs}
              onChange={(e) => setSnippetJs(e.target.value)}
              className="w-full bg-product-elevated border border-stroke-dark rounded px-3 py-2 text-xs font-mono text-content-primary focus:outline-none focus:border-accent h-20 resize-y"
              placeholder="console.log('hello');"
            />
          </div>
        )}
      </div>

      <div className="pt-4 flex gap-3">
        {editingSnippet && (
          <button
            onClick={() => {
              resetForm();
              if (viewMode === 'sidebar' && onTabChange) onTabChange('list');
              else setIsModalOpen(false);
            }}
            className="flex-1 px-4 py-2 bg-product-elevated text-content-primary border border-stroke-dark rounded hover:bg-product-hover transition-colors"
          >
            Cancel
          </button>
        )}
        <button
          onClick={handleSave}
          disabled={!snippetName.trim()}
          className={`flex-1 px-4 py-2 bg-accent text-accent-fg rounded hover:bg-accent-hover transition-colors flex items-center justify-center gap-2 ${!snippetName.trim() ? 'opacity-50 cursor-not-allowed' : ''
            }`}
        >
          <Save className="w-4 h-4" />
          {editingSnippet ? 'Update Snippet' : 'Save Snippet'}
        </button>
      </div>
    </div>
  );

  // Render Snippet List
  const renderList = () => (
    <div className="space-y-4 p-4">
      {/* Search and Filter */}
      <div className="space-y-3 sticky top-0 bg-product z-10 pb-2">
        {/* Enhanced Search Bar */}
        <div className="relative">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-content-secondary" />
          <input
            type="text"
            placeholder="Search snippets by name, tags, or description..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full bg-product-elevated border border-stroke-dark rounded-lg pl-9 pr-10 py-2.5 text-sm text-content-primary placeholder-content-muted focus:outline-none focus:border-accent focus:ring-1 focus:ring-accent transition-all"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery('')}
              aria-label="Clear search"
              className="absolute right-3 top-1/2 -translate-y-1/2 p-1 hover:bg-product-hover rounded text-content-secondary hover:text-content-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent transition-colors"
              title="Clear search"
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          )}
        </div>

        {/* Category Tag Filters */}
        {allTags.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-content-secondary uppercase tracking-wider">Filter by Tag</span>
              {selectedTag !== 'all' && (
                <button
                  onClick={() => setSelectedTag('all')}
                  className="text-xs text-accent hover:text-accent-hover transition-colors"
                >
                  Clear
                </button>
              )}
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                onClick={() => setSelectedTag('all')}
                className={`px-3 py-1.5 text-xs font-medium rounded-full transition-all ${selectedTag === 'all'
                    ? 'bg-accent text-accent-fg'
                    : 'bg-product-elevated text-content-secondary border border-stroke-dark hover:border-stroke-dark-strong hover:text-content-primary'
                  }`}
              >
                All Tags
              </button>
              {allTags.map((tag) => (
                <button
                  key={tag}
                  onClick={() => setSelectedTag(tag)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-full transition-all ${selectedTag === tag
                      ? 'bg-accent text-accent-fg'
                      : 'bg-product-elevated text-content-secondary border border-stroke-dark hover:border-stroke-dark-strong hover:text-content-primary'
                    }`}
                >
                  #{tag}
                </button>
              ))}
            </div>
          </div>
        )}

        {/* Filters and View Toggle */}
        <div className="flex flex-wrap gap-2 items-center">
          <div className="flex flex-wrap gap-2 flex-1 min-w-0">
            <VscSelect
              value={typeFilter}
              onChange={(val) => setTypeFilter(val as SnippetType | 'all')}
              ariaLabel="Filter snippets by type"
              testId="snippet-type-filter"
              className="min-w-[116px]"
              options={[
                { value: 'all', label: 'All Types' },
                { value: 'full', label: 'Full Page' },
                { value: 'html', label: 'HTML' },
                { value: 'css', label: 'CSS' },
                { value: 'javascript', label: 'JavaScript' },
              ]}
            />

            <VscSelect
              value={selectedCategory}
              onChange={(val) => setSelectedCategory(val)}
              ariaLabel="Filter snippets by category"
              testId="snippet-category-filter"
              className="min-w-[132px]"
              options={categories
                .filter((cat): cat is string => typeof cat === 'string' && cat.length > 0)
                .map((cat) => ({
                  value: cat,
                  label: cat === 'all' ? 'All Categories' : cat,
                }))}
            />

            <VscSelect
              value={sortBy}
              onChange={(val) => setSortBy(val as SortOption)}
              ariaLabel="Sort snippets"
              testId="snippet-sort-select"
              className="min-w-[104px]"
              options={[
                { value: 'updated', label: 'Recent' },
                { value: 'date', label: 'Newest' },
                { value: 'name', label: 'Name' },
              ]}
            />
          </div>

          {/* View Toggle */}
          <div
            role="group"
            aria-label="Snippet layout view"
            className="flex gap-1 bg-product-elevated border border-stroke-dark rounded p-1"
          >
            <button
              type="button"
              onClick={() => setViewLayout('list')}
              aria-label="List view"
              aria-pressed={viewLayout === 'list'}
              data-testid="snippet-view-list"
              className={`p-1.5 rounded transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${viewLayout === 'list'
                  ? 'bg-accent text-accent-fg'
                  : 'text-content-secondary hover:text-content-primary'
                }`}
              title="List view"
            >
              <List className="w-4 h-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setViewLayout('grid')}
              aria-label="Grid view"
              aria-pressed={viewLayout === 'grid'}
              data-testid="snippet-view-grid"
              className={`p-1.5 rounded transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${viewLayout === 'grid'
                  ? 'bg-accent text-accent-fg'
                  : 'text-content-secondary hover:text-content-primary'
                }`}
              title="Grid view"
            >
              <Grid className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Recommended Toggle */}
        <button
          onClick={() => setShowRecommended(!showRecommended)}
          className="flex items-center gap-2 text-xs text-accent hover:text-accent-hover transition-colors w-full justify-center py-1 border border-stroke-dark rounded bg-accent-subtle"
        >
          <Sparkles className="w-3 h-3" />
          {showRecommended ? 'Hide Recommended' : 'Show Recommended Snippets'}
        </button>
      </div>

      {/* Recommended Snippets Section */}
      {showRecommended && (
        <div className="space-y-3 mb-6">
          <h3 className="text-xs font-semibold text-content-secondary uppercase tracking-wider pl-1">Recommended</h3>
          <div className={viewLayout === 'grid' ? 'grid grid-cols-1 md:grid-cols-2 gap-3' : 'space-y-3'}>
            {recommendedSnippets.map((snippet) => (
              <div key={snippet.id} className="bg-product-soft border border-stroke-dark/50 rounded-lg p-3 hover:border-accent/50 transition-colors group">
                <div className="flex items-start justify-between mb-2">
                  <div className="flex items-center gap-2">
                    <span className="p-1.5 bg-accent-subtle rounded text-accent">
                      <Sparkles className="w-3 h-3" />
                    </span>
                    <div>
                      <h4 className="font-medium text-content-primary text-sm">{snippet.name}</h4>
                      <div className="flex items-center gap-2 mt-0.5">
                        <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-accent text-accent-fg">
                          {snippet.type}
                        </span>
                      </div>
                    </div>
                  </div>
                  <button
                    onClick={() => {
                      onSave(
                        snippet.name,
                        snippet.html,
                        snippet.css,
                        snippet.javascript,
                        snippet.description,
                        snippet.tags,
                        snippet.category,
                        snippet.type,
                        snippet.scope
                      );
                      setShowRecommended(false);
                    }}
                    className="p-1.5 hover:bg-accent rounded text-content-secondary hover:text-accent-fg transition-colors"
                    title="Add to My Snippets"
                  >
                    <Plus className="w-4 h-4" />
                  </button>
                </div>
                {snippet.description && (
                  <p className="text-xs text-content-secondary line-clamp-2 mb-2">{snippet.description}</p>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Snippet List */}
      <div className={viewLayout === 'grid' ? 'grid grid-cols-1 md:grid-cols-2 gap-3' : 'space-y-3'}>
        {filteredSnippets.length === 0 ? (
          <div className="text-center py-8 text-content-secondary col-span-full">
            <p>No snippets found</p>
            {(searchQuery || selectedTag !== 'all') && (
              <button
                onClick={() => {
                  setSearchQuery('');
                  setSelectedTag('all');
                }}
                className="mt-2 text-sm text-accent hover:text-accent-hover"
              >
                Clear filters
              </button>
            )}
          </div>
        ) : (
          filteredSnippets.map((snippet) => (
            <div
              key={snippet.id}
              data-testid="snippet-card"
              data-snippet-name={snippet.name}
              data-snippet-type={snippet.type || detectSnippetType(snippet)}
              data-snippet-category={snippet.category || ''}
              className="bg-product-elevated border border-stroke-dark rounded-lg p-3 hover:border-stroke-dark-strong transition-all group relative"
            >
              <div className="flex items-start justify-between mb-2">
                <div className="flex items-center gap-2">
                  <span className={`p-1.5 rounded ${snippet.type === 'html' ? 'bg-orange-900/20 text-orange-400' :
                    snippet.type === 'css' ? 'bg-accent-subtle text-teal' :
                      snippet.type === 'javascript' ? 'bg-yellow-900/20 text-yellow-400' :
                        'bg-accent-subtle text-accent'
                    }`}>
                    {snippet.type === 'html' ? <FileCode className="w-3 h-3" /> :
                      snippet.type === 'css' ? <Palette className="w-3 h-3" /> :
                        snippet.type === 'javascript' ? <Code2 className="w-3 h-3" /> :
                          <Globe className="w-3 h-3" />}
                  </span>
                  <div>
                    <h4 className="font-medium text-content-primary text-sm">{snippet.name}</h4>
                    <div className="flex items-center gap-2 mt-0.5">
                      <span className={`text-[10px] px-1.5 py-0.5 rounded-full border ${snippet.scope === 'public'
                        ? 'border-stroke-dark bg-success-subtle text-success'
                        : 'border-stroke-dark bg-product-soft text-content-secondary'
                        }`}>
                        {snippet.scope || 'private'}
                      </span>
                      <span className="text-[10px] text-content-secondary">
                        {new Date(snippet.updatedAt || snippet.createdAt).toLocaleDateString()}
                      </span>
                    </div>
                  </div>
                </div>

                {/* Action Menu Trigger */}
                <div className="relative">
                  <button
                    type="button"
                    onClick={() => setOpenActionMenu(openActionMenu === snippet.id ? null : snippet.id)}
                    aria-label={`More actions for ${snippet.name}`}
                    className="p-1 hover:bg-product-hover rounded text-content-secondary hover:text-content-primary transition-colors"
                  >
                    <ChevronDown className="w-4 h-4" />
                  </button>

                  {/* Dropdown Menu */}
                  {openActionMenu === snippet.id && (
                    <div className="absolute right-0 top-full mt-1 w-48 bg-product border border-stroke-dark rounded-lg shadow-xl z-20 py-1">
                      <button
                        type="button"
                        onClick={() => {
                          onLoad(snippet);
                          setOpenActionMenu(null);
                        }}
                        className="w-full px-3 py-2 text-left text-sm text-content-primary hover:bg-product-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent flex items-center gap-2"
                      >
                        <Archive className="w-4 h-4" aria-hidden="true" />
                        Replace Current File
                      </button>
                      <button
                        onClick={() => {
                          onInsert(snippet);
                          setOpenActionMenu(null);
                        }}
                        className="w-full px-3 py-2 text-left text-sm text-content-primary hover:bg-product-hover flex items-center gap-2"
                      >
                        <Plus className="w-4 h-4" />
                        Insert Code
                      </button>
                      <div className="h-px bg-stroke-dark my-1" />
                      <button
                        onClick={() => {
                          handleEdit(snippet);
                          setOpenActionMenu(null);
                        }}
                        className="w-full px-3 py-2 text-left text-sm text-content-primary hover:bg-product-hover flex items-center gap-2"
                      >
                        <Edit3 className="w-4 h-4" />
                        Edit
                      </button>
                      <button
                        onClick={() => {
                          exportSnippetAsJSON(snippet);
                          setOpenActionMenu(null);
                        }}
                        className="w-full px-3 py-2 text-left text-sm text-content-primary hover:bg-product-hover flex items-center gap-2"
                      >
                        <Download className="w-4 h-4" />
                        Export
                      </button>
                      <div className="h-px bg-stroke-dark my-1" />
                      <button
                        onClick={() => {
                          if (window.confirm(`Delete snippet "${snippet.name}"? Project files will not be affected.`)) {
                            onDelete(snippet.id);
                          }
                          setOpenActionMenu(null);
                        }}
                        className="w-full px-3 py-2 text-left text-sm text-danger hover:bg-danger-subtle flex items-center gap-2"
                      >
                        <Trash2 className="w-4 h-4" />
                        Delete
                      </button>
                    </div>
                  )}
                </div>
              </div>

              {snippet.description && (
                <p className="text-xs text-content-secondary line-clamp-2 mb-2">{snippet.description}</p>
              )}

              {snippet.tags && snippet.tags.length > 0 && (
                <div className="flex flex-wrap gap-1 mb-2">
                  {snippet.tags.map((tag, index) => (
                    <button
                      key={index}
                      onClick={() => setSelectedTag(tag)}
                      className="text-[10px] px-1.5 py-0.5 bg-product-soft border border-stroke-dark text-content-secondary rounded hover:bg-product-hover hover:text-content-primary transition-colors"
                      title={`Filter by #${tag}`}
                    >
                      #{tag}
                    </button>
                  ))}
                </div>
              )}

              {/* Quick Actions with Quick Insert & Copy */}
              <div className="mt-3 flex gap-2">
                <button
                  type="button"
                  onClick={() => void handleCopySnippet(snippet)}
                  aria-label={`Copy ${snippet.name}`}
                  className="py-1.5 px-2.5 text-xs bg-product-soft hover:bg-product-hover border border-stroke-dark text-content-primary rounded transition-colors"
                >
                  {copiedId === snippet.id ? 'Copied' : 'Copy'}
                </button>
                <button
                  type="button"
                  onClick={() => onLoad(snippet)}
                  aria-label={`Replace current file with ${snippet.name}`}
                  title="Replace matching target file (confirmation required if non-empty)"
                  className="flex-1 py-1.5 px-2 text-xs bg-product-soft hover:bg-product-hover border border-stroke-dark text-content-primary rounded transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
                >
                  Replace Current File
                </button>
                <button
                  type="button"
                  onClick={() => onInsert(snippet)}
                  className="flex-1 py-1.5 px-2 text-xs bg-accent hover:bg-accent-hover text-accent-fg rounded transition-colors font-medium flex items-center justify-center gap-1"
                  title="Quick insert snippet code"
                >
                  <Zap className="w-3 h-3" />
                  Quick Insert
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );

  // If in sidebar mode, render based on active tab
  if (viewMode === 'sidebar') {
    return activeTab === 'create' ? renderForm() : renderList();
  }

  // Inline mode (Original UI)
  return (
    <div className="bg-product-elevated rounded-lg border border-stroke-dark overflow-hidden">
      {/* Header Actions */}
      <div className="p-4 border-b border-stroke-dark flex flex-wrap gap-2">
        <button
          onClick={() => setIsModalOpen(true)}
          className="flex items-center gap-2 px-3 py-1.5 bg-accent hover:bg-accent-hover text-accent-fg rounded text-sm transition-colors"
        >
          <Save className="w-4 h-4" />
          Save Snippet
        </button>
        <button
          onClick={() => setShowSnippets(!showSnippets)}
          className={`flex items-center gap-2 px-3 py-1.5 rounded text-sm transition-colors ${showSnippets ? 'bg-accent text-accent-fg' : 'bg-product-elevated border border-stroke-dark text-content-primary hover:bg-product-hover'
            }`}
        >
          <FolderOpen className="w-4 h-4" />
          {showSnippets ? 'Hide Snippets' : 'My Snippets'}
        </button>
        <button
          onClick={handleExportAll}
          className="flex items-center gap-2 px-3 py-1.5 bg-product-elevated border border-stroke-dark text-content-primary hover:bg-product-hover rounded text-sm transition-colors"
        >
          <Download className="w-4 h-4" />
          Export All
        </button>
        <label className="flex items-center gap-2 px-3 py-1.5 bg-product-elevated border border-stroke-dark text-content-primary hover:bg-product-hover rounded text-sm transition-colors cursor-pointer">
          <Upload className="w-4 h-4" />
          Import
          <input
            ref={fileInputRef}
            type="file"
            accept=".json"
            onChange={handleImport}
            className="hidden"
          />
        </label>
      </div>

      {/* Import Status Messages */}
      {importError && (
        <div className="px-4 py-2 bg-danger-subtle border-b border-danger/30 text-danger text-sm flex items-center gap-2">
          <AlertCircle className="w-4 h-4" />
          {importError}
        </div>
      )}
      {importSuccess && (
        <div className="px-4 py-2 bg-success-subtle border-b border-stroke-dark text-success text-sm flex items-center gap-2">
          <Check className="w-4 h-4" />
          {importSuccess}
        </div>
      )}

      {/* Save Modal */}
      {isModalOpen && (
        <div className="fixed inset-0 bg-black/50 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-product border border-stroke-dark rounded-lg w-full max-w-md shadow-xl">
            <div className="flex items-center justify-between p-4 border-b border-stroke-dark">
              <h3 className="text-lg font-semibold text-content-primary">
                {editingSnippet ? 'Edit Snippet' : 'Save New Snippet'}
              </h3>
              <button
                onClick={() => {
                  resetForm();
                  setIsModalOpen(false);
                }}
                className="text-content-secondary hover:text-content-primary"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            {renderForm()}
          </div>
        </div>
      )}

      {/* Snippet List (Inline) */}
      {showSnippets && (
        <div className="border-t border-stroke-dark">
          {renderList()}
        </div>
      )}
    </div>
  );
};

export default SnippetManager;
