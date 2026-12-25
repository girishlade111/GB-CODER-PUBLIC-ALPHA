import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Code2, Download, Plus, Upload, X, AlertTriangle, Check } from 'lucide-react';
import SnippetManager from '../SnippetManager';
import type { CodeSnippet, SnippetScope, SnippetType } from '../../types';
import {
  buildSnippetRecord,
  loadSnippets,
  saveSnippets,
} from '../../services/snippets/snippetStorage';
import { exportAllSnippets, importSnippetFromJSON } from '../../utils/snippetUtils';

export interface SnippetManagerModalProps {
  isOpen: boolean;
  onClose: () => void;
  currentCode: {
    html: string;
    css: string;
    javascript: string;
  };
  onInsertSnippet: (snippet: CodeSnippet) => void;
  onLoadSnippet: (snippet: CodeSnippet) => void;
}

const SnippetManagerModal: React.FC<SnippetManagerModalProps> = ({
  isOpen,
  onClose,
  currentCode,
  onInsertSnippet,
  onLoadSnippet,
}) => {
  const [activeTab, setActiveTab] = useState<'list' | 'create'>('list');
  const [loadState, setLoadState] = useState(() => loadSnippets());
  const [statusMessage, setStatusMessage] = useState<{ kind: 'error' | 'success'; text: string } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const closeBtnRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    setLoadState(loadSnippets());
    setStatusMessage(null);
    closeBtnRef.current?.focus();
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (document.querySelector('[data-vsc-select-listbox="true"]')) return;
        event.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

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
      onClick={onClose}
    >
      <div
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
            <h2 id="snippet-manager-modal-title" className="text-sm font-semibold text-content-on-dark truncate">
              Snippet Manager
            </h2>
            <span className="rounded border border-stroke-dark bg-product px-2 py-0.5 text-[11px] text-content-on-dark-soft">
              Personal local library
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => exportAllSnippets(loadState.snippets)}
              disabled={loadState.snippets.length === 0}
              className="inline-flex items-center gap-1 rounded border border-stroke-dark bg-product px-2 py-1 text-xs text-content-on-dark hover:bg-product-active disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" aria-hidden="true" />
              Export
            </button>
            <label className="inline-flex cursor-pointer items-center gap-1 rounded border border-stroke-dark bg-product px-2 py-1 text-xs text-content-on-dark hover:bg-product-active">
              <Upload className="h-3.5 w-3.5" aria-hidden="true" />
              Import
              <input
                ref={fileInputRef}
                type="file"
                accept=".json"
                onChange={(e) => void handleImport(e)}
                className="hidden"
              />
            </label>
            <button
              ref={closeBtnRef}
              type="button"
              onClick={onClose}
              aria-label="Close Snippet Manager dialog"
              className="rounded p-1.5 text-content-on-dark-soft hover:bg-product-active hover:text-content-on-dark focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2 border-b border-stroke-dark bg-product px-4 py-2">
          <button
            type="button"
            onClick={() => setActiveTab('list')}
            className={`rounded px-3 py-1 text-xs font-medium transition-colors ${
              activeTab === 'list'
                ? 'bg-accent text-accent-fg'
                : 'text-content-on-dark-soft hover:bg-product-active hover:text-content-on-dark'
            }`}
          >
            My Snippets ({loadState.snippets.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('create')}
            data-testid="snippet-tab-create"
            className={`inline-flex items-center gap-1 rounded px-3 py-1 text-xs font-medium transition-colors ${
              activeTab === 'create'
                ? 'bg-accent text-accent-fg'
                : 'text-content-on-dark-soft hover:bg-product-active hover:text-content-on-dark'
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
                  statusMessage.kind === 'error' ? 'text-red-300' : 'text-emerald-300'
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

        <div className="flex-1 overflow-y-auto">
          <SnippetManager
            snippets={loadState.snippets}
            onSave={handleSave}
            onUpdate={handleUpdate}
            onDelete={handleDelete}
            onInsert={(snippet) => {
              onInsertSnippet(snippet);
              onClose();
            }}
            onLoad={(snippet) => {
              onLoadSnippet(snippet);
              onClose();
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
