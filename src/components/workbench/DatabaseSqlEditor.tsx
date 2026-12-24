/**
 * Project- & Database-Scoped Monaco SQL Editor (Phase 09 / Issue #160).
 *
 * Isolates query drafts and undo stacks per `(projectId, databaseId)` model URI.
 * Registers schema-aware autocomplete disposed cleanly on unmount/schema change.
 * Highlights error lines only when the engine explicitly reports a line number.
 * Never executes SQL automatically while typing.
 */
import React, { useEffect, useRef } from 'react';
import Editor, { type OnMount } from '@monaco-editor/react';
import type * as Monaco from 'monaco-editor';
import type { DatabaseSchemaInfo, SqlDialect } from '../../services/database/contracts';
import { getSqlAutocompleteSuggestions } from '../../services/database/manifest';

export interface DatabaseSqlEditorProps {
  projectId: string;
  databaseId: string;
  dialect: SqlDialect;
  value: string;
  schema: DatabaseSchemaInfo | null;
  errorMessage?: string | null;
  onChange: (nextValue: string) => void;
  onRunQuery: (sqlToRun: string) => void;
  height?: number;
}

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

export const DatabaseSqlEditor: React.FC<DatabaseSqlEditorProps> = ({
  projectId,
  databaseId,
  dialect,
  value,
  schema,
  errorMessage,
  onChange,
  onRunQuery,
  height = 140,
}) => {
  const monacoRef = useRef<typeof Monaco | null>(null);
  const editorRef = useRef<Monaco.editor.IStandaloneCodeEditor | null>(null);
  const completionDisposableRef = useRef<Monaco.IDisposable | null>(null);
  const onRunQueryRef = useRef(onRunQuery);
  const schemaRef = useRef(schema);
  const dialectRef = useRef(dialect);

  onRunQueryRef.current = onRunQuery;
  schemaRef.current = schema;
  dialectRef.current = dialect;

  const modelUri = buildDatabaseSqlModelUri(projectId, databaseId);

  const registerCompletion = (monaco: typeof Monaco) => {
    completionDisposableRef.current?.dispose();
    completionDisposableRef.current = monaco.languages.registerCompletionItemProvider('sql', {
      triggerCharacters: ['.', ' '],
      provideCompletionItems(model, position) {
        if (model.uri.toString() !== modelUri) {
          return { suggestions: [] };
        }
        const word = model.getWordUntilPosition(position);
        const range = {
          startLineNumber: position.lineNumber,
          endLineNumber: position.lineNumber,
          startColumn: word.startColumn,
          endColumn: word.endColumn,
        };
        const tables = schemaRef.current?.tables ?? [];
        const items = getSqlAutocompleteSuggestions(word.word, dialectRef.current, tables);
        const tableNames = new Set(tables.map((t) => t.name));

        return {
          suggestions: items.map((label) => ({
            label,
            kind: tableNames.has(label)
              ? monaco.languages.CompletionItemKind.Struct
              : label.includes('.')
                ? monaco.languages.CompletionItemKind.Field
                : monaco.languages.CompletionItemKind.Keyword,
            insertText: label,
            range,
          })),
        };
      },
    });
  };

  const handleMount: OnMount = (editor, monaco) => {
    editorRef.current = editor;
    monacoRef.current = monaco;
    registerCompletion(monaco);

    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => {
      const sel = editor.getSelection();
      const model = editor.getModel();
      if (!model) return;
      const selected = sel && !sel.isEmpty() ? model.getValueInRange(sel).trim() : '';
      onRunQueryRef.current(selected || model.getValue());
    });
  };

  useEffect(() => {
    if (monacoRef.current) {
      registerCompletion(monacoRef.current);
    }
    return () => {
      completionDisposableRef.current?.dispose();
      completionDisposableRef.current = null;
    };
  }, [modelUri, schema, dialect]);

  useEffect(() => {
    const monaco = monacoRef.current;
    const editor = editorRef.current;
    const model = editor?.getModel();
    if (!monaco || !model) return;

    const line = extractSqlErrorLine(errorMessage);
    if (!errorMessage || !line || line > model.getLineCount()) {
      monaco.editor.setModelMarkers(model, 'gb-db-sql', []);
      return;
    }
    monaco.editor.setModelMarkers(model, 'gb-db-sql', [
      {
        startLineNumber: line,
        startColumn: 1,
        endLineNumber: line,
        endColumn: model.getLineMaxColumn(line),
        message: errorMessage,
        severity: monaco.MarkerSeverity.Error,
      },
    ]);
  }, [errorMessage, modelUri]);

  useEffect(() => {
    return () => {
      completionDisposableRef.current?.dispose();
      completionDisposableRef.current = null;
      const monaco = monacoRef.current;
      const model = editorRef.current?.getModel();
      if (monaco && model) {
        monaco.editor.setModelMarkers(model, 'gb-db-sql', []);
      }
    };
  }, []);

  return (
    <div
      className="overflow-hidden rounded-[3px] border border-[var(--border)] bg-[var(--background)]"
      data-testid="db-sql-monaco-container"
      data-model-uri={modelUri}
    >
      <Editor
        path={modelUri}
        language="sql"
        value={value}
        height={height}
        keepCurrentModel={false}
        theme="vs-dark"
        onChange={(next) => onChange(next ?? '')}
        onMount={handleMount}
        options={{
          minimap: { enabled: false },
          fontSize: 12,
          lineNumbers: 'on',
          scrollBeyondLastLine: false,
          wordWrap: 'on',
          automaticLayout: true,
          tabSize: 2,
          quickSuggestions: true,
          padding: { top: 6, bottom: 6 },
          ariaLabel: 'Database SQL query editor',
        }}
      />
    </div>
  );
};

export default DatabaseSqlEditor;
