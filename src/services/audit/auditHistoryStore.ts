/**
 * Bounded project-scoped audit history, validated settings, and safe local
 * JSON / self-contained HTML report exporters (Phase 08 / Issue #164).
 */
import type { AuditCategory, AuditRunResult } from './auditTypes.ts';
import { ALL_AUDIT_CATEGORIES } from './auditTypes.ts';

export const AUDIT_HISTORY_KEY = 'gb-coder-audit-history-v1';
export const AUDIT_SETTINGS_KEY = 'gb-coder-audit-settings-v1';

export const MIN_AUDIT_HISTORY = 5;
export const MAX_AUDIT_HISTORY = 20;
export const MIN_AUDIT_FINDINGS = 20;
export const MAX_AUDIT_FINDINGS = 250;
export const MIN_AUDIT_DEBOUNCE_MS = 500;
export const MAX_AUDIT_DEBOUNCE_MS = 10000;

export interface AuditSettings {
  defaultCategories: AuditCategory[];
  autoAuditEnabled: boolean;
  debounceMs: number;
  maxHistoryPerProject: number;
  maxFindingsPerRun: number;
  externalLinkCheckOptIn: boolean;
}

export const DEFAULT_AUDIT_SETTINGS: Readonly<AuditSettings> = {
  defaultCategories: ['seo', 'accessibility', 'performance', 'html'],
  autoAuditEnabled: false,
  debounceMs: 2000,
  maxHistoryPerProject: 20,
  maxFindingsPerRun: 150,
  externalLinkCheckOptIn: false,
};

export function sanitizeAuditSettings(input?: Partial<AuditSettings> | null): AuditSettings {
  const validCats = Array.isArray(input?.defaultCategories)
    ? input!.defaultCategories.filter((c): c is AuditCategory =>
        (ALL_AUDIT_CATEGORIES as readonly string[]).includes(c),
      )
    : [];
  const defaultCategories: AuditCategory[] =
    validCats.length > 0 ? Array.from(new Set(validCats)) : [...DEFAULT_AUDIT_SETTINGS.defaultCategories];

  const rawDebounce = Number(input?.debounceMs);
  const debounceMs = Number.isFinite(rawDebounce)
    ? Math.min(MAX_AUDIT_DEBOUNCE_MS, Math.max(MIN_AUDIT_DEBOUNCE_MS, Math.round(rawDebounce)))
    : DEFAULT_AUDIT_SETTINGS.debounceMs;

  const rawHistory = Number(input?.maxHistoryPerProject);
  const maxHistoryPerProject = Number.isFinite(rawHistory)
    ? Math.min(MAX_AUDIT_HISTORY, Math.max(MIN_AUDIT_HISTORY, Math.round(rawHistory)))
    : DEFAULT_AUDIT_SETTINGS.maxHistoryPerProject;

  const rawFindings = Number(input?.maxFindingsPerRun);
  const maxFindingsPerRun = Number.isFinite(rawFindings)
    ? Math.min(MAX_AUDIT_FINDINGS, Math.max(MIN_AUDIT_FINDINGS, Math.round(rawFindings)))
    : DEFAULT_AUDIT_SETTINGS.maxFindingsPerRun;

  return {
    defaultCategories,
    autoAuditEnabled: Boolean(input?.autoAuditEnabled),
    debounceMs,
    maxHistoryPerProject,
    maxFindingsPerRun,
    // Unsupported in browser-only mode without a proxy; always kept disabled honestly.
    externalLinkCheckOptIn: false,
  };
}

export function loadAuditSettings(): AuditSettings {
  if (typeof localStorage === 'undefined') return sanitizeAuditSettings(DEFAULT_AUDIT_SETTINGS);
  try {
    const raw = localStorage.getItem(AUDIT_SETTINGS_KEY);
    if (!raw) return sanitizeAuditSettings(DEFAULT_AUDIT_SETTINGS);
    return sanitizeAuditSettings(JSON.parse(raw) as Partial<AuditSettings>);
  } catch {
    return sanitizeAuditSettings(DEFAULT_AUDIT_SETTINGS);
  }
}

export function saveAuditSettings(patch: Partial<AuditSettings>): AuditSettings {
  const next = sanitizeAuditSettings({ ...loadAuditSettings(), ...patch });
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(AUDIT_SETTINGS_KEY, JSON.stringify(next));
    } catch {
      // Non-fatal under quota pressure
    }
  }
  return next;
}

export function resetAuditSettings(): AuditSettings {
  const defaults = sanitizeAuditSettings(DEFAULT_AUDIT_SETTINGS);
  if (typeof localStorage !== 'undefined') {
    try {
      localStorage.setItem(AUDIT_SETTINGS_KEY, JSON.stringify(defaults));
    } catch {
      // Non-fatal
    }
  }
  return defaults;
}

type HistoryMap = Record<string, AuditRunResult[]>;

function readAllHistory(): HistoryMap {
  if (typeof localStorage === 'undefined') return {};
  try {
    const raw = localStorage.getItem(AUDIT_HISTORY_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as HistoryMap) : {};
  } catch {
    return {};
  }
}

