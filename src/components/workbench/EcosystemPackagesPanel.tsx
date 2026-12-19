import React, { useMemo, useState } from 'react';
import {
  FRAMEWORK_COMPATIBILITY_EVALUATION,
  defaultUnifiedPackageManager,
  type PackageEcosystemId,
} from '../../services/orchestration/packageManager';

const ECOSYSTEM_FILTERS: ReadonlyArray<{ id: 'all' | PackageEcosystemId; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'pyodide', label: 'Pyodide' },
  { id: 'webr', label: 'webR' },
  { id: 'composer', label: 'Composer' },
  { id: 'rubygems', label: 'RubyGems' },
  { id: 'wasmer', label: 'Wasmer' },
];

export const EcosystemPackagesPanel: React.FC = () => {
  const [expanded, setExpanded] = useState(false);
  const [tab, setTab] = useState<'packages' | 'frameworks'>('packages');
  const [ecosystem, setEcosystem] = useState<'all' | PackageEcosystemId>('all');
  const [query, setQuery] = useState('');
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [versionTick, setVersionTick] = useState(0);

  const catalog = useMemo(
    () => defaultUnifiedPackageManager.search(query, ecosystem === 'all' ? undefined : ecosystem),
    [query, ecosystem],
  );

  const installedKeys = useMemo(() => {
    void versionTick;
    return new Set(defaultUnifiedPackageManager.listInstalled().map((p) => `${p.ecosystem}:${p.name}`));
  }, [versionTick]);

  const cacheInfo = useMemo(() => {
    void versionTick;
    return defaultUnifiedPackageManager.getOfflineCacheInfo();
  }, [versionTick]);

  const handleAction = async (
    action: 'install' | 'update' | 'remove',
    eco: PackageEcosystemId,
    name: string,
  ) => {
    const key = `${eco}:${name}`;
    setBusyKey(key);
    setStatusMessage(null);
    try {
      if (action === 'remove') {
        const res = defaultUnifiedPackageManager.remove(eco, name);
        setStatusMessage(res.message);
      } else if (action === 'update') {
        const res = await defaultUnifiedPackageManager.update(eco, name, (msg) => setStatusMessage(msg));
        setStatusMessage(res.message);
      } else {
        const res = await defaultUnifiedPackageManager.install(eco, name, (msg) => setStatusMessage(msg));
        setStatusMessage(res.message);
      }
      setVersionTick((v) => v + 1);
    } catch (err) {
      setStatusMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <section
      className="rounded border border-[var(--vscode-widget-border)] bg-[var(--vscode-editor-background)] p-2 flex flex-col gap-2"
      data-testid="ecosystem-packages-panel"
    >
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="text-left text-[10px] font-semibold uppercase tracking-wider text-[var(--vscode-foreground)] cursor-pointer hover:underline focus:outline-none focus:ring-1 focus:ring-[var(--vscode-focusBorder)] rounded px-0.5"
        >
          Ecosystem Packages ({cacheInfo.count} cached)
        </button>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => { setTab('packages'); setExpanded(true); }}
            className={`rounded border px-1.5 py-0.5 text-[10px] cursor-pointer ${
              tab === 'packages' && expanded
                ? 'border-[var(--vscode-focusBorder)] bg-[var(--vscode-button-background)] text-[var(--vscode-button-foreground)]'
                : 'border-[var(--vscode-widget-border)] text-[var(--vscode-foreground)] hover:bg-[var(--vscode-list-hoverBackground)]'
            }`}
          >
            Packages
          </button>
          <button
            type="button"
            onClick={() => { setTab('frameworks'); setExpanded(true); }}
            className={`rounded border px-1.5 py-0.5 text-[10px] cursor-pointer ${
              tab === 'frameworks' && expanded
                ? 'border-[var(--vscode-focusBorder)] bg-[var(--vscode-button-background)] text-[var(--vscode-button-foreground)]'
                : 'border-[var(--vscode-widget-border)] text-[var(--vscode-foreground)] hover:bg-[var(--vscode-list-hoverBackground)]'
            }`}
          >
            Frameworks
          </button>
        </div>
      </div>

      {expanded && tab === 'packages' && (
        <div className="flex flex-col gap-2">
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter curated packages..."
            aria-label="Filter curated packages"
            className="w-full rounded border border-[var(--vscode-input-border)] bg-[var(--vscode-input-background)] px-2 py-1 text-[11px] text-[var(--vscode-input-foreground)] focus:outline-none focus:ring-1 focus:ring-[var(--vscode-focusBorder)]"
          />
          <div className="flex flex-wrap gap-1" role="group" aria-label="Ecosystem filter">
            {ECOSYSTEM_FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setEcosystem(f.id)}
                className={`rounded border px-1.5 py-0.5 text-[10px] cursor-pointer ${
                  ecosystem === f.id
                    ? 'border-[var(--vscode-focusBorder)] bg-[var(--vscode-button-background)] text-[var(--vscode-button-foreground)]'
                    : 'border-[var(--vscode-widget-border)] text-[var(--vscode-descriptionForeground)] hover:bg-[var(--vscode-list-hoverBackground)]'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>

          {statusMessage && (
            <div
              role="status"
              className="rounded border border-[var(--vscode-widget-border)] px-2 py-1 text-[10px] text-[var(--vscode-foreground)]"
            >
              {statusMessage}
            </div>
          )}

          <div className="max-h-48 overflow-y-auto flex flex-col gap-1">
            {catalog.length === 0 ? (
              <div className="py-2 text-center text-[10px] text-[var(--vscode-descriptionForeground)]">
                No matching packages in curated catalog.
              </div>
            ) : (
              catalog.map((pkg) => {
                const key = `${pkg.ecosystem}:${pkg.name}`;
                const isInstalled = installedKeys.has(key);
                const isBlocked = pkg.status === 'blocked-csp' || pkg.status === 'unsupported-native';
                const isBusy = busyKey === key;
                return (
                  <div
                    key={key}
                    className="flex flex-col gap-1 rounded border border-[var(--vscode-widget-border)] p-1.5 text-[10px]"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono font-semibold text-[var(--vscode-foreground)]">
                        {pkg.name}
                      </span>
                      <span className="rounded border border-[var(--vscode-widget-border)] px-1 py-0.5 text-[9px] text-[var(--vscode-descriptionForeground)]">
                        {pkg.ecosystem} | {pkg.status}
                      </span>
                    </div>
                    <div className="text-[10px] text-[var(--vscode-descriptionForeground)]">
                      {pkg.pinnedVersion} ({pkg.license}): {pkg.notes}
                    </div>
                    <div className="flex items-center gap-1">
                      {!isInstalled ? (
                        <button
                          type="button"
                          disabled={isBlocked || isBusy}
                          onClick={() => { void handleAction('install', pkg.ecosystem, pkg.name); }}
                          className="rounded border border-[var(--vscode-widget-border)] bg-[var(--vscode-button-background)] px-2 py-0.5 text-[10px] text-[var(--vscode-button-foreground)] disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                        >
                          {isBusy ? 'Working...' : isBlocked ? 'Blocked' : 'Install'}
                        </button>
                      ) : (
                        <>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => { void handleAction('update', pkg.ecosystem, pkg.name); }}
                            className="rounded border border-[var(--vscode-widget-border)] px-2 py-0.5 text-[10px] text-[var(--vscode-foreground)] hover:bg-[var(--vscode-list-hoverBackground)] cursor-pointer disabled:opacity-40"
                          >
                            Update
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => { void handleAction('remove', pkg.ecosystem, pkg.name); }}
                            className="rounded border border-[var(--vscode-errorForeground)] px-2 py-0.5 text-[10px] text-[var(--vscode-errorForeground)] hover:bg-[var(--vscode-list-hoverBackground)] cursor-pointer disabled:opacity-40"
                          >
                            Remove
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}

      {expanded && tab === 'frameworks' && (
        <div className="max-h-56 overflow-y-auto flex flex-col gap-1">
          {FRAMEWORK_COMPATIBILITY_EVALUATION.map((fw) => (
            <div
              key={fw.framework}
              className="flex flex-col gap-0.5 rounded border border-[var(--vscode-widget-border)] p-1.5 text-[10px]"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-[var(--vscode-foreground)]">
                  {fw.framework} ({fw.ecosystem})
                </span>
                <span className="rounded border border-[var(--vscode-widget-border)] px-1 py-0.5 text-[9px] text-[var(--vscode-descriptionForeground)]">
                  {fw.localHandlerStatus}
                </span>
              </div>
              <div className="text-[var(--vscode-descriptionForeground)]">
                server: {fw.serverStatus} | deps: {fw.dependencyStatus}
              </div>
              <div className="text-[var(--vscode-descriptionForeground)]">{fw.notes}</div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
};

export default EcosystemPackagesPanel;
