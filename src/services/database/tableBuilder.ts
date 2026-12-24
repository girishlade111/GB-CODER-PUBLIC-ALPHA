/**
 * Pure Form-Based Table Builder SQL Generator & Validator (Phase 09 / Issue #160).
 *
 * Uses strict identifier validation, dialect-appropriate quoting, safe DEFAULT
 * validation, and explicit explanations for unsupported ALTER TABLE operations.
 * Never silently drops or recreates populated tables.
 */
import type { SqlDialect } from './contracts';
import { quoteSqlIdentifier } from './manifest';

export interface TableColumnDraft {
  id: string;
  name: string;
  type: string;
  nullable: boolean;
  primaryKey: boolean;
  defaultValue?: string;
}

export interface TableForeignKeyDraft {
  id: string;
  column: string;
  refTable: string;
  refColumn: string;
}

export interface CreateTableSpec {
  tableName: string;
  columns: TableColumnDraft[];
  foreignKeys?: TableForeignKeyDraft[];
  ifNotExists?: boolean;
}

export const DIALECT_COLUMN_TYPES: Record<SqlDialect, readonly string[]> = {
  sqlite: ['INTEGER', 'TEXT', 'REAL', 'BLOB', 'NUMERIC', 'BOOLEAN'],
  postgresql: [
    'INTEGER',
    'BIGINT',
    'SERIAL',
    'TEXT',
    'VARCHAR(255)',
    'BOOLEAN',
    'NUMERIC',
    'DOUBLE PRECISION',
    'JSONB',
    'UUID',
    'TIMESTAMPTZ',
    'BYTEA',
  ],
  duckdb: [
    'INTEGER',
    'BIGINT',
    'DOUBLE',
    'DECIMAL(18,2)',
    'VARCHAR',
    'BOOLEAN',
    'DATE',
    'TIMESTAMP',
    'BLOB',
    'JSON',
  ],
};

const SAFE_IDENTIFIER_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SAFE_TYPE_RE = /^[A-Za-z][A-Za-z0-9_ ]*(\(\s*\d+(\s*,\s*\d+)?\s*\))?$/;

export function validateSqlIdentifier(name: string): { ok: true; value: string } | { ok: false; error: string } {
  const clean = String(name ?? '').trim();
  if (!clean) return { ok: false, error: 'Identifier cannot be empty.' };
  if (clean.length > 64) return { ok: false, error: `Identifier "${clean}" exceeds 64 characters.` };
  if (!SAFE_IDENTIFIER_RE.test(clean)) {
    return {
      ok: false,
      error: `Identifier "${clean}" must start with a letter or underscore and contain only letters, digits, and underscores.`,
    };
  }
  return { ok: true, value: clean };
}

export function validateColumnType(rawType: string): { ok: true; value: string } | { ok: false; error: string } {
  const clean = String(rawType ?? '').trim();
  if (!clean || !SAFE_TYPE_RE.test(clean)) {
    return { ok: false, error: `Invalid column data type: "${rawType}".` };
  }
  return { ok: true, value: clean.toUpperCase() };
}

export function sanitizeDefaultClause(rawDefault: string | undefined): { ok: true; sql: string | null } | { ok: false; error: string } {
  if (rawDefault === undefined || rawDefault.trim() === '') return { ok: true, sql: null };
  const val = rawDefault.trim();
  if (/[;\0]/.test(val) || val.includes('--') || val.includes('/*')) {
    return { ok: false, error: 'Default value cannot contain semicolons or SQL comments.' };
  }
  // Common safe keywords / numeric / boolean / quoted literal
  if (/^(NULL|TRUE|FALSE|CURRENT_TIMESTAMP|CURRENT_DATE|NOW\(\))$/i.test(val)) {
    return { ok: true, sql: val };
  }
  if (/^-?\d+(\.\d+)?$/.test(val)) {
    return { ok: true, sql: val };
  }
  if (/^'(?:''|[^'])*'$/.test(val)) {
    return { ok: true, sql: val };
  }
  // Quote plain string default safely
  return { ok: true, sql: `'${val.replace(/'/g, "''")}'` };
}

