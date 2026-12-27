import React from 'react';
import { Archive, Database, FlaskConical, LogOut, Save } from 'lucide-react';
import { VscBadge, VscButton } from '../ui/vscPrimitives';

export interface GuestSessionBannerProps {
  sessionName: string;
  fileCount: number;
  dirtyCount: number;
  lastSavedAt: number | null;
  onSaveAsProject: () => void;
  onExportZip: () => void;
  onOpenStorageLab?: () => void;
  onEndSession: () => void;
}

export const GuestSessionBanner: React.FC<GuestSessionBannerProps> = ({
  sessionName,
  fileCount,
  dirtyCount,
  lastSavedAt,
  onSaveAsProject,
  onExportZip,
  onOpenStorageLab,
  onEndSession,
}) => {
  const savedLabel = lastSavedAt
    ? `Memory saved ${new Date(lastSavedAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`
    : 'In-memory only';

  return (
    <div
      role="region"
      aria-label="Disposable guest session status"
      data-testid="guest-session-banner"
      className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-stroke-strong bg-surface-raised px-3 py-1.5 text-xs text-content-primary"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <FlaskConical className="h-3.5 w-3.5 shrink-0 text-accent" aria-hidden="true" />
        <VscBadge tone="warning">Guest Session</VscBadge>
        <span className="truncate font-medium text-content-primary" data-testid="guest-session-name">
          {sessionName}
        </span>
        <span className="hidden text-content-secondary sm:inline">
          Temporary in-memory workspace ({fileCount} {fileCount === 1 ? 'file' : 'files'}). Reload discards changes.
        </span>
        <span className="text-content-muted" data-testid="guest-save-status">
          {dirtyCount > 0 ? `${dirtyCount} unsaved in session` : savedLabel}
        </span>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <VscButton
          variant="primary"
          size="sm"
          onClick={onSaveAsProject}
          data-testid="guest-save-as-project-btn"
          icon={<Save className="h-3.5 w-3.5" aria-hidden="true" />}
        >
          Save as New Project
        </VscButton>
        <VscButton
          variant="secondary"
          size="sm"
          onClick={onExportZip}
          data-testid="guest-export-zip-btn"
          icon={<Archive className="h-3.5 w-3.5" aria-hidden="true" />}
        >
          Export ZIP
        </VscButton>
        {onOpenStorageLab && (
          <VscButton
            variant="ghost"
            size="sm"
            onClick={onOpenStorageLab}
            data-testid="guest-open-storage-lab-btn"
            icon={<Database className="h-3.5 w-3.5" aria-hidden="true" />}
          >
            Storage Lab
          </VscButton>
        )}
        <VscButton
          variant="danger"
          size="sm"
          onClick={onEndSession}
          data-testid="guest-end-session-btn"
          icon={<LogOut className="h-3.5 w-3.5" aria-hidden="true" />}
        >
          End Session
        </VscButton>
      </div>
    </div>
  );
};

export default GuestSessionBanner;
