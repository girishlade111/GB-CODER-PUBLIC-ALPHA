/**
 * Visual Source Edit Diff & Approval Modal (Phase 10 / #154).
 *
 * Reuses `LocalDiffEditor` and requires explicit user approval before writing.
 * Revalidates active projectId and file content hash before applying.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Check, X } from 'lucide-react';
import type { ProjectFile } from '../../types/files';
import { useTheme } from '../../hooks/useTheme';
import { LocalDiffEditor } from '../LocalMonacoEditor';
import { computeContentHash, type VisualSourcePatchProposal } from '../../services/visualEdit';

export interface VisualEditDiffModalProps {
  isOpen: boolean;
  proposal: VisualSourcePatchProposal | null;
  currentFiles: ProjectFile[];
  activeProjectId: string;
  compareMode?: 'side-by-side' | 'inline';
  onClose: () => void;
  onApply: (proposal: VisualSourcePatchProposal) => Promise<{ ok: boolean; error?: string }>;
}

export const VisualEditDiffModal: React.FC<VisualEditDiffModalProps> = ({
  isOpen,
  proposal,
  currentFiles,
  activeProjectId,
  compareMode = 'side-by-side',
  onClose,
  onApply,
}) => {
  const { isDark } = useTheme();
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const diffEditorRef = useRef<{
    setModel: (m: null) => void;
    getModel: () => { original?: { dispose: () => void }; modified?: { dispose: () => void } } | null;
  } | null>(null);

  const disposeDiffModels = useCallback(() => {
    const ed = diffEditorRef.current;
    if (!ed) return;
    try {
      const models = ed.getModel();
      ed.setModel(null);
      models?.original?.dispose();
      models?.modified?.dispose();
    } catch {
      // ignore already-disposed models
    }
    diffEditorRef.current = null;
  }, []);

  useEffect(() => {
    setError(null);
    setApplying(false);
    return () => {
      disposeDiffModels();
    };
  }, [proposal, isOpen, disposeDiffModels]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [isOpen, onClose]);

  if (!isOpen || !proposal) return null;

  const targetFile = currentFiles.find((f) => f.path === proposal.filePath);
  const projectMismatch = proposal.projectId !== activeProjectId;
  const conflictDetected =
    !targetFile || computeContentHash(targetFile.content) !== proposal.expectedFileHash;

  const handleConfirm = async () => {
    if (projectMismatch || conflictDetected || applying) return;
    setApplying(true);
    setError(null);
    const res = await onApply(proposal);
    setApplying(false);
    if (!res.ok) {
      setError(res.error || 'Failed to apply source patch.');
      return;
    }
    onClose();
  };

  const language = /\.css$/i.test(proposal.filePath) ? 'css' : 'html';

  const content = (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="ve-diff-title"
      data-testid="ve-diff-modal"
      className="fixed inset-0 z-[100001] flex items-center justify-center bg-black/70 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex h-[84vh] w-full max-w-5xl flex-col overflow-hidden rounded-[6px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-menu-background,#252526)] text-xs text-[var(--vscode-editor-foreground,#e5e5e5)] shadow-2xl">
        {/* Header */}
        <div className="flex h-11 shrink-0 items-center justify-between border-b border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] px-4">
          <div className="min-w-0">
            <h2 id="ve-diff-title" className="truncate text-xs font-semibold">
              Review Visual Source Patch: {proposal.filePath}
            </h2>
            <div className="truncate text-[10px] opacity-75">
              {proposal.scopeDescription} (lines {proposal.affectedLineStart}-{proposal.affectedLineEnd})
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close diff preview"
            data-testid="ve-diff-close-btn"
            className="rounded-[2px] p-1 hover:bg-white/10"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* Notices */}
        {(proposal.warning || projectMismatch || conflictDetected || error) && (
          <div className="shrink-0 space-y-1.5 border-b border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] px-4 py-2 text-[11px]">
            {proposal.warning && (
              <div className="flex items-center gap-1.5 text-amber-200">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                <span>{proposal.warning}</span>
              </div>
            )}
            {projectMismatch && (
              <div className="text-red-300">
                Active project changed since this patch was generated. Close and re-inspect.
              </div>
            )}
            {conflictDetected && (
              <div className="flex flex-wrap items-center justify-between gap-2 text-red-300" data-testid="ve-diff-conflict">
                <span>Target file changed since preview was built. Refresh preview and re-inspect before applying.</span>
                <button
                  type="button"
                  onClick={onClose}
                  data-testid="ve-diff-reload-btn"
                  className="rounded-[2px] border border-red-400/50 px-2 py-0.5 text-[10px] hover:bg-red-500/20"
                >
                  Close &amp; Refresh Preview
                </button>
              </div>
            )}
            {error && <div className="text-red-300">{error}</div>}
          </div>
        )}

        {/* Monaco Diff */}
        <div className="flex-1 min-h-0 bg-[#1e1e1e]">
          <LocalDiffEditor
            original={proposal.originalContent}
            modified={proposal.proposedContent}
            language={language}
            theme={isDark ? 'vs-dark' : 'light'}
            keepCurrentOriginalModel
            keepCurrentModifiedModel
            onMount={(ed) => {
              diffEditorRef.current = ed as unknown as typeof diffEditorRef.current;
            }}
            options={{
              readOnly: true,
              renderSideBySide: compareMode !== 'inline',
              minimap: { enabled: false },
              automaticLayout: true,
            }}
          />
        </div>

        {/* Footer */}
        <div className="flex shrink-0 items-center justify-between gap-2 border-t border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] px-4 py-2.5">
          <div className="text-[10px] opacity-75">
            A recoverable pre-edit checkpoint is created automatically before writing source.
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onClose}
              data-testid="ve-diff-cancel-btn"
              className="rounded-[3px] border border-[var(--vscode-panel-border,#3c3c3c)] px-3 py-1.5 text-[11px] hover:bg-white/10"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={projectMismatch || conflictDetected || applying}
              onClick={() => void handleConfirm()}
              data-testid="ve-diff-apply-btn"
              className="flex items-center gap-1.5 rounded-[3px] bg-[#0078d4] px-3 py-1.5 text-[11px] font-medium text-white disabled:opacity-40"
            >
              <Check className="h-3.5 w-3.5" />
              <span>{applying ? 'Applying...' : 'Approve & Apply'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
};

export default VisualEditDiffModal;
