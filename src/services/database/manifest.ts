import type { ProjectFile } from '../../types/files';
import type { DatabaseEngineId, SqlDialect } from './contracts';

/**
 * MR-11 Pinned Database Engine & ORM Manifest + Deterministic Dialect Detection,
 * SQL Formatter, Destructive-Query Guard, and Schema/Keyword Autocomplete.
 *
 * Strictly zero heavy imports: importing this module never downloads or boots engines.
 */

export const MR11_REVIEW_DATE = '2026-12-19' as const;

// ---------------------------------------------------------------------------
// 1. SQLite WASM (@sqlite.org/sqlite-wasm)
// ---------------------------------------------------------------------------
export const SQLITE_WASM_VERSION = '3.55.0-build1';
export const SQLITE_CDN_PREFIX = `https://cdn.jsdelivr.net/npm/@sqlite.org/sqlite-wasm@${SQLITE_WASM_VERSION}/`;
export const SQLITE_ESM_URL = `${SQLITE_CDN_PREFIX}dist/index.mjs`;
export const SQLITE_ESM_BYTES = 458;
export const SQLITE_ESM_SHA256 = 'adb72e72dc9548add1eeb660a14647574a28992ad5f81c2626097424ed484b18';
export const SQLITE_WASM_URL = `${SQLITE_CDN_PREFIX}dist/sqlite3.wasm`;
export const SQLITE_WASM_BYTES = 909_466;
export const SQLITE_WASM_SHA256 = '179b9ead9276152427a51ff88a9e670fb35a13ff432713f9fdf0a4788ecdb3b5';
export const SQLITE_LICENSE_SPDX = 'Apache-2.0 AND Blessing';

// ---------------------------------------------------------------------------
// 2. PGlite (@electric-sql/pglite)
// ---------------------------------------------------------------------------
export const PGLITE_VERSION = '0.6.3';
export const PGLITE_CDN_PREFIX = `https://cdn.jsdelivr.net/npm/@electric-sql/pglite@${PGLITE_VERSION}/`;
export const PGLITE_ESM_URL = `${PGLITE_CDN_PREFIX}dist/index.js`;
export const PGLITE_WASM_URL = `${PGLITE_CDN_PREFIX}dist/pglite.wasm`;
export const PGLITE_WASM_BYTES = 9_465_583;
export const PGLITE_WASM_SHA256 = '7bff1593788f8125cd9d1aeaef1ec7fd6f078f1f3949966d13023b900f7663e0';
export const PGLITE_DATA_URL = `${PGLITE_CDN_PREFIX}dist/pglite.data`;
export const PGLITE_DATA_BYTES = 6_298_042;
export const PGLITE_DATA_SHA256 = '5585c97caed99887444d9910803384acc6a9a966d49302b61a56e6e7ed0c13bd';
export const PGLITE_LICENSE_SPDX = 'Apache-2.0 AND PostgreSQL';

// ---------------------------------------------------------------------------
// 3. DuckDB-WASM (@duckdb/duckdb-wasm, latest stable non-dev)
// ---------------------------------------------------------------------------
export const DUCKDB_VERSION = '1.32.0';
export const DUCKDB_CDN_PREFIX = `https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@${DUCKDB_VERSION}/`;
export const DUCKDB_UNPKG_PREFIX = `https://unpkg.com/@duckdb/duckdb-wasm@${DUCKDB_VERSION}/`;
export const DUCKDB_ESM_URL = `${DUCKDB_CDN_PREFIX}+esm`;
export const DUCKDB_ESM_FALLBACK_URLS: readonly string[] = [
  `https://esm.sh/@duckdb/duckdb-wasm@${DUCKDB_VERSION}`,
];
export const DUCKDB_WASM_URL = `${DUCKDB_CDN_PREFIX}dist/duckdb-eh.wasm`;
export const DUCKDB_WASM_FALLBACK_URLS: readonly string[] = [
  `${DUCKDB_UNPKG_PREFIX}dist/duckdb-eh.wasm`,
];
export const DUCKDB_WASM_BYTES = 34_242_586;
export const DUCKDB_WASM_SHA256 = '4c221bfa59c11f24dbd750e70c90b9252eca6eec5633936e6a2ec766e55fd879';
export const DUCKDB_WORKER_URL = `${DUCKDB_CDN_PREFIX}dist/duckdb-browser-eh.worker.js`;
export const DUCKDB_WORKER_FALLBACK_URLS: readonly string[] = [
  `${DUCKDB_UNPKG_PREFIX}dist/duckdb-browser-eh.worker.js`,
];
export const DUCKDB_WORKER_BYTES = 772_759;
export const DUCKDB_WORKER_SHA256 = 'f8ab72b6b90b3ad83077d47426d4a99d5d9a4c7e07cba1a2be37d655adc7c1ab';
export const DUCKDB_LICENSE_SPDX = 'MIT';