function writeAllHistory(map: HistoryMap): { ok: boolean; quotaExceeded?: boolean; error?: string } {
  if (typeof localStorage === 'undefined') {
    return { ok: false, error: 'localStorage unavailable' };
  }
  try {
    localStorage.setItem(AUDIT_HISTORY_KEY, JSON.stringify(map));
    return { ok: true };
  } catch (err) {
    const isQuota =
      (err as { name?: string })?.name === 'QuotaExceededError' ||
      (err as { code?: number })?.code === 22;
    return {
      ok: false,
      quotaExceeded: isQuota,
      error: isQuota ? 'Storage quota exceeded while saving audit history.' : 'Failed to save audit history.',
    };
  }
}

export function listProjectAuditHistory(projectId: string): AuditRunResult[] {
  const map = readAllHistory();
  const list = map[projectId];
  return Array.isArray(list) ? list : [];
}

export function saveProjectAuditRun(
  run: AuditRunResult,
  maxRuns = loadAuditSettings().maxHistoryPerProject,
): { ok: boolean; quotaExceeded?: boolean; error?: string } {
  if (typeof run?.projectId === 'string' && run.projectId.startsWith('guest-')) {
    return { ok: true };
  }
  const clamped = Math.min(MAX_AUDIT_HISTORY, Math.max(MIN_AUDIT_HISTORY, maxRuns));
  const map = readAllHistory();
  const current = Array.isArray(map[run.projectId]) ? map[run.projectId] : [];
  map[run.projectId] = [run, ...current.filter((r) => r.runId !== run.runId)].slice(0, clamped);
  return writeAllHistory(map);
}

export function deleteProjectAuditRun(projectId: string, runId: string): boolean {
  const map = readAllHistory();
  const current = map[projectId];
  if (!Array.isArray(current)) return false;
  map[projectId] = current.filter((r) => r.runId !== runId);
  return writeAllHistory(map).ok;
}

export function clearProjectAuditHistory(projectId: string): boolean {
  const map = readAllHistory();
  if (!(projectId in map)) return true;
  delete map[projectId];
  return writeAllHistory(map).ok;
}

export function escapeHtml(raw: string): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function exportAuditReportJson(run: AuditRunResult): string {
  return JSON.stringify(
    {
      schemaVersion: 1,
      tool: 'GB Coder Website Quality Auditor',
      disclaimer:
        'Automated local checks do not certify full WCAG conformance, search engine ranking, or Lighthouse-equivalent scoring.',
      run,
    },
    null,
    2,
  );
}

/**
 * Generates a self-contained HTML report with all untrusted preview-derived
 * text strictly escaped and zero external network calls or executable scripts.
 */
export function exportAuditReportHtml(run: AuditRunResult): string {
  const rows = run.findings
    .map(
      (f) => `<tr>
<td>${escapeHtml(f.category)}</td>
<td>${escapeHtml(f.severity)}</td>
<td>${escapeHtml(f.classification)}</td>
<td><strong>${escapeHtml(f.title)}</strong><div>${escapeHtml(f.explanation)}</div></td>
<td><code>${escapeHtml(f.evidence)}</code></td>
<td>${escapeHtml(f.recommendation)}</td>
<td>${escapeHtml(f.sourceRef ? `${f.sourceRef.path}:${f.sourceRef.line}` : (f.selector ?? 'Unavailable'))}</td>
</tr>`,
    )
    .join('\n');

  const metricRows = run.metrics
    .map(
      (m) => `<tr>
<td>${escapeHtml(m.label)}</td>
<td>${m.value !== null ? escapeHtml(`${m.value} ${m.unit}`) : 'Unavailable'}</td>
<td>${escapeHtml(m.classification)}</td>
<td>${escapeHtml(m.note ?? '')}</td>
</tr>`,
    )
    .join('\n');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<title>Website Quality Audit - ${escapeHtml(run.projectName)}</title>
<style>
body{font-family:system-ui,-apple-system,sans-serif;margin:24px;color:#111;background:#fafafa;line-height:1.45}
h1,h2{margin:0 0 8px}
.meta{color:#444;font-size:13px;margin-bottom:16px}
table{width:100%;border-collapse:collapse;margin:12px 0 24px;background:#fff;font-size:13px}
th,td{border:1px solid #ddd;padding:8px;text-align:left;vertical-align:top}
th{background:#f1f3f5}
code{background:#f1f3f5;padding:1px 4px;border-radius:3px;word-break:break-word}
.note{padding:10px 12px;border:1px solid #ccc;background:#fffbe6;font-size:12px;margin-bottom:16px}
</style>
</head>
<body>
<h1>Website Quality Audit: ${escapeHtml(run.projectName)}</h1>
<div class="meta">Run ID: ${escapeHtml(run.runId)} | Mode: ${escapeHtml(run.mode)} | Viewport: ${escapeHtml(`${run.viewport.label} (${run.viewport.width}x${run.viewport.height})`)} | Date: ${escapeHtml(new Date(run.timestamp).toISOString())}</div>
<div class="note">Automated local checks do not constitute full WCAG conformance, search engine ranking, or Lighthouse-equivalent scores.</div>
<h2>Performance Metrics</h2>
<table><thead><tr><th>Metric</th><th>Value</th><th>Classification</th><th>Note</th></tr></thead><tbody>${metricRows || '<tr><td colspan="4">No performance metrics collected.</td></tr>'}</tbody></table>
<h2>Findings (${run.findings.length})</h2>
<table><thead><tr><th>Category</th><th>Severity</th><th>Type</th><th>Finding</th><th>Evidence</th><th>Recommendation</th><th>Location</th></tr></thead><tbody>${rows || '<tr><td colspan="7">No automated findings detected.</td></tr>'}</tbody></table>
</body>
</html>`;
}
