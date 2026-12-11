import React, { useMemo, useState } from 'react';
import { Check, Copy, ExternalLink, GitBranch, GitCommit, Link2, Lock } from 'lucide-react';
import toast from 'react-hot-toast';
import { VscBadge, VscButton, VscCard, VscDialog } from '../ui/vscPrimitives';
import type { ProjectImportSource } from '../../services/projects/projectDatabase';
import {
  buildOpenInGbCoderSnippets,
  DEFAULT_PUBLIC_ORIGIN,
  type OpenInGbCoderLinkMode,
} from '../../services/import/openInGbCoder';

export interface OpenInGbCoderModalProps {
  isOpen: boolean;
  onClose: () => void;
  importSource: ProjectImportSource;
  projectName?: string;
}

export const OpenInGbCoderModal: React.FC<OpenInGbCoderModalProps> = ({
  isOpen,
  onClose,
  importSource,
  projectName,
}) => {
  const hasCommitSha = Boolean(importSource.commitSha?.trim());
  const [linkMode, setLinkMode] = useState<OpenInGbCoderLinkMode>(
    hasCommitSha ? 'latest' : 'latest',
  );
  const [copiedField, setCopiedField] = useState<'url' | 'markdown' | 'html' | null>(null);

  const isPrivateRepo = Boolean(importSource.isPrivate);
  const snippets = useMemo(() => {
    if (isPrivateRepo) return null;
    return buildOpenInGbCoderSnippets({
      repoFullName: importSource.repoFullName,
      repoUrl: importSource.repoUrl,
      ref: importSource.ref,
      commitSha: importSource.commitSha,
      subdirectory: importSource.subdirectory,
      isPrivate: importSource.isPrivate,
      mode: linkMode,
    });
  }, [importSource, linkMode, isPrivateRepo]);

  const copyValue = async (
    field: 'url' | 'markdown' | 'html',
    value: string,
    label: string,
  ) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(field);
      toast.success(`Copied ${label}`);
      window.setTimeout(() => {
        setCopiedField((cur) => (cur === field ? null : cur));
      }, 1800);
    } catch {
      toast.error(`Could not copy ${label} automatically.`);
    }
  };

  return (
    <VscDialog
      isOpen={isOpen}
      onClose={onClose}
      title="Open in GB Coder"
      subtitle={`Generate direct share links and README badges for ${importSource.repoFullName || projectName || 'this repository'}`}
      maxWidthClass="max-w-xl"
      testId="open-in-gbcoder-modal"
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <span className="text-[11px] text-content-muted">
            {snippets ? (
              <>
                Public origin: <code className="font-mono">{snippets.badgeUrl.replace('/badges/open-in-gbcoder.svg', '')}</code>
              </>
            ) : (
              'Private repository workspace (public badges disabled)'
            )}
          </span>
          <VscButton variant="primary" size="sm" onClick={onClose}>
            Done
          </VscButton>
        </div>
      }
    >
      {isPrivateRepo || !snippets ? (
        <VscCard className="p-4 bg-surface-base space-y-2" data-testid="open-in-gbcoder-private-blocked">
          <div className="flex items-center gap-2 text-xs font-semibold text-content-primary">
            <Lock className="h-4 w-4 text-warning shrink-0" aria-hidden />
            <span>Public Badges Disabled for Private Repositories</span>
          </div>
          <p className="text-xs leading-relaxed text-content-secondary">
            This project was imported from a private GitHub repository. Public Open in GB Coder
            links and README badges only work for accessible public repositories and are disabled
            here to avoid exposing inaccessible links.
          </p>
        </VscCard>
      ) : (
      <div className="space-y-4">
        {/* Badge Visual Preview */}
        <VscCard className="p-3 bg-surface-base space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] font-semibold uppercase tracking-wide text-content-secondary">
              README Badge Preview
            </span>
            <div className="flex items-center gap-1.5">
              {importSource.subdirectory && (
                <VscBadge tone="neutral">Path: {importSource.subdirectory}</VscBadge>
              )}
              <VscBadge tone="accent">
                {linkMode === 'pinned' ? 'Pinned Commit' : 'Latest Ref'}
              </VscBadge>
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 rounded-[4px] border border-stroke-subtle bg-surface-canvas px-3 py-2.5">
            <a
              href={snippets.url}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
              title={snippets.url}
            >
              <img
                src="/badges/open-in-gbcoder.svg"
                alt="Open in GB Coder"
                width={174}
                height={28}
                className="block h-[28px] w-[174px]"
              />
            </a>
            <span className="inline-flex items-center gap-1 text-[11px] text-content-muted">
              <ExternalLink className="h-3 w-3" aria-hidden />
              <span>Untrusted until user approves</span>
            </span>
          </div>
        </VscCard>

        {/* Reference Mode Selector (Latest Branch/Tag vs Pinned Commit) */}
        <VscCard className="p-3 bg-surface-base space-y-2">
          <p className="text-[11px] font-semibold uppercase tracking-wide text-content-secondary">
            Target Reference Mode
          </p>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => setLinkMode('latest')}
              data-testid="gbcoder-link-mode-latest"
              className={`flex items-start gap-2 rounded-[4px] border p-2.5 text-left transition-colors ${
                linkMode === 'latest'
                  ? 'border-accent bg-accent-subtle text-content-primary'
                  : 'border-stroke-subtle bg-surface-canvas text-content-secondary hover:bg-surface-hover'
              }`}
            >
              <GitBranch className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" aria-hidden />
              <div className="min-w-0">
                <p className="text-xs font-medium text-content-primary">Latest Branch or Tag</p>
                <p className="truncate text-[11px] text-content-muted">
                  Ref: {importSource.ref || 'default branch'}
                </p>
              </div>
            </button>

            <button
              type="button"
              disabled={!hasCommitSha}
              onClick={() => hasCommitSha && setLinkMode('pinned')}
              data-testid="gbcoder-link-mode-pinned"
              className={`flex items-start gap-2 rounded-[4px] border p-2.5 text-left transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                linkMode === 'pinned'
                  ? 'border-accent bg-accent-subtle text-content-primary'
                  : 'border-stroke-subtle bg-surface-canvas text-content-secondary hover:bg-surface-hover'
              }`}
            >
              <GitCommit className="mt-0.5 h-3.5 w-3.5 shrink-0 text-accent" aria-hidden />
              <div className="min-w-0">
                <p className="text-xs font-medium text-content-primary">Pinned Commit SHA</p>
                <p className="truncate font-mono text-[11px] text-content-muted">
                  {hasCommitSha ? importSource.commitSha?.slice(0, 12) : 'No commit SHA recorded'}
                </p>
              </div>
            </button>
          </div>
        </VscCard>

        {/* Shareable Link & Badge Copy Rows */}
        <div className="space-y-3">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5 text-xs font-medium text-content-primary">
                <Link2 className="h-3.5 w-3.5 text-content-muted" aria-hidden />
                Direct URL
              </span>
              <VscButton
                variant="secondary"
                size="xs"
                onClick={() => void copyValue('url', snippets.url, 'Open in GB Coder Link')}
                data-testid="copy-open-in-gbcoder-link"
                icon={
                  copiedField === 'url' ? (
                    <Check className="h-3 w-3 text-emerald-400" aria-hidden />
                  ) : (
                    <Copy className="h-3 w-3" aria-hidden />
                  )
                }
              >
                Copy Open in GB Coder Link
              </VscButton>
            </div>
            <pre className="overflow-x-auto rounded-[4px] border border-stroke-subtle bg-surface-base p-2 font-mono text-[11px] text-content-secondary">
              {snippets.url}
            </pre>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-content-primary">Markdown Badge</span>
              <VscButton
                variant="secondary"
                size="xs"
                onClick={() => void copyValue('markdown', snippets.markdownBadge, 'Markdown Badge')}
                data-testid="copy-markdown-badge"
                icon={
                  copiedField === 'markdown' ? (
                    <Check className="h-3 w-3 text-emerald-400" aria-hidden />
                  ) : (
                    <Copy className="h-3 w-3" aria-hidden />
                  )
                }
              >
                Copy Markdown Badge
              </VscButton>
            </div>
            <pre className="overflow-x-auto rounded-[4px] border border-stroke-subtle bg-surface-base p-2 font-mono text-[11px] text-content-secondary">
              {snippets.markdownBadge}
            </pre>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-content-primary">HTML Badge</span>
              <VscButton
                variant="secondary"
                size="xs"
                onClick={() => void copyValue('html', snippets.htmlBadge, 'HTML Badge')}
                data-testid="copy-html-badge"
                icon={
                  copiedField === 'html' ? (
                    <Check className="h-3 w-3 text-emerald-400" aria-hidden />
                  ) : (
                    <Copy className="h-3 w-3" aria-hidden />
                  )
                }
              >
                Copy HTML Badge
              </VscButton>
            </div>
            <pre className="overflow-x-auto rounded-[4px] border border-stroke-subtle bg-surface-base p-2 font-mono text-[11px] text-content-secondary">
              {snippets.htmlBadge}
            </pre>
          </div>
        </div>

        <p className="text-[11px] text-content-muted">
          Default origin is <span className="font-mono">{DEFAULT_PUBLIC_ORIGIN}</span> (configurable via <span className="font-mono">VITE_PUBLIC_ORIGIN</span>). Badge links always prompt visitors for explicit execution consent before running scripts.
        </p>
      </div>
      )}
    </VscDialog>
  );
};

export default OpenInGbCoderModal;
