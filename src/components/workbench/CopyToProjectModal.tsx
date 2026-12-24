import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { AlertTriangle, Copy, Loader2, X } from 'lucide-react';
import { VscSelect } from '../ui/vscPrimitives';
import type { ProjectFile } from '../../types/files';
import { normalizeWorkspaceRelativePath } from '../../utils/workspacePath';
import { readProjectFiles } from '../../services/projects/projectDatabase';
import {
  copyFileAcrossProjects,
  suggestAlternateCopyPath,
  type CrossProjectCopyResult,
} from '../../services/workspace/crossProjectFileCopyService';

export interface CopyToProjectModalProps {
  isOpen: boolean;
  sourceProjectId: string;
  sourceProjectName: string;
  sourcePath: string;
  workingSourceFile: ProjectFile | null;
  isSourceDirty: boolean;
  destinationOptions: Array<{ id: string; name: string }>;
  onClose: () => void;
  onCopied: (result: CrossProjectCopyResult) => void;
}

export const CopyToProjectModal: React.FC<CopyToProjectModalProps> = ({
  isOpen,
  sourceProjectId,
  sourceProjectName,
  sourcePath,
  workingSourceFile,
  isSourceDirty,
  destinationOptions,
  onClose,
  onCopied,
}) => {
  const [destProjectId, setDestProjectId] = useState<string>('');
  const [destPath, setDestPath] = useState<string>(sourcePath);
  const [sourceVersion, setSourceVersion] = useState<'working' | 'saved'>('working');
  const [destFiles, setDestFiles] = useState<ProjectFile[]>([]);
  const [expectedSourceContent, setExpectedSourceContent] = useState<string | undefined>(undefined);
  const [allowOverwrite, setAllowOverwrite] = useState(false);
  const [isCopying, setIsCopying] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setDestProjectId(destinationOptions[0]?.id ?? '');
    setDestPath(sourcePath);
    setSourceVersion('working');
    setAllowOverwrite(false);
    setError(null);
    setExpectedSourceContent(workingSourceFile?.content);
  }, [isOpen, sourcePath, destinationOptions, workingSourceFile]);

  useEffect(() => {
    if (!isOpen || !destProjectId) {
      setDestFiles([]);
      return;
    }
    let cancelled = false;
    void readProjectFiles(destProjectId).then((files) => {
      if (!cancelled) setDestFiles(files);
    });
    return () => {
      cancelled = true;
    };
  }, [isOpen, destProjectId]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !isCopying) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey, true);
    return () => window.removeEventListener('keydown', handleKey, true);
  }, [isOpen, isCopying, onClose]);

  if (!isOpen) return null;

  const cleanDestPath = normalizeWorkspaceRelativePath(destPath);
  const existingDest = cleanDestPath
    ? destFiles.find((f) => normalizeWorkspaceRelativePath(f.path) === cleanDestPath)
    : undefined;
  const hasConflict = Boolean(existingDest);
  const fileEncoding = workingSourceFile?.encoding === 'base64' ? 'Binary (base64)' : 'Text (UTF-8)';

  const handleUseAlternate = () => {
    const suggested = suggestAlternateCopyPath(
      cleanDestPath ?? sourcePath,
      destFiles.map((f) => normalizeWorkspaceRelativePath(f.path) ?? f.path),
    );
    setDestPath(suggested);
    setAllowOverwrite(false);
    setError(null);
  };

  const handleConfirmCopy = async () => {
    setError(null);
    if (!destProjectId) {
      setError('Select a destination open project.');
      return;
    }
    if (!cleanDestPath) {
      setError('Destination path must be a safe workspace-relative path.');
      return;
    }
    if (hasConflict && !allowOverwrite) {
      setError('Destination file already exists. Use an alternate filename or approve overwrite.');
      return;
    }
    setIsCopying(true);
    try {
      const result = await copyFileAcrossProjects({
        sourceProjectId,
        sourcePath,
        destinationProjectId: destProjectId,
        destinationPath: cleanDestPath,
        sourceVersion,
        workingSourceFile,
        allowOverwrite,
        expectedSourceContent: sourceVersion === 'working' ? expectedSourceContent : undefined,
        expectedDestinationExisted: hasConflict,
        expectedDestinationContent: existingDest?.content,
      });
      if (!result.ok) {
        setError(result.error ?? 'Failed to copy file.');
        return;
      }
      onCopied(result);
      onClose();
    } finally {
      setIsCopying(false);
    }
  };

  const content = (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="copy-to-project-title"
      data-testid="copy-to-project-modal"
      className="fixed inset-0 z-[100000] flex items-center justify-center bg-black/65 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget && !isCopying) onClose();
      }}
    >
      <div className="w-full max-w-lg rounded-[6px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-menu-background,#252526)] p-4 text-xs text-[var(--vscode-editor-foreground,#e5e5e5)] shadow-2xl space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Copy className="h-4 w-4 text-[var(--vscode-button-background,#0078d4)]" />
            <h2 id="copy-to-project-title" className="text-sm font-semibold">
              Copy File to Open Project
            </h2>
          </div>
          <button
            type="button"
            disabled={isCopying}
            onClick={onClose}
            aria-label="Close copy dialog"
            className="rounded-[2px] p-1 text-[var(--vscode-tab-inactiveForeground,#999999)] hover:bg-white/10 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="rounded-[4px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] p-2.5 text-[11px] space-y-1">
          <div>
            <span className="opacity-70">Source project:</span> {sourceProjectName}
          </div>
          <div>
            <span className="opacity-70">Source path:</span> <code>{sourcePath}</code>
          </div>
          <div>
            <span className="opacity-70">Type:</span> {fileEncoding}
          </div>
        </div>

        {destinationOptions.length === 0 ? (
          <div className="rounded-[4px] border border-amber-500/40 bg-amber-950/40 p-2.5 text-[11px] text-amber-200">
            Open another project tab first to copy files across projects.
          </div>
        ) : (
          <>
            <div className="flex flex-col gap-1">
              <VscSelect
                label="Destination Project"
                ariaLabel="Destination Project"
                testId="copy-dest-project-select"
                value={destProjectId}
                onChange={(val) => {
                  setDestProjectId(val);
                  setAllowOverwrite(false);
                  setError(null);
                }}
                options={destinationOptions.map((opt) => ({ value: opt.id, label: opt.name }))}
              />
            </div>

            <div className="flex flex-col gap-1">
              <label htmlFor="copy-dest-path" className="text-[11px] font-medium text-[var(--vscode-tab-inactiveForeground,#cccccc)]">
                Destination Path
              </label>
              <input
                id="copy-dest-path"
                type="text"
                value={destPath}
                onChange={(e) => {
                  setDestPath(e.target.value);
                  setAllowOverwrite(false);
                  setError(null);
                }}
                data-testid="copy-dest-path-input"
                className="rounded-[2px] border border-[var(--vscode-input-border,#3c3c3c)] bg-[var(--vscode-input-background,#1f1f1f)] px-2.5 py-1.5 text-xs text-[var(--vscode-input-foreground,#ffffff)] focus:border-[var(--vscode-focusBorder,#0078d4)] focus:outline-none"
              />
            </div>

            {isSourceDirty && (
              <div className="space-y-1.5 rounded-[4px] border border-amber-500/40 bg-amber-950/35 p-2.5 text-[11px]">
                <div className="font-medium text-amber-200">Source file has unsaved changes:</div>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="radio"
                    name="copy-source-version"
                    checked={sourceVersion === 'working'}
                    onChange={() => setSourceVersion('working')}
                    data-testid="copy-source-working"
                  />
                  <span>Current working content (unsaved)</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="radio"
                    name="copy-source-version"
                    checked={sourceVersion === 'saved'}
                    onChange={() => setSourceVersion('saved')}
                    data-testid="copy-source-saved"
                  />
                  <span>Last saved content in IndexedDB</span>
                </label>
              </div>
            )}

            {hasConflict && (
              <div
                className="space-y-2 rounded-[4px] border border-amber-500/50 bg-amber-950/50 p-2.5 text-[11px] text-amber-200"
                data-testid="copy-conflict-warning"
              >
                <div className="flex items-center gap-1.5 font-medium">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  <span>Destination file already exists.</span>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleUseAlternate}
                    data-testid="copy-use-alternate-btn"
                    className="rounded-[2px] border border-amber-400/50 bg-black/30 px-2 py-1 text-[11px] hover:bg-black/50"
                  >
                    Use Alternate Name
                  </button>
                  <label className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={allowOverwrite}
                      onChange={(e) => setAllowOverwrite(e.target.checked)}
                      data-testid="copy-allow-overwrite-checkbox"
                    />
                    <span>Overwrite (creates recovery checkpoint)</span>
                  </label>
                </div>
              </div>
            )}
          </>
        )}

        {error && (
          <div
            role="alert"
            data-testid="copy-error-banner"
            className="rounded-[4px] border border-red-500/50 bg-red-950/60 px-3 py-2 text-[11px] text-red-200"
          >
            {error}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          <button
            type="button"
            disabled={isCopying}
            onClick={onClose}
            data-testid="copy-cancel-btn"
            className="rounded-[3px] border border-[var(--vscode-panel-border,#3c3c3c)] px-3 py-1.5 text-xs hover:bg-white/10"
          >
            Cancel
          </button>
          <button
            type="button"
            disabled={isCopying || destinationOptions.length === 0 || (hasConflict && !allowOverwrite)}
            onClick={() => void handleConfirmCopy()}
            data-testid="copy-confirm-btn"
            className="flex items-center gap-1.5 rounded-[3px] bg-[var(--vscode-button-background,#0078d4)] px-3 py-1.5 text-xs font-medium text-[var(--vscode-button-foreground,#ffffff)] hover:bg-[var(--vscode-button-hoverBackground,#1a88e0)] disabled:opacity-50"
          >
            {isCopying ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Copy className="h-3.5 w-3.5" />}
            <span>{hasConflict ? 'Overwrite & Copy' : 'Copy File'}</span>
          </button>
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
};

export default CopyToProjectModal;