// ---------------------------------------------------------------------------
// 4. Browser-local ORM Drivers (Drizzle ORM & Kysely)
// ---------------------------------------------------------------------------
export const DRIZZLE_VERSION = '0.45.4';
export const DRIZZLE_SQLITE_PROXY_URL = `https://cdn.jsdelivr.net/npm/drizzle-orm@${DRIZZLE_VERSION}/sqlite-proxy/+esm`;
export const DRIZZLE_PG_PROXY_URL = `https://cdn.jsdelivr.net/npm/drizzle-orm@${DRIZZLE_VERSION}/pg-proxy/+esm`;
export const DRIZZLE_SQL_URL = `https://cdn.jsdelivr.net/npm/drizzle-orm@${DRIZZLE_VERSION}/sql/+esm`;
export const DRIZZLE_LICENSE_SPDX = 'Apache-2.0';

export const KYSELY_VERSION = '0.29.10';
export const KYSELY_ESM_URL = `https://cdn.jsdelivr.net/npm/kysely@${KYSELY_VERSION}/+esm`;
export const KYSELY_LICENSE_SPDX = 'MIT';

export const MAX_QUERY_ROWS = 10_000;
export const DEFAULT_QUERY_TIMEOUT_MS = 30_000;
export const MAX_IMPORT_FILE_BYTES = 32 * 1024 * 1024;
export const MAX_HISTORY_ENTRIES = 100;

// ---------------------------------------------------------------------------
// Destructive SQL Guard & Identifier Safety
// ---------------------------------------------------------------------------

const DESTRUCTIVE_SQL_RE =
  /\b(?:DROP\s+(?:TABLE|DATABASE|SCHEMA|VIEW|INDEX|TRIGGER|FUNCTION)|TRUNCATE\s+(?:TABLE\s+)?\S|DELETE\s+FROM\s+\S+(?![\s\S]*\bWHERE\b)|ALTER\s+TABLE\s+\S+\s+DROP\b)/i;

export function isDestructiveSql(sql: string): boolean {
  const stripped = (sql || '')
    .replace(/--[^\n]*/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/'(?:''|[^'])*'/g, "''");
  return DESTRUCTIVE_SQL_RE.test(stripped);
}

