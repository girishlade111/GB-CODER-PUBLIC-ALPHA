import React, { useState, useMemo } from 'react';
import { createPortal } from 'react-dom';
import { X, Search, Clock, Save, Download, Trash2, Edit2, RotateCcw, Eye, Database } from 'lucide-react';
import { useSnapshots } from '../hooks/useSnapshots';
import { Snapshot } from '../services/snapshotService';
import { VscSelect } from './ui/vscPrimitives';

interface SnapshotManagerModalProps {
  isOpen: boolean;
  onClose: () => void;
  onRestore: (snapshot: Snapshot) => void;
  onPreview: (snapshot: Snapshot) => void;
}

const SnapshotManagerModal: React.FC<SnapshotManagerModalProps> = ({
  isOpen,
  onClose,
  onRestore,
  onPreview
}) => {
  const { snapshots, deleteSnapshot, renameSnapshot, exportProject } = useSnapshots();

  const [searchQuery, setSearchQuery] = useState('');
  const [sortBy, setSortBy] = useState<'newest' | 'oldest' | 'name'>('newest');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');

  const filteredAndSortedSnapshots = useMemo(() => {
    const result = snapshots.filter(s => 
      s.name.toLowerCase().includes(searchQuery.toLowerCase())
    );

    result.sort((a, b) => {
      if (sortBy === 'newest') {
        return new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime();
      }
      if (sortBy === 'oldest') {
        return new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime();
      }
      if (sortBy === 'name') {
        return a.name.localeCompare(b.name);
      }
      return 0;
    });

    return result;
  }, [snapshots, searchQuery, sortBy]);

  const handleRename = (id: string, currentName: string) => {
    setEditingId(id);
    setEditName(currentName);
  };

  const saveRename = (id: string) => {
    if (editName.trim()) {
      renameSnapshot(id, editName.trim());
    }
    setEditingId(null);
  };

  const handleExport = (snapshot: Snapshot) => {
    const data = exportProject(snapshot.projectState);
    const blob = new Blob([data], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${snapshot.name.replace(/[^a-z0-9]/gi, '_').toLowerCase()}.gbcoder`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  if (!isOpen) return null;

  const content = (
    <div className="fixed inset-0 z-[99999] flex items-center justify-center p-4 bg-black/60 backdrop-blur-xs select-none animate-in fade-in duration-100">
      <div className="w-full max-w-4xl h-[80vh] flex flex-col rounded-[6px] shadow-[var(--vscode-shadow-dialog)] border border-stroke-subtle bg-surface-raised">
        {/* Header */}
        <div className="flex items-center justify-between p-4 border-b border-stroke-subtle bg-surface-base">
          <div className="flex items-center gap-3">
            <div className="p-2 rounded-[4px] bg-accent-subtle">
              <Database className="w-5 h-5 text-accent" />
            </div>
            <div>
              <h2 className="font-sans text-xl font-medium text-content-primary">
                Snapshot Manager
              </h2>
              <p className="text-sm text-content-muted">
                {snapshots.length} / 50 snapshots used
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="p-2 rounded-[4px] transition-colors hover:bg-surface-hover text-content-muted hover:text-content-primary"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Toolbar */}
        <div className="p-4 flex flex-wrap items-center gap-3 border-b border-stroke-subtle">
          <div className="flex-1 min-w-[200px] flex items-center gap-2 px-3 py-1.5 rounded-[2px] border bg-[var(--vscode-input-background)] border-stroke-subtle">
            <Search className="w-4 h-4 text-content-muted" />
            <input
              type="text"
              placeholder="Search snapshots..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="flex-1 bg-transparent border-none outline-none text-sm text-content-primary placeholder:text-content-muted"
            />
          </div>

          <div className="w-44">
            <VscSelect
              value={sortBy}
              onChange={(val) => setSortBy(val as typeof sortBy)}
              ariaLabel="Sort snapshots"
              testId="snapshot-sort-select"
              options={[
                { value: 'newest', label: 'Newest First' },
                { value: 'oldest', label: 'Oldest First' },
                { value: 'name', label: 'Name A-Z' },
              ]}
            />
          </div>
        </div>

        {/* List */}
        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {filteredAndSortedSnapshots.length === 0 ? (
            <div className="text-center py-12 text-content-muted">
              <Database className="w-12 h-12 mx-auto mb-3 opacity-20" />
              <p>No snapshots found</p>
            </div>
          ) : (
            filteredAndSortedSnapshots.map(snapshot => (
              <div
                key={snapshot.id}
                className="group flex items-center justify-between p-4 rounded-[4px] border border-stroke-subtle hover:border-stroke-strong bg-surface-base transition-colors"
              >
                <div className="flex items-center gap-4">
                  <div className={`p-2 rounded-[4px] ${
                    snapshot.isAuto
                      ? 'bg-warning/15 text-warning'
                      : 'bg-accent-subtle text-accent'
                  }`}>
                    {snapshot.isAuto ? <Clock className="w-5 h-5" /> : <Save className="w-5 h-5" />}
                  </div>

                  <div>
                    {editingId === snapshot.id ? (
                      <input
                        autoFocus
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        onBlur={() => saveRename(snapshot.id)}
                        onKeyDown={(e) => e.key === 'Enter' && saveRename(snapshot.id)}
                        className="text-base font-semibold px-2 py-0.5 rounded-[2px] border border-accent bg-[var(--vscode-input-background)] text-content-primary outline-none"
                      />
                    ) : (
                      <h3 className="text-base font-semibold flex items-center gap-2 text-content-primary">
                        {snapshot.name}
                        <button
                          onClick={() => handleRename(snapshot.id, snapshot.name)}
                          className="opacity-0 group-hover:opacity-100 p-1 rounded-[2px] hover:bg-surface-hover text-content-muted transition-all"
                        >
                          <Edit2 className="w-3 h-3" />
                        </button>
                      </h3>
                    )}

                    <div className="flex items-center gap-4 mt-1 text-xs text-content-muted">
                      <span>{new Date(snapshot.timestamp).toLocaleString()}</span>
                      <span>|</span>
                      <span>{snapshot.projectState.project.projectType}</span>
                      <span>|</span>
                      <span>{snapshot.projectState.project.files.length} files</span>
                    </div>
                  </div>
                </div>

                <div className="flex items-center gap-2 opacity-80 sm:opacity-0 group-hover:opacity-100 transition-opacity">
                  <button
                    onClick={() => onPreview(snapshot)}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-[4px] border border-stroke-subtle text-xs font-medium bg-surface-raised hover:bg-surface-hover text-content-primary transition-colors"
                  >
                    <Eye className="w-4 h-4" />
                    Preview
                  </button>

                  <button
                    onClick={() => onRestore(snapshot)}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-[4px] text-xs font-medium bg-accent-subtle hover:bg-accent hover:text-accent-fg text-accent transition-colors"
                  >
                    <RotateCcw className="w-4 h-4" />
                    Restore
                  </button>

                  <div className="w-px h-6 mx-1 bg-stroke-subtle" />

                  <button
                    onClick={() => handleExport(snapshot)}
                    className="p-1.5 rounded-[4px] transition-colors hover:bg-surface-hover text-content-muted hover:text-content-primary"
                    title="Export"
                  >
                    <Download className="w-4 h-4" />
                  </button>

                  <button
                    onClick={() => deleteSnapshot(snapshot.id)}
                    className="p-1.5 rounded-[4px] transition-colors hover:bg-danger/15 text-content-muted hover:text-danger"
                    title="Delete"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(content, document.body) : content;
};

export default SnapshotManagerModal;
