/**
 * Pure helper utilities for project- and database-scoped Monaco SQL Editor.
 */

/**
 * Extracts a 1-based line number from engine error text only when explicitly present.
 * Returns `null` when no reliable location exists (never invents error lines).
 */
export function extractSqlErrorLine(errorMessage: string | null | undefined): number | null {
  if (!errorMessage) return null;
  const pgMatch = /\bLINE\s+(\d+)\s*:/i.exec(errorMessage);
  if (pgMatch) {
    const n = Number(pgMatch[1]);
    return Number.isInteger(n) && n > 0 ? n : null;
  }
  const genMatch = /\b(?:at\s+)?line\s+(\d+)\b/i.exec(errorMessage);
  if (genMatch) {
    const n = Number(genMatch[1]);
    return Number.isInteger(n) && n > 0 ? n : null;
  }
  return null;
}

export function buildDatabaseSqlModelUri(projectId: string, databaseId: string): string {
  const safeProj = encodeURIComponent(projectId || 'default');
  const safeDb = encodeURIComponent(databaseId || 'scratch');
  return `file:///__gb_db__/${safeProj}/${safeDb}.sql`;
}
