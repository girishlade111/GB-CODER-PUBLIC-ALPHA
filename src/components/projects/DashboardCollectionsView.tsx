import React from 'react';
import { FolderKanban, Folders, Plus } from 'lucide-react';
import { VscBadge, VscButton, VscEmptyState } from '../ui/vscPrimitives';

export interface DashboardCollectionsViewProps {
  onOpenProjects: () => void;
  onCreateNew: () => void;
}

export const DashboardCollectionsView: React.FC<DashboardCollectionsViewProps> = ({
  onOpenProjects,
  onCreateNew,
}) => (
  <div className="mx-auto w-full max-w-5xl px-4 py-6 sm:px-6" data-testid="collections-view">
    <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
      <div>
        <div className="flex items-center gap-2">
          <h1 className="text-lg font-semibold text-content-primary">Collections</h1>
          <VscBadge tone="accent">Phase 07</VscBadge>
        </div>
        <p className="mt-1 text-xs text-content-secondary">
          Group related workspaces, starters, and demos into sharable project sets.
        </p>
      </div>
    </div>

    <VscEmptyState
      testId="collections-phase07-boundary"
      icon={<Folders className="h-5 w-5" aria-hidden />}
      title="Collections arrive in Phase 07"
      description="Navigation boundaries are ready. Collections will let you organize local and cloud projects into grouped workspaces without changing where your files live."
      action={
        <>
          <VscButton
            variant="primary"
            size="sm"
            onClick={onOpenProjects}
            icon={<FolderKanban className="h-3.5 w-3.5" aria-hidden />}
          >
            Browse Projects
          </VscButton>
          <VscButton
            variant="secondary"
            size="sm"
            onClick={onCreateNew}
            icon={<Plus className="h-3.5 w-3.5" aria-hidden />}
          >
            New Project
          </VscButton>
        </>
      }
    />
  </div>
);

export default DashboardCollectionsView;