export type SqlBuildResult =
  | { ok: true; sql: string; warnings: string[] }
  | { ok: false; error: string };

export function generateCreateTableSql(spec: CreateTableSpec, dialect: SqlDialect): SqlBuildResult {
  const tableCheck = validateSqlIdentifier(spec.tableName);
  if (!tableCheck.ok) return tableCheck;
  if (!Array.isArray(spec.columns) || spec.columns.length === 0) {
    return { ok: false, error: 'Add at least one column.' };
  }

  const seenCols = new Set<string>();
  const pkCols: string[] = [];
  const colDefs: string[] = [];
  const warnings: string[] = [];

  for (const col of spec.columns) {
    const nameCheck = validateSqlIdentifier(col.name);
    if (!nameCheck.ok) return nameCheck;
    const lower = nameCheck.value.toLowerCase();
    if (seenCols.has(lower)) {
      return { ok: false, error: `Duplicate column name: "${nameCheck.value}".` };
    }
    seenCols.add(lower);

    const typeCheck = validateColumnType(col.type);
    if (!typeCheck.ok) return typeCheck;

    const defaultCheck = sanitizeDefaultClause(col.defaultValue);
    if (!defaultCheck.ok) return defaultCheck;

    const parts = [quoteSqlIdentifier(nameCheck.value, dialect), typeCheck.value];
    if (!col.nullable && !col.primaryKey) {
      parts.push('NOT NULL');
    }
    if (defaultCheck.sql !== null) {
      parts.push(`DEFAULT ${defaultCheck.sql}`);
    }
    if (col.primaryKey) {
      pkCols.push(nameCheck.value);
    }
    colDefs.push(`  ${parts.join(' ')}`);
  }

  if (pkCols.length === 1) {
    const idx = spec.columns.findIndex((c) => c.primaryKey);
    colDefs[idx] = `${colDefs[idx]} PRIMARY KEY`;
  } else if (pkCols.length > 1) {
    colDefs.push(`  PRIMARY KEY (${pkCols.map((c) => quoteSqlIdentifier(c, dialect)).join(', ')})`);
  }

  const fks = spec.foreignKeys ?? [];
  for (const fk of fks) {
    if (!fk.column && !fk.refTable && !fk.refColumn) continue;
    const colCheck = validateSqlIdentifier(fk.column);
    if (!colCheck.ok) return colCheck;
    if (!seenCols.has(colCheck.value.toLowerCase())) {
      return { ok: false, error: `Foreign key column "${colCheck.value}" does not exist in table.` };
    }
    const refTableCheck = validateSqlIdentifier(fk.refTable);
    if (!refTableCheck.ok) return refTableCheck;
    const refColCheck = validateSqlIdentifier(fk.refColumn);
    if (!refColCheck.ok) return refColCheck;

    colDefs.push(
      `  FOREIGN KEY (${quoteSqlIdentifier(colCheck.value, dialect)}) REFERENCES ${quoteSqlIdentifier(refTableCheck.value, dialect)}(${quoteSqlIdentifier(refColCheck.value, dialect)})`,
    );
  }

  if (dialect === 'sqlite' && fks.length > 0) {
    warnings.push('SQLite enforces foreign keys only when PRAGMA foreign_keys = ON is enabled for the session.');
  }

  const ifNotExists = spec.ifNotExists ? 'IF NOT EXISTS ' : '';
  const sql = `CREATE TABLE ${ifNotExists}${quoteSqlIdentifier(tableCheck.value, dialect)} (\n${colDefs.join(',\n')}\n);`;
  return { ok: true, sql, warnings };
}