export function classifySqlStatement(sql: string): string {
  const trimmed = (sql || '')
    .replace(/--[^\n]*/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .trim();
  const match = /^([A-Za-z]+)/.exec(trimmed);
  return match ? match[1].toUpperCase() : 'UNKNOWN';
}

export interface ReadOnlySqlValidationResult {
  allowed: boolean;
  statementType: string;
  statementCount: number;
  reason?: string;
}

const READ_ONLY_FORBIDDEN_KEYWORDS_RE =
  /\b(?:INSERT|UPDATE|DELETE|REPLACE|DROP|ALTER|CREATE|TRUNCATE|ATTACH|DETACH|VACUUM|REINDEX|COPY|IMPORT|EXPORT|GRANT|REVOKE|SET|MERGE|CALL|DO|EXECUTE|BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE|TRANSACTION)\b/i;

const SELECT_INTO_RE = /\bSELECT\b[\s\S]*\bINTO\b/i;

/**
 * Strips SQL comments, single-quoted strings, dollar-quoted strings, and
 * double-quoted identifiers while preserving statement boundaries (`;`).
 */
function sanitizeSqlForReadOnlyCheck(sql: string): string {
  let out = '';
  let i = 0;
  const s = sql || '';
  while (i < s.length) {
    const ch = s[i];
    const next = s[i + 1];
    if (ch === '-' && next === '-') {
      while (i < s.length && s[i] !== '\n') i++;
      out += ' ';
    } else if (ch === '/' && next === '*') {
      i += 2;
      while (i < s.length && !(s[i] === '*' && s[i + 1] === '/')) i++;
      i += 2;
      out += ' ';
    } else if (ch === "'") {
      i++;
      while (i < s.length) {
        if (s[i] === "'" && s[i + 1] === "'") {
          i += 2;
        } else if (s[i] === "'") {
          i++;
          break;
        } else {
          i++;
        }
      }
      out += " '' ";
    } else if (ch === '"') {
      i++;
      while (i < s.length) {
        if (s[i] === '"' && s[i + 1] === '"') {
          i += 2;
        } else if (s[i] === '"') {
          i++;
          break;
        } else {
          i++;
        }
      }
      out += ' "id" ';
    } else if (ch === '$') {
      const m = /^\$[A-Za-z0-9_]*\$/.exec(s.slice(i));
      if (m) {
        const tag = m[0];
        const end = s.indexOf(tag, i + tag.length);
        i = end === -1 ? s.length : end + tag.length;
        out += " '' ";
      } else {
        out += ch;
        i++;
      }
    } else {
      out += ch;
      i++;
    }
  }
  return out;
}

/**
 * Conservative allowlists of verified read-only SQLite PRAGMA forms (GB-QA-010).
 *
 * - Info PRAGMAs accept zero or one sanitized identifier/literal argument and
 *   never mutate database state or connection settings.
 * - Getter PRAGMAs are strictly read-only ONLY when called without `=` or `(...)`
 *   arguments (in SQLite, `PRAGMA name(val)` is equivalent to `PRAGMA name = val`).
 * - Any unknown or ambiguous PRAGMA fails safely in read-only mode.
 */
const READ_ONLY_SQLITE_INFO_PRAGMAS = new Set([
  'table_info',
  'table_xinfo',
  'index_list',
  'index_info',
  'index_xinfo',
  'foreign_key_list',
  'foreign_key_check',
  'integrity_check',
  'quick_check',
]);

const READ_ONLY_SQLITE_GETTER_PRAGMAS = new Set([
  'database_list',
  'collation_list',
  'compile_options',
  'function_list',
  'module_list',
  'pragma_list',
  'encoding',
  'foreign_keys',
  'journal_mode',
  'page_size',
  'page_count',
  'freelist_count',
  'schema_version',
  'user_version',
  'data_version',
  'application_id',
  'busy_timeout',
  'cache_size',
  'synchronous',
  'temp_store',
  'locking_mode',
  'auto_vacuum',
  'recursive_triggers',
  'secure_delete',
  'wal_autocheckpoint',
  'query_only',
  'read_uncommitted',
  'defer_foreign_keys',
  'ignore_check_constraints',
  'legacy_alter_table',
  'reverse_unordered_selects',
]);

function validateReadOnlySqlitePragma(sanitizedStmt: string): string | null {
  if (sanitizedStmt.includes('=')) {
    return 'Read-only mode blocks mutating PRAGMA assignments.';
  }
  const m = /^PRAGMA\s+(?:([A-Za-z_][A-Za-z0-9_]*)\s*\.\s*)?([A-Za-z_][A-Za-z0-9_]*)(?:\s*\(([^()]*)\))?\s*$/i.exec(
    sanitizedStmt.trim(),
  );
  if (!m) {
    return 'Read-only mode blocks malformed, quoted, or ambiguous PRAGMA statements.';
  }
  const pragmaName = m[2].toLowerCase();
  const hasParens = m[3] !== undefined;
  const arg = (m[3] ?? '').trim();

  if (READ_ONLY_SQLITE_INFO_PRAGMAS.has(pragmaName)) {
    if (!hasParens) return null;
    // Allow at most one simple identifier, sanitized quoted identifier ("id"), sanitized string (''), or positive integer.
    if (/^(?:[A-Za-z_][A-Za-z0-9_]*|"id"|''|\d+)$/.test(arg)) return null;
    return `Read-only mode blocks unsupported argument syntax for PRAGMA ${pragmaName}.`;
  }

  if (READ_ONLY_SQLITE_GETTER_PRAGMAS.has(pragmaName)) {
    if (hasParens) {
      return `Read-only mode blocks mutating parenthesized PRAGMA ${pragmaName}(...).`;
    }
    return null;
  }

  return `Read-only mode blocks unknown or potentially mutating PRAGMA "${pragmaName}".`;
}

/**
 * Client-side syntactic check for read-only query mode.
 *
 * NOTE: This is NOT strict engine-level read-only enforcement (tracked under #63).
 * It rejects multi-statement inputs, writable CTEs, SELECT INTO, mutating or unknown
 * PRAGMAs (both `=` and parenthesized `name(val)` forms), and write/DDL keywords
 * outside literals/comments.
 */
export function validateReadOnlySql(
  sql: string,
  dialect: SqlDialect,
): ReadOnlySqlValidationResult {
  const sanitized = sanitizeSqlForReadOnlyCheck(sql);
  const statements = sanitized
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.length > 0);

  if (statements.length === 0) {
    return { allowed: false, statementType: 'UNKNOWN', statementCount: 0, reason: 'Empty SQL statement.' };
  }

  const firstMatch = /^([A-Za-z]+)/.exec(statements[0]);
  const statementType = firstMatch ? firstMatch[1].toUpperCase() : 'UNKNOWN';

  if (statements.length > 1) {
    return {
      allowed: false,
      statementType,
      statementCount: statements.length,
      reason: `Read-only syntactic guard blocked multi-statement query (${statements.length} statements). Run one read-only statement at a time. (Note: engine-level read-only enforcement is tracked under #63.)`,
    };
  }

  const stmt = statements[0];
  const allowPattern =
    dialect === 'sqlite'
      ? /^(SELECT|PRAGMA|EXPLAIN|WITH)$/
      : dialect === 'duckdb'
        ? /^(SELECT|SHOW|DESCRIBE|SUMMARIZE|EXPLAIN|WITH)$/
        : /^(SELECT|SHOW|EXPLAIN|WITH)$/;

  if (!allowPattern.test(statementType)) {
    return {
      allowed: false,
      statementType,
      statementCount: 1,
      reason: `Read-only mode blocks ${statementType} statements. (Client-side syntactic check; engine-level enforcement tracked under #63.)`,
    };
  }

  if (statementType === 'PRAGMA') {
    const pragmaError = validateReadOnlySqlitePragma(stmt);
    if (pragmaError) {
      return {
        allowed: false,
        statementType,
        statementCount: 1,
        reason: pragmaError,
      };
    }
  }

  if (statementType === 'EXPLAIN') {
    const explainBody = stmt.replace(/^EXPLAIN(?:\s+QUERY\s+PLAN|\s+ANALYZE)?\s+/i, '').trim();
    if (/^PRAGMA\b/i.test(explainBody)) {
      if (dialect !== 'sqlite') {
        return {
          allowed: false,
          statementType,
          statementCount: 1,
          reason: 'Read-only mode blocks EXPLAIN PRAGMA for this dialect.',
        };
      }
      const pragmaError = validateReadOnlySqlitePragma(explainBody);
      if (pragmaError) {
        return {
          allowed: false,
          statementType,
          statementCount: 1,
          reason: pragmaError,
        };
      }
    }
  }

  const forbidden = READ_ONLY_FORBIDDEN_KEYWORDS_RE.exec(stmt);
  if (forbidden) {
    return {
      allowed: false,
      statementType,
      statementCount: 1,
      reason: `Read-only syntactic guard blocked ${forbidden[0].toUpperCase()} inside ${statementType} query.`,
    };
  }

  if (statementType === 'EXPLAIN' && /\bANALYZE\b/i.test(stmt) && READ_ONLY_FORBIDDEN_KEYWORDS_RE.test(stmt)) {
    return {
      allowed: false,
      statementType,
      statementCount: 1,
      reason: 'Read-only mode blocks EXPLAIN ANALYZE on mutating statements.',
    };
  }

  if (dialect !== 'sqlite' && SELECT_INTO_RE.test(stmt)) {
    return {
      allowed: false,
      statementType,
      statementCount: 1,
      reason: 'Read-only mode blocks SELECT INTO statements.',
    };
  }

  return { allowed: true, statementType, statementCount: 1 };
}

