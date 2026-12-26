import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Code2, Download, Plus, Upload, X, AlertTriangle, Check } from 'lucide-react';
import SnippetManager from '../SnippetManager';
import type { CodeSnippet, SnippetScope, SnippetType } from '../../types';
import {
  buildSnippetRecord,
  loadSnippets,
  saveSnippets,
  type SnippetMutationScope,
} from '../../services/snippets/snippetStorage';
import { exportAllSnippets, importSnippetFromJSON } from '../../utils/snippetUtils';

export interface SnippetManagerModalProps {
  isOpen: boolean;
  onClose: () => void;
  projectId: string;
  activeFilePath?: string | null;
  activeModelUri?: string | null;
  onRestoreFocus?: () => void;
  currentCode: {
    html: string;
    css: string;
    javascript: string;
  };
  onInsertSnippet: (snippet: CodeSnippet, scope: SnippetMutationScope) => void;
  onLoadSnippet: (snippet: CodeSnippet, scope: SnippetMutationScope) => boolean | void;
}

const FOCUSABLE_SELECTOR =
  'button:not([disabled]), [href], input:not([disabled]):not([type="hidden"]), textarea:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

const SnippetManagerModal: React.FC<SnippetManagerModalProps> = ({
  isOpen,
  onClose,
  projectId,
  activeFilePath = null,
  activeModelUri = null,
  onRestoreFocus,
  currentCode,
  onInsertSnippet,
  onLoadSnippet,
}) => {
  const [activeTab, setActiveTab] = useState<'list' | 'create'>('list');
  const [loadState, setLoadState] = useState(() => loadSnippets());
  const [statusMessage, setStatusMessage] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const modalRef = useRef<HTMLDivElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);
  const listTabRef = useRef<HTMLButtonElement>(null);
  const createTabRef = useRef<HTMLButtonElement>(null);
  const lastFocusedRef = useRef<HTMLElement | null>(null);
  const skipRestoreFocusRef = useRef(false);
  const capturedScopeRef = useRef<SnippetMutationScope>({
    originProjectId: projectId,
    targetPath: activeFilePath ?? '',
    modelUri: activeModelUri ?? null,
  });

  useEffect(() => {
    if (!isOpen) return;
    capturedScopeRef.current = {
      originProjectId: projectId,
      targetPath: activeFilePath ?? '',
      modelUri: activeModelUri ?? null,
    };
  }, [isOpen, projectId, activeFilePath, activeModelUri]);

  const restoreFocus = useCallback(() => {
    if (skipRestoreFocusRef.current) {
      skipRestoreFocusRef.current = false;
      return;
    }
    const previous = lastFocusedRef.current;
    lastFocusedRef.current = null;
    if (
      previous &&
      previous.isConnected &&
      !previous.closest('[data-testid="command-palette-modal"]')
    ) {
      previous.focus();
      return;
    }
    onRestoreFocus?.();
  }, [onRestoreFocus]);

  const handleDismiss = useCallback(() => {
    onClose();
    requestAnimationFrame(() => restoreFocus());
  }, [onClose, restoreFocus]);

  useEffect(() => {
    if (!isOpen) return;
    skipRestoreFocusRef.current = false;
    const active = document.activeElement;
    if (
      active instanceof HTMLElement &&
      !active.closest('[data-testid="command-palette-modal"]') &&
      !active.closest('[data-testid="snippet-manager-modal"]')
    ) {
      lastFocusedRef.current = active;
    } else {
      lastFocusedRef.current = null;
    }
    setLoadState(loadSnippets());
    setStatusMessage(null);
    closeBtnRef.current?.focus();
    const rafId = requestAnimationFrame(() => {
      if (modalRef.current && !modalRef.current.contains(document.activeElement)) {
        closeBtnRef.current?.focus();
      }
    });
    return () => cancelAnimationFrame(rafId);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (document.querySelector('[data-vsc-select-listbox="true"]')) return;
        event.preventDefault();
        handleDismiss();
        return;
      }
      if (event.key === 'Tab' && modalRef.current) {
        if (document.querySelector('[data-vsc-select-listbox="true"]')) return;
        const focusables = Array.from(
          modalRef.current.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR),
        ).filter((el) => {
          const rect = el.getBoundingClientRect();
          return rect.width > 0 || rect.height > 0;
        });
        if (focusables.length === 0) return;
        const first = focusables[0];
        const last = focusables[focusables.length - 1];
        const current = document.activeElement as HTMLElement | null;
        if (!current || !modalRef.current.contains(current)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
        } else if (event.shiftKey && current === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && current === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, handleDismiss]);

  const handleTabKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, current: 'list' | 'create') => {
    const order: Array<'list' | 'create'> = ['list', 'create'];
    const idx = order.indexOf(current);
    let next: 'list' | 'create' | null = null;
    if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      next = order[(idx + 1) % order.length];
    } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      next = order[(idx - 1 + order.length) % order.length];
    } else if (event.key === 'Home') {
      next = 'list';
    } else if (event.key === 'End') {
      next = 'create';
    }
    if (!next) return;
    event.preventDefault();
    setActiveTab(next);
    (next === 'list' ? listTabRef.current : createTabRef.current)?.focus();
  };

  if (!isOpen || typeof document === 'undefined') return null;

  const persist = (next: CodeSnippet[], successText: string) => {
    const res = saveSnippets(next);
    if (!res.ok) {
      setStatusMessage({ kind: 'error', text: res.error || 'Failed to save snippets.' });
      return false;
    }
    setLoadState(loadSnippets());
    setStatusMessage({ kind: 'success', text: successText });
    return true;
  };

  const handleSave = (
    name: string,
    html: string,
    css: string,
    javascript: string,
    description?: string,
    tags?: string[],
    category?: string,
    type?: SnippetType,
    scope?: SnippetScope,
  ) => {
    const record = buildSnippetRecord({
      name,
      html,
      css,
      javascript,
      description,
      tags,
      category,
      type,
      scope,
    });
    persist([record, ...loadState.snippets], `Saved snippet "${record.name}".`);
  };

  const handleUpdate = (id: string, updates: Partial<CodeSnippet>) => {
    const next = loadState.snippets.map((s) =>
      s.id === id ? { ...s, ...updates, id: s.id, updatedAt: new Date().toISOString() } : s,
    );
    persist(next, 'Snippet updated.');
  };

  const handleDelete = (id: string) => {
    const next = loadState.snippets.filter((s) => s.id !== id);
    persist(next, 'Snippet deleted. Project files were not affected.');
  };

  const handleImport = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      const imported = await importSnippetFromJSON(file);
      handleSave(
        imported.name,
        imported.html,
        imported.css,
        imported.javascript,
        imported.description,
        imported.tags,
        imported.category,
        imported.type,
        imported.scope,
      );
    } catch (err) {
      setStatusMessage({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Failed to import snippet file.',
      });
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  return createPortal(
    <div
      className="fixed inset-0 z-[99990] flex items-center justify-center bg-black/55 p-3 sm:p-6"
      onClick={handleDismiss}
    >
      <div
        ref={modalRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="snippet-manager-modal-title"
        data-testid="snippet-manager-modal"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-lg border border-stroke-dark bg-product shadow-2xl"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-stroke-dark bg-product-elevated px-4 py-3">
          <div className="flex items-center gap-2 min-w-0">
            <Code2 className="h-4 w-4 text-accent shrink-0" aria-hidden="true" />
            <h2 id="snippet-manager-modal-title" className="text-sm font-semibold text-content-primary truncate">
              Snippet Manager
            </h2>
            <span className="rounded border border-stroke-dark bg-product px-2 py-0.5 text-[11px] text-content-secondary">
              Personal local library
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => exportAllSnippets(loadState.snippets)}
              disabled={loadState.snippets.length === 0}
              className="inline-flex items-center gap-1 rounded border border-stroke-dark bg-product px-2 py-1 text-xs text-content-primary hover:bg-product-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              Export
            </button>
            <label className="inline-flex cursor-pointer items-center gap-1 rounded border border-stroke-dark bg-product px-2 py-1 text-xs text-content-primary hover:bg-product-hover focus-within:ring-2 focus-within:ring-accent">
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              Import
              <input
                ref={fileInputRef}
                type="file"
                accept=".json"
                onChange={(e) => void handleImport(e)}
                className="sr-only"
              />
            </label>
            <button
              ref={closeBtnRef}
              type="button"
              autoFocus
              onClick={handleDismiss}
              aria-label="Close Snippet Manager dialog"
              className="rounded p-1.5 text-content-secondary hover:bg-product-hover hover:text-content-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div
          role="tablist"
          aria-label="Snippet Manager sections"
          className="flex items-center gap-2 border-b border-stroke-dark bg-product px-4 py-2"
        >
          <button
            ref={listTabRef}
            id="snippet-manager-tab-list"
            type="button"
            role="tab"
            aria-selected={activeTab === 'list'}
            aria-controls="snippet-manager-panel-list"
            tabIndex={activeTab === 'list' ? 0 : -1}
            data-testid="snippet-tab-list"
            onClick={() => setActiveTab('list')}
            onKeyDown={(e) => handleTabKeyDown(e, 'list')}
            className={`rounded px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
              activeTab === 'list'
                ? 'bg-accent text-accent-fg'
                : 'text-content-secondary hover:bg-product-hover hover:text-content-primary'
            }`}
          >
            My Snippets ({loadState.snippets.length})
          </button>
          <button
            ref={createTabRef}
            id="snippet-manager-tab-create"
            type="button"
            role="tab"
            aria-selected={activeTab === 'create'}
            aria-controls="snippet-manager-panel-create"
            tabIndex={activeTab === 'create' ? 0 : -1}
            data-testid="snippet-tab-create"
            onClick={() => setActiveTab('create')}
            onKeyDown={(e) => handleTabKeyDown(e, 'create')}
            className={`inline-flex items-center gap-1 rounded px-3 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
              activeTab === 'create'
                ? 'bg-accent text-accent-fg'
                : 'text-content-secondary hover:bg-product-hover hover:text-content-primary'
            }`}
          >
            <Plus className="h-3.5 w-3.5" aria-hidden="true" />
            New Snippet
          </button>
        </div>

        {(loadState.storageWarning || statusMessage) && (
          <div className="border-b border-stroke-dark px-4 py-2 space-y-1">
            {loadState.storageWarning && (
              <div role="status" className="flex items-center gap-2 text-xs text-amber">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{loadState.storageWarning}</span>
              </div>
            )}
            {statusMessage && (
              <div
                role={statusMessage.kind === 'error' ? 'alert' : 'status'}
                className={`flex items-center gap-2 text-xs ${
                  statusMessage.kind === 'error' ? 'text-danger' : 'text-success'
                }`}
              >
                {statusMessage.kind === 'error' ? (
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                ) : (
                  <Check className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                )}
                <span>{statusMessage.text}</span>
              </div>
            )}
          </div>
        )}

        <div
          role="tabpanel"
          id={activeTab === 'list' ? 'snippet-manager-panel-list' : 'snippet-manager-panel-create'}
          aria-labelledby={activeTab === 'list' ? 'snippet-manager-tab-list' : 'snippet-manager-tab-create'}
          tabIndex={0}
          className="flex-1 overflow-y-auto focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent"
        >
          <SnippetManager
            snippets={loadState.snippets}
            onSave={handleSave}
            onUpdate={handleUpdate}
            onDelete={handleDelete}
            onInsert={(snippet) => {
              skipRestoreFocusRef.current = true;
              onInsertSnippet(snippet, { ...capturedScopeRef.current });
              onClose();
            }}
            onLoad={(snippet) => {
              skipRestoreFocusRef.current = true;
              const shouldClose = onLoadSnippet(snippet, { ...capturedScopeRef.current });
              if (shouldClose !== false) {
                onClose();
              }
            }}
            currentCode={currentCode}
            viewMode="sidebar"
            activeTab={activeTab}
            onTabChange={setActiveTab}
          />
        </div>
      </div>
    </div>,
    document.body,
  );
};

export default SnippetManagerModal;