export function generateAddColumnSql(
  tableName: string,
  column: TableColumnDraft,
  dialect: SqlDialect,
): SqlBuildResult {
  const tableCheck = validateSqlIdentifier(tableName);
  if (!tableCheck.ok) return tableCheck;
  const nameCheck = validateSqlIdentifier(column.name);
  if (!nameCheck.ok) return nameCheck;
  const typeCheck = validateColumnType(column.type);
  if (!typeCheck.ok) return typeCheck;
  const defaultCheck = sanitizeDefaultClause(column.defaultValue);
  if (!defaultCheck.ok) return defaultCheck;

  const warnings: string[] = [];
  if (column.primaryKey) {
    return {
      ok: false,
      error: explainUnsupportedAlterOperation('add-primary-key', dialect),
    };
  }
  if (!column.nullable && defaultCheck.sql === null) {
    return {
      ok: false,
      error: 'Adding a NOT NULL column to an existing table requires a DEFAULT value.',
    };
  }
  if (dialect === 'sqlite' && /CURRENT_TIMESTAMP|CURRENT_DATE/i.test(defaultCheck.sql ?? '')) {
    warnings.push('SQLite ALTER TABLE ADD COLUMN does not support non-constant defaults like CURRENT_TIMESTAMP.');
  }

  const parts = [
    `ALTER TABLE ${quoteSqlIdentifier(tableCheck.value, dialect)}`,
    `ADD COLUMN ${quoteSqlIdentifier(nameCheck.value, dialect)} ${typeCheck.value}`,
  ];
  if (!column.nullable) parts.push('NOT NULL');
  if (defaultCheck.sql !== null) parts.push(`DEFAULT ${defaultCheck.sql}`);
  return { ok: true, sql: `${parts.join(' ')};`, warnings };
}

export function generateRenameColumnSql(
  tableName: string,
  oldName: string,
  newName: string,
  dialect: SqlDialect,
): SqlBuildResult {
  const tableCheck = validateSqlIdentifier(tableName);
  if (!tableCheck.ok) return tableCheck;
  const oldCheck = validateSqlIdentifier(oldName);
  if (!oldCheck.ok) return oldCheck;
  const newCheck = validateSqlIdentifier(newName);
  if (!newCheck.ok) return newCheck;
  if (oldCheck.value === newCheck.value) {
    return { ok: false, error: 'New column name must differ from the current column name.' };
  }
  const sql = `ALTER TABLE ${quoteSqlIdentifier(tableCheck.value, dialect)} RENAME COLUMN ${quoteSqlIdentifier(oldCheck.value, dialect)} TO ${quoteSqlIdentifier(newCheck.value, dialect)};`;
  return { ok: true, sql, warnings: [] };
}

export type UnsupportedAlterOperation =
  | 'alter-column-type'
  | 'add-primary-key'
  | 'add-foreign-key'
  | 'alter-nullability';

export function explainUnsupportedAlterOperation(
  operation: UnsupportedAlterOperation,
  dialect: SqlDialect,
): string {
  switch (operation) {
    case 'add-primary-key':
      return `Adding a PRIMARY KEY via ALTER TABLE ADD COLUMN is unsupported in ${dialect}. Create a new table or write a reviewed migration script with a snapshot first.`;
    case 'add-foreign-key':
      return dialect === 'sqlite'
        ? 'SQLite does not support ALTER TABLE ADD CONSTRAINT FOREIGN KEY. Define foreign keys when creating the table or use a reviewed migration.'
        : `Use a reviewed SQL migration to add foreign key constraints on existing ${dialect} tables.`;
    case 'alter-column-type':
      return dialect === 'sqlite'
        ? 'SQLite does not support ALTER COLUMN TYPE in place. The Table Builder will not silently drop and recreate populated tables.'
        : `Changing column types on populated ${dialect} tables can fail or lose data. Write an explicit migration after creating a snapshot.`;
    case 'alter-nullability':
      return dialect === 'sqlite'
        ? 'SQLite does not support changing NOT NULL constraints with ALTER TABLE. Use a reviewed table migration with a recovery snapshot.'
        : `Use a reviewed SQL migration to alter column nullability in ${dialect}.`;
  }
}