export function quoteSqlIdentifier(name: string, dialect: SqlDialect = 'sqlite'): string {
  const clean = String(name || '').trim();
  if (!clean || clean.includes('\0') || clean.length > 128) {
    throw new Error(`Invalid SQL identifier: "${name}"`);
  }
  const escaped = clean.replace(/"/g, '""');
  return dialect === 'sqlite' ? `"${escaped}"` : `"${escaped}"`;
}

export function escapeSqlLiteral(val: unknown): string {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'boolean') return val ? 'TRUE' : 'FALSE';
  if (typeof val === 'number') {
    if (!Number.isFinite(val)) return 'NULL';
    return String(val);
  }
  if (typeof val === 'bigint') return val.toString();
  if (typeof val === 'object') {
    return `'${JSON.stringify(val).replace(/'/g, "''")}'`;
  }
  return `'${String(val).replace(/'/g, "''")}'`;
}

export async function computeSha256Hex(input: Uint8Array | string): Promise<string> {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  if (typeof crypto !== 'undefined' && crypto.subtle && typeof crypto.subtle.digest === 'function') {
    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    const digest = await crypto.subtle.digest('SHA-256', ab);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
  }
  // Minimal deterministic FNV-1a fallback strictly for non-WebCrypto Node shims
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0').repeat(8);
}

