import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { Eye, EyeOff, KeyRound, Plus, Shield, Trash2, X } from 'lucide-react';
import toast from 'react-hot-toast';
import {
  clearProjectEnv,
  deleteProjectEnvVar,
  getProjectEnvVar,
  isValidEnvVarName,
  listProjectEnvKeys,
  setProjectEnvVar,
  type ProjectEnvEntrySummary,
} from '../../services/workspace/projectEnvironmentStore';
import {
  clearProjectCredentials,
  describeProjectCredential,
  forgetProjectCredential,
  listProjectCredentialIds,
  saveProjectCredential,
  type CredentialRecord,
} from '../../services/credentialStore';

export interface ProjectEnvCredentialsModalProps {
  isOpen: boolean;
  projectId: string;
  projectName: string;
  onClose: () => void;
}

export const ProjectEnvCredentialsModal: React.FC<ProjectEnvCredentialsModalProps> = ({
  isOpen,
  projectId,
  projectName,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<'env' | 'credentials'>('env');

  // Environment variable editor state
  const [envEntries, setEnvEntries] = useState<ProjectEnvEntrySummary[]>([]);
  const [revealedEnvKeys, setRevealedEnvKeys] = useState<Set<string>>(new Set());
  const [newEnvKey, setNewEnvKey] = useState('');
  const [newEnvValue, setNewEnvValue] = useState('');
  const [envError, setEnvError] = useState<string | null>(null);
  const [confirmClearEnv, setConfirmClearEnv] = useState(false);

  // Project credential editor state
  const [credRows, setCredRows] = useState<Array<{ id: string; meta: CredentialRecord | null }>>([]);
  const [newCredId, setNewCredId] = useState('');
  const [newCredValue, setNewCredValue] = useState('');
  const [rememberCred, setRememberCred] = useState(false);
  const [credError, setCredError] = useState<string | null>(null);
  const [confirmClearCreds, setConfirmClearCreds] = useState(false);

  const refreshData = useCallback(() => {
    if (!projectId) return;
    setEnvEntries(listProjectEnvKeys(projectId));
    const ids = listProjectCredentialIds(projectId);
    setCredRows(ids.map((id) => ({ id, meta: describeProjectCredential(projectId, id) })));
  }, [projectId]);

  useEffect(() => {
    if (isOpen) {
      setRevealedEnvKeys(new Set());
      setEnvError(null);
      setCredError(null);
      setConfirmClearEnv(false);
      setConfirmClearCreds(false);
      refreshData();
    }
  }, [isOpen, projectId, refreshData]);

  useEffect(() => {
    if (!isOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKey, true);
    return () => window.removeEventListener('keydown', handleKey, true);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const handleAddEnv = () => {
    setEnvError(null);
    const trimmedKey = newEnvKey.trim();
    if (!isValidEnvVarName(trimmedKey)) {
      setEnvError('Variable name must match ^[A-Za-z_][A-Za-z0-9_]*$.');
      return;
    }
    try {
      setProjectEnvVar(projectId, trimmedKey, newEnvValue);
      setNewEnvKey('');
      setNewEnvValue('');
      refreshData();
      toast.success(`Updated ${trimmedKey} for ${projectName}. Restart runtime to apply.`);
    } catch (err) {
      setEnvError(err instanceof Error ? err.message : 'Failed to set environment variable.');
    }
  };

  const handleAddCredential = async () => {
    setCredError(null);
    const cid = newCredId.trim();
    if (!cid || !/^[A-Za-z0-9_.-]+$/.test(cid)) {
      setCredError('Credential ID must contain only letters, digits, "_", ".", or "-".');
      return;
    }
    if (!newCredValue) {
      setCredError('Enter a credential value.');
      return;
    }
    await saveProjectCredential(projectId, cid, newCredValue, rememberCred);
    setNewCredId('');
    setNewCredValue('');
    refreshData();
    toast.success(`Saved project credential "${cid}" for ${projectName}.`);
  };

  const content = (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="project-env-creds-title"
      data-testid="project-env-creds-modal"
      className="fixed inset-0 z-[100000] flex items-center justify-center bg-black/65 p-4"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-[6px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-menu-background,#252526)] text-xs text-[var(--vscode-editor-foreground,#e5e5e5)] shadow-2xl">
        <div className="flex h-10 shrink-0 items-center justify-between border-b border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] px-4">
          <div className="flex items-center gap-2 min-w-0">
            <KeyRound className="h-4 w-4 shrink-0 text-[var(--vscode-button-background,#0078d4)]" />
            <h2 id="project-env-creds-title" className="truncate text-xs font-semibold">
              Project Settings: {projectName}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close project environment and credentials dialog"
            data-testid="env-creds-close-btn"
            className="rounded-[2px] p-1 text-[var(--vscode-tab-inactiveForeground,#999999)] hover:bg-white/10 hover:text-white"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="flex border-b border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] px-4 gap-2">
          <button
            type="button"
            onClick={() => setActiveTab('env')}
            data-testid="env-creds-tab-env"
            className={`px-3 py-2 text-[11px] font-medium border-b-2 transition-colors ${
              activeTab === 'env'
                ? 'border-[var(--vscode-focusBorder,#0078d4)] text-white'
                : 'border-transparent text-[var(--vscode-tab-inactiveForeground,#999999)] hover:text-white'
            }`}
          >
            Environment Variables ({envEntries.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('credentials')}
            data-testid="env-creds-tab-creds"
            className={`px-3 py-2 text-[11px] font-medium border-b-2 transition-colors ${
              activeTab === 'credentials'
                ? 'border-[var(--vscode-focusBorder,#0078d4)] text-white'
                : 'border-transparent text-[var(--vscode-tab-inactiveForeground,#999999)] hover:text-white'
            }`}
          >
            Project Credentials ({credRows.length})
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {activeTab === 'env' ? (
            <>
              <div className="flex items-start gap-2 rounded-[4px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] p-2.5 text-[11px] text-[var(--vscode-tab-inactiveForeground,#cccccc)]">
                <Shield className="h-3.5 w-3.5 shrink-0 mt-0.5 text-sky-400" />
                <span>
                  Session-only memory scoped strictly to <strong>{projectName}</strong>. Never written to workspace layout metadata, search indexes, or AI context. Restart any running runtime to apply changes.
                </span>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_auto]">
                <input
                  type="text"
                  placeholder="VAR_NAME"
                  value={newEnvKey}
                  onChange={(e) => setNewEnvKey(e.target.value)}
                  data-testid="env-new-key-input"
                  className="rounded-[2px] border border-[var(--vscode-input-border,#3c3c3c)] bg-[var(--vscode-input-background,#1f1f1f)] px-2.5 py-1.5 text-xs focus:border-[var(--vscode-focusBorder,#0078d4)] focus:outline-none"
                />
                <input
                  type="password"
                  placeholder="Value"
                  value={newEnvValue}
                  onChange={(e) => setNewEnvValue(e.target.value)}
                  data-testid="env-new-value-input"
                  className="rounded-[2px] border border-[var(--vscode-input-border,#3c3c3c)] bg-[var(--vscode-input-background,#1f1f1f)] px-2.5 py-1.5 text-xs focus:border-[var(--vscode-focusBorder,#0078d4)] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleAddEnv}
                  data-testid="env-add-btn"
                  className="flex items-center justify-center gap-1 rounded-[3px] bg-[var(--vscode-button-background,#0078d4)] px-3 py-1.5 text-xs font-medium text-white hover:bg-[var(--vscode-button-hoverBackground,#1a88e0)]"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Save</span>
                </button>
              </div>

              {envError && (
                <div role="alert" className="rounded-[4px] border border-red-500/50 bg-red-950/60 px-3 py-1.5 text-[11px] text-red-200">
                  {envError}
                </div>
              )}

              <div className="space-y-1.5" data-testid="env-entries-list">
                {envEntries.length === 0 ? (
                  <div className="rounded-[4px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] p-3 text-[11px] text-[var(--vscode-tab-inactiveForeground,#999999)]">
                    No project environment variables configured.
                  </div>
                ) : (
                  envEntries.map((entry) => {
                    const isRevealed = revealedEnvKeys.has(entry.key);
                    const val = isRevealed ? (getProjectEnvVar(projectId, entry.key) ?? '') : '••••••••';
                    return (
                      <div
                        key={entry.key}
                        data-testid={`env-row-${entry.key}`}
                        className="flex items-center justify-between gap-2 rounded-[4px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] px-3 py-2 text-[11px]"
                      >
                        <div className="min-w-0 flex-1 flex items-center gap-2">
                          <code className="font-semibold text-white">{entry.key}</code>
                          <span className="truncate font-mono opacity-75">{val}</span>
                          <span className="shrink-0 rounded-[2px] border border-[var(--vscode-panel-border,#3c3c3c)] px-1 text-[10px] opacity-70">
                            Session-only
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setRevealedEnvKeys((prev) => {
                                const next = new Set(prev);
                                if (next.has(entry.key)) next.delete(entry.key);
                                else next.add(entry.key);
                                return next;
                              });
                            }}
                            aria-label={isRevealed ? `Hide ${entry.key}` : `Reveal ${entry.key}`}
                            className="rounded-[2px] p-1 hover:bg-white/10"
                          >
                            {isRevealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              deleteProjectEnvVar(projectId, entry.key);
                              refreshData();
                            }}
                            aria-label={`Remove ${entry.key}`}
                            className="rounded-[2px] p-1 text-red-300 hover:bg-red-900/40"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>

              {envEntries.length > 0 && (
                <div className="flex justify-end">
                  {!confirmClearEnv ? (
                    <button
                      type="button"
                      onClick={() => setConfirmClearEnv(true)}
                      className="rounded-[3px] border border-red-500/40 px-2.5 py-1 text-[11px] text-red-200 hover:bg-red-900/40"
                    >
                      Clear Project Env Vars
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        clearProjectEnv(projectId);
                        setConfirmClearEnv(false);
                        refreshData();
                        toast.success(`Cleared environment variables for ${projectName}.`);
                      }}
                      className="rounded-[3px] border border-red-500/70 bg-red-700 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-red-600"
                    >
                      Confirm Clear Env Vars
                    </button>
                  )}
                </div>
              )}
            </>
          ) : (
            <>
              <div className="flex items-start gap-2 rounded-[4px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] p-2.5 text-[11px] text-[var(--vscode-tab-inactiveForeground,#cccccc)]">
                <Shield className="h-3.5 w-3.5 shrink-0 mt-0.5 text-emerald-400" />
                <span>
                  Project credentials are strictly isolated to <strong>{projectName}</strong> with zero fallback to global or other-project credentials. Separate from user-global AI provider keys.
                </span>
              </div>

              <div className="space-y-2">
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-[1fr_1fr_auto]">
                  <input
                    type="text"
                    placeholder="credential-id"
                    value={newCredId}
                    onChange={(e) => setNewCredId(e.target.value)}
                    data-testid="cred-new-id-input"
                    className="rounded-[2px] border border-[var(--vscode-input-border,#3c3c3c)] bg-[var(--vscode-input-background,#1f1f1f)] px-2.5 py-1.5 text-xs focus:border-[var(--vscode-focusBorder,#0078d4)] focus:outline-none"
                  />
                  <input
                    type="password"
                    placeholder="Secret value (hidden)"
                    value={newCredValue}
                    onChange={(e) => setNewCredValue(e.target.value)}
                    data-testid="cred-new-value-input"
                    className="rounded-[2px] border border-[var(--vscode-input-border,#3c3c3c)] bg-[var(--vscode-input-background,#1f1f1f)] px-2.5 py-1.5 text-xs focus:border-[var(--vscode-focusBorder,#0078d4)] focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => void handleAddCredential()}
                    data-testid="cred-add-btn"
                    className="flex items-center justify-center gap-1 rounded-[3px] bg-[var(--vscode-button-background,#0078d4)] px-3 py-1.5 text-xs font-medium text-white hover:bg-[var(--vscode-button-hoverBackground,#1a88e0)]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>Save</span>
                  </button>
                </div>
                <label className="flex items-center gap-2 text-[11px] text-[var(--vscode-tab-inactiveForeground,#cccccc)] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={rememberCred}
                    onChange={(e) => setRememberCred(e.target.checked)}
                    data-testid="cred-remember-checkbox"
                  />
                  <span>Remember on this device (AES-GCM encrypted ciphertext; default is session-only memory)</span>
                </label>
              </div>

              {credError && (
                <div role="alert" className="rounded-[4px] border border-red-500/50 bg-red-950/60 px-3 py-1.5 text-[11px] text-red-200">
                  {credError}
                </div>
              )}

              <div className="space-y-1.5" data-testid="cred-entries-list">
                {credRows.length === 0 ? (
                  <div className="rounded-[4px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] p-3 text-[11px] text-[var(--vscode-tab-inactiveForeground,#999999)]">
                    No project credentials saved for {projectName}.
                  </div>
                ) : (
                  credRows.map(({ id, meta }) => (
                    <div
                      key={id}
                      data-testid={`cred-row-${id}`}
                      className="flex items-center justify-between gap-2 rounded-[4px] border border-[var(--vscode-panel-border,#3c3c3c)] bg-[var(--vscode-editor-background,#1f1f1f)] px-3 py-2 text-[11px]"
                    >
                      <div className="min-w-0 flex-1 flex items-center gap-2">
                        <code className="font-semibold text-white">{id}</code>
                        <span className="font-mono opacity-65">••••••••</span>
                        <span className="shrink-0 rounded-[2px] border border-[var(--vscode-panel-border,#3c3c3c)] px-1 text-[10px] opacity-75">
                          {meta?.sessionOnly === false ? 'Encrypted on device' : 'Session-only'}
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          forgetProjectCredential(projectId, id);
                          refreshData();
                        }}
                        aria-label={`Remove credential ${id}`}
                        data-testid={`cred-remove-${id}`}
                        className="rounded-[2px] p-1 text-red-300 hover:bg-red-900/40"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))
                )}
              </div>

              {credRows.length > 0 && (
                <div className="flex justify-end">
                  {!confirmClearCreds ? (
                    <button
                      type="button"
                      onClick={() => setConfirmClearCreds(true)}
                      className="rounded-[3px] border border-red-500/40 px-2.5 py-1 text-[11px] text-red-200 hover:bg-red-900/40"
                    >
                      Clear Project Credentials
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        clearProjectCredentials(projectId);
                        setConfirmClearCreds(false);
                        refreshData();
                        toast.success(`Cleared credentials for ${projectName}.`);
                      }}
                      className="rounded-[3px] border border-red-500/70 bg-red-700 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-red-600"
                    >
                      Confirm Clear Credentials
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
};

export default ProjectEnvCredentialsModal;