// ---------------------------------------------------------------------------
// Deterministic SQL Dialect & Engine Detection
// ---------------------------------------------------------------------------

export interface DatabaseDetectionResult {
  engineId: DatabaseEngineId;
  dialect: SqlDialect;
  confidence: 'high' | 'medium' | 'low';
  reasons: string[];
}

export function detectDatabaseFromFiles(files: ProjectFile[]): DatabaseDetectionResult | null {
  const paths = (files || []).map((f) => (f.path || '').replace(/\\/g, '/').toLowerCase());
  const sqlContent = (files || [])
    .filter((f) => /\.(sql|ts|js|mjs|json|toml)$/i.test(f.path || ''))
    .map((f) => f.content || '')
    .join('\n');

  const hasParquet = paths.some((p) => p.endsWith('.parquet') || p.endsWith('.arrow') || p.endsWith('.duckdb'));
  const hasSqliteBin = paths.some((p) => /\.(sqlite|sqlite3|db)$/i.test(p));
  const hasDuckDbHint =
    hasParquet ||
    /@duckdb\/duckdb-wasm|\bduckdb\b|\bread_parquet\s*\(|\bread_csv_auto\s*\(|\bSUMMARIZE\b/i.test(sqlContent);
  const hasPgliteHint =
    /@electric-sql\/pglite|\bpglite\b|\bSERIAL\s+PRIMARY\s+KEY\b|\bJSONB\b|\bILIKE\b|\bRETURNING\b|\bCREATE\s+EXTENSION\b|\b\$\d+\b/i.test(
      sqlContent,
    );
  const hasSqliteHint =
    hasSqliteBin ||
    /@sqlite\.org\/sqlite-wasm|\bAUTOINCREMENT\b|\bPRAGMA\b|\bsqlite_master\b|\bINTEGER\s+PRIMARY\s+KEY\b/i.test(
      sqlContent,
    );

  if (hasDuckDbHint && !hasSqliteBin) {
    const reasons: string[] = [];
    if (hasParquet) reasons.push('Detected Parquet/Arrow/DuckDB dataset files.');
    else reasons.push('Detected DuckDB analytical SQL or package marker.');
    return { engineId: 'duckdb-wasm', dialect: 'duckdb', confidence: hasParquet ? 'high' : 'medium', reasons };
  }
  if (hasPgliteHint && !hasSqliteBin) {
    return {
      engineId: 'pglite',
      dialect: 'postgresql',
      confidence: 'high',
      reasons: ['Detected PostgreSQL/PGlite syntax or package reference.'],
    };
  }
  if (hasSqliteHint) {
    return {
      engineId: 'sqlite-wasm',
      dialect: 'sqlite',
      confidence: hasSqliteBin ? 'high' : 'medium',
      reasons: [hasSqliteBin ? 'Detected SQLite database binary file.' : 'Detected SQLite syntax or package reference.'],
    };
  }
  if (paths.some((p) => p.endsWith('.sql'))) {
    return {
      engineId: 'sqlite-wasm',
      dialect: 'sqlite',
      confidence: 'low',
      reasons: ['Defaulted generic .sql workspace to embedded SQLite WASM.'],
    };
  }
  return null;
}

// ---------------------------------------------------------------------------
// SQL Formatter & Autocomplete
// ---------------------------------------------------------------------------

const FORMAT_KEYWORDS = [
  'SELECT',
  'FROM',
  'WHERE',
  'INNER JOIN',
  'LEFT JOIN',
  'RIGHT JOIN',
  'FULL JOIN',
  'JOIN',
  'GROUP BY',
  'ORDER BY',
  'HAVING',
  'LIMIT',
  'OFFSET',
  'INSERT INTO',
  'VALUES',
  'UPDATE',
  'SET',
  'DELETE FROM',
  'CREATE TABLE',
  'ALTER TABLE',
  'DROP TABLE',
  'BEGIN',
  'COMMIT',
  'ROLLBACK',
  'UNION',
  'WITH',
];

export function formatSql(sql: string): string {
  let text = String(sql || '').trim();
  if (!text) return '';
  text = text.replace(/\s+/g, ' ');
  for (const kw of FORMAT_KEYWORDS) {
    const re = new RegExp(`\\b${kw.replace(/ /g, '\\s+')}\\b`, 'gi');
    text = text.replace(re, kw);
  }
  text = text
    .replace(/\s+(FROM|WHERE|INNER JOIN|LEFT JOIN|RIGHT JOIN|FULL JOIN|GROUP BY|ORDER BY|HAVING|LIMIT|OFFSET|VALUES|SET|UNION)\b/g, '\n$1')
    .replace(/;\s*/g, ';\n\n')
    .trim();
  return text;
}

const BASE_SQL_KEYWORDS = [
  'SELECT', 'FROM', 'WHERE', 'INSERT INTO', 'VALUES', 'UPDATE', 'SET', 'DELETE FROM',
  'CREATE TABLE', 'CREATE INDEX', 'CREATE VIEW', 'DROP TABLE', 'ALTER TABLE', 'TRUNCATE',
  'BEGIN', 'COMMIT', 'ROLLBACK', 'JOIN', 'LEFT JOIN', 'INNER JOIN', 'GROUP BY', 'ORDER BY',
  'HAVING', 'LIMIT', 'OFFSET', 'DISTINCT', 'COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'AS', 'AND',
  'OR', 'NOT', 'NULL', 'IS NULL', 'IS NOT NULL', 'LIKE', 'IN', 'BETWEEN', 'CASE', 'WHEN', 'THEN',
  'ELSE', 'END', 'UNION ALL', 'WITH', 'PRAGMA', 'EXPLAIN', 'ANALYZE',
];

export function getSqlAutocompleteSuggestions(
  prefix: string,
  dialect: SqlDialect,
  schemaTables: Array<{ name: string; columns: Array<{ name: string }> }> = [],
): string[] {
  const token = (prefix || '').trim().toLowerCase();
  const candidates = new Set<string>(BASE_SQL_KEYWORDS);
  if (dialect === 'postgresql') {
    ['SERIAL', 'JSONB', 'ILIKE', 'RETURNING', 'TIMESTAMPTZ', 'UUID', 'CREATE EXTENSION'].forEach((k) => candidates.add(k));
  } else if (dialect === 'duckdb') {
    ['SUMMARIZE', 'DESCRIBE', 'READ_PARQUET', 'READ_CSV_AUTO', 'COPY', 'PIVOT', 'UNPIVOT', 'QUALIFY'].forEach((k) => candidates.add(k));
  } else {
    ['AUTOINCREMENT', 'PRAGMA table_info', 'sqlite_master', 'WITHOUT ROWID'].forEach((k) => candidates.add(k));
  }
  for (const t of schemaTables) {
    candidates.add(t.name);
    for (const c of t.columns) {
      candidates.add(c.name);
      candidates.add(`${t.name}.${c.name}`);
    }
  }
  if (!token) return [...candidates].slice(0, 20);
  return [...candidates].filter((c) => c.toLowerCase().startsWith(token)).slice(0, 20);
}

// ---------------------------------------------------------------------------
// CSV Parsing & Serialization
// ---------------------------------------------------------------------------

export interface CsvParseOptions {
  delimiter?: string;
  hasHeader?: boolean;
}

export interface CsvParseResult {
  columns: string[];
  rows: Array<Record<string, string>>;
  rejectedRows: number;
  duplicateHeadersRenamed: string[];
}

export function neutralizeCsvCell(value: string): string {
  if (/^[=+\-@\t\r]/.test(value)) {
    return `'${value}`;
  }
  return value;
}

export function parseCsvText(csvText: string, options: CsvParseOptions = {}): CsvParseResult {
  const delimiter = options.delimiter && options.delimiter.length === 1 ? options.delimiter : ',';
  const hasHeader = options.hasHeader !== false;
  const lines: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  const text = String(csvText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      if (row.some((v) => v.length > 0)) lines.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  row.push(field);
  if (row.some((v) => v.length > 0)) lines.push(row);
  if (lines.length === 0) return { columns: [], rows: [], rejectedRows: inQuotes ? 1 : 0, duplicateHeadersRenamed: [] };

  const duplicateHeadersRenamed: string[] = [];
  const rawHeader = hasHeader
    ? lines[0]
    : lines[0].map((_, idx) => `col_${idx + 1}`);
  const seen = new Map<string, number>();
  const columns = rawHeader.map((c, idx) => {
    const base = c.trim() || `col_${idx + 1}`;
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    if (count === 0) return base;
    const renamed = `${base}_${count + 1}`;
    duplicateHeadersRenamed.push(`${base} -> ${renamed}`);
    return renamed;
  });

  const dataLines = hasHeader ? lines.slice(1) : lines;
  let rejectedRows = inQuotes ? 1 : 0;
  const rows: Array<Record<string, string>> = [];
  for (const vals of dataLines) {
    if (vals.length > columns.length) {
      rejectedRows += 1;
    }
    const obj: Record<string, string> = {};
    columns.forEach((col, idx) => {
      obj[col] = vals[idx] ?? '';
    });
    rows.push(obj);
  }
  return { columns, rows, rejectedRows, duplicateHeadersRenamed };
}

export function serializeRowsToCsv(
  columns: string[],
  rows: Array<Record<string, unknown>>,
  options?: { formulaSafe?: boolean },
): string {
  const formulaSafe = Boolean(options?.formulaSafe);
  const esc = (v: unknown) => {
    if (v === null || v === undefined) return '';
    let s = typeof v === 'object' ? JSON.stringify(v) : String(v);
    if (formulaSafe) s = neutralizeCsvCell(s);
    if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  const header = columns.map(esc).join(',');
  const body = rows.map((r) => columns.map((c) => esc(r[c])).join(',')).join('\n');
  return body ? `${header}\n${body}\n` : `${header}\n`;
}

// ---------------------------------------------------------------------------
// Engine-Pinned Starter Templates Metadata
// ---------------------------------------------------------------------------

export interface DatabaseStarterSpec {
  id: string;
  label: string;
  engineId: DatabaseEngineId;
  description: string;
  files: Record<string, string>;
}

export const DATABASE_STARTER_SPECS: readonly DatabaseStarterSpec[] = [
  {
    id: 'sqlite-wasm-starter',
    label: 'SQLite WASM Starter',
    engineId: 'sqlite-wasm',
    description: `Embedded SQLite (@sqlite.org/sqlite-wasm@${SQLITE_WASM_VERSION}) with schema, transactions, and queries.`,
    files: {
      'schema.sql': `CREATE TABLE IF NOT EXISTS notes (\n  id INTEGER PRIMARY KEY AUTOINCREMENT,\n  title TEXT NOT NULL,\n  body TEXT DEFAULT '',\n  created_at TEXT DEFAULT CURRENT_TIMESTAMP\n);\n`,
      'seed.sql': `INSERT INTO notes (title, body) VALUES\n  ('Welcome', 'Stored locally in browser SQLite WASM.'),\n  ('Persistence', 'Export binary .sqlite or snapshot to IndexedDB.');\n`,
      'queries.sql': `SELECT id, title, body, created_at FROM notes ORDER BY id DESC;\n`,
    },
  },
  {
    id: 'pglite-postgres-starter',
    label: 'PGlite PostgreSQL Starter',
    engineId: 'pglite',
    description: `Browser-local PostgreSQL (@electric-sql/pglite@${PGLITE_VERSION}) with JSONB, RETURNING, and IdbFs persistence.`,
    files: {
      'schema.sql': `CREATE TABLE IF NOT EXISTS tasks (\n  id SERIAL PRIMARY KEY,\n  title TEXT NOT NULL,\n  meta JSONB DEFAULT '{}'::jsonb,\n  done BOOLEAN NOT NULL DEFAULT FALSE,\n  created_at TIMESTAMPTZ DEFAULT NOW()\n);\n`,
      'seed.sql': `INSERT INTO tasks (title, meta, done)\nVALUES ('Verify PGlite', '{"engine":"pglite"}'::jsonb, false)\nRETURNING id, title, meta;\n`,
      'queries.sql': `SELECT id, title, meta->>'engine' AS engine, done FROM tasks ORDER BY id;\n`,
    },
  },
  {
    id: 'duckdb-analytics-starter',
    label: 'DuckDB-WASM Analytics Starter',
    engineId: 'duckdb-wasm',
    description: `Analytical SQL (@duckdb/duckdb-wasm@${DUCKDB_VERSION}) with CSV/Parquet/Arrow queries and SUMMARIZE.`,
    files: {
      'sales.csv': `region,product,quarter,revenue\nNorth,Core,Q1,1200\nNorth,Pro,Q1,2400\nSouth,Core,Q1,900\nSouth,Pro,Q2,3100\nWest,Enterprise,Q2,5400\n`,
      'analytics.sql': `CREATE OR REPLACE TABLE sales AS SELECT * FROM read_csv_auto('sales.csv');\nSELECT region, SUM(revenue) AS total_revenue, COUNT(*) AS orders\nFROM sales\nGROUP BY region\nORDER BY total_revenue DESC;\n`,
    },
  },
  {
    id: 'drizzle-kysely-orm-starter',
    label: 'Drizzle & Kysely Local ORM Starter',
    engineId: 'pglite',
    description: `Browser-local ORM starter pinning drizzle-orm@${DRIZZLE_VERSION} and kysely@${KYSELY_VERSION}.`,
    files: {
      'migrations/001_init.sql': `CREATE TABLE IF NOT EXISTS users (\n  id SERIAL PRIMARY KEY,\n  email TEXT NOT NULL UNIQUE,\n  name TEXT NOT NULL\n);\n`,
      'README.md': `# Browser-Local ORM Starter\n\nUses pinned CDN modules:\n- drizzle-orm@${DRIZZLE_VERSION} (sqlite-proxy / pg-proxy)\n- kysely@${KYSELY_VERSION}\n- @electric-sql/pglite@${PGLITE_VERSION}\n`,
    },
  },
];
