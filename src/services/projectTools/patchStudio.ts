/**
 * Patch Studio service (#100).
 *
 * Parses unified diffs safely (including git headers, renames, new/deleted
 * files, CRLF/LF preservation, and `\ No newline at end of file` markers).
 * Validates target paths against project boundaries, detects overlapping
 * selected hunks and context conflicts against latest editor buffers, applies
 * only selected clean hunks, and returns undo + delete/rename metadata.
 *
 * Provides `computePatchBaseline` so callers can pass a preview-time snapshot
 * to atomic IndexedDB persistence (`saveProjectFiles`) and block silent
 * cross-tab overwrites.
 */

export interface PatchHunkLine {
  kind: 'context' | 'add' | 'remove';
  text: string;
  noTrailingNewline?: boolean;
}

export interface PatchHunk {
  id: string;
  header: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: PatchHunkLine[];
  additions: number;
  deletions: number;
}

export interface ParsedPatchFile {
  id: string;
  oldPath: string;
  newPath: string;
  targetPath: string;
  isNewFile: boolean;
  isDeleteFile: boolean;
  isRename: boolean;
  isBinary?: boolean;
  hunks: PatchHunk[];
  additions: number;
  deletions: number;
  validationError?: string;
}

export interface ParsePatchResult {
  ok: boolean;
  files: ParsedPatchFile[];
  errors: string[];
}

export function isSafePatchTargetPath(raw: string): { ok: boolean; clean: string; error?: string } {
  let clean = (raw || '').trim().replace(/\\/g, '/');
  if (clean.startsWith('a/') || clean.startsWith('b/')) clean = clean.slice(2);
  if (clean === '/dev/null') return { ok: true, clean };
  if (!clean) return { ok: false, clean: '', error: 'Empty target path.' };
  if (clean.startsWith('/') || /^[A-Za-z]:/.test(clean)) {
    return { ok: false, clean, error: `Absolute path rejected: "${clean}".` };
  }
  const parts = clean.split('/');
  for (const part of parts) {
    if (!part || part === '.' || part === '..') {
      return { ok: false, clean, error: `Path traversal rejected: "${clean}".` };
    }
  }
  return { ok: true, clean };
}

export function parseUnifiedDiff(patchText: string): ParsePatchResult {
  const text = (patchText || '').replace(/\r\n/g, '\n');
  if (!text.trim()) {
    return { ok: false, files: [], errors: ['Patch input is empty.'] };
  }
  if (/^GIT binary patch\b|^Binary files .* differ$/m.test(text)) {
    return { ok: false, files: [], errors: ['Binary patches are unsupported and rejected for safety.'] };
  }

  const lines = text.split('\n');
  const files: ParsedPatchFile[] = [];
  const errors: string[] = [];

  let i = 0;
  let fileSeq = 0;
  let pendingRenameFrom: string | null = null;
  let pendingRenameTo: string | null = null;

  const flushRenameOnly = () => {
    if (pendingRenameFrom && pendingRenameTo) {
      const oldCheck = isSafePatchTargetPath(pendingRenameFrom);
      const newCheck = isSafePatchTargetPath(pendingRenameTo);
      fileSeq++;
      files.push({
        id: `patch-file-${fileSeq}`,
        oldPath: oldCheck.clean,
        newPath: newCheck.clean,
        targetPath: newCheck.clean,
        isNewFile: false,
        isDeleteFile: false,
        isRename: true,
        hunks: [],
        additions: 0,
        deletions: 0,
        validationError: !oldCheck.ok ? oldCheck.error : !newCheck.ok ? newCheck.error : undefined,
      });
    }
    pendingRenameFrom = null;
    pendingRenameTo = null;
  };

  while (i < lines.length) {
    const line = lines[i];

    if (line.startsWith('diff --git ')) {
      flushRenameOnly();
      i++;
      continue;
    }
    if (line.startsWith('rename from ')) {
      pendingRenameFrom = line.slice('rename from '.length).trim();
      i++;
      continue;
    }
    if (line.startsWith('rename to ')) {
      pendingRenameTo = line.slice('rename to '.length).trim();
      i++;
      continue;
    }

    if (line.startsWith('--- ')) {
      const oldRaw = line.slice(4).split('\t')[0].trim();
      const nextLine = lines[i + 1] ?? '';
      if (!nextLine.startsWith('+++ ')) {
        errors.push(`Malformed patch header at line ${i + 1}: expected "+++ " after "--- ".`);
        i++;
        continue;
      }
      const newRaw = nextLine.slice(4).split('\t')[0].trim();
      const oldCheck = isSafePatchTargetPath(pendingRenameFrom ?? oldRaw);
      const newCheck = isSafePatchTargetPath(pendingRenameTo ?? newRaw);
      const isNewFile = oldRaw === '/dev/null';
      const isDeleteFile = newRaw === '/dev/null';
      const isRename = Boolean(pendingRenameFrom && pendingRenameTo && pendingRenameFrom !== pendingRenameTo);
      pendingRenameFrom = null;
      pendingRenameTo = null;
      const chosen = isDeleteFile ? oldCheck : newCheck;

      fileSeq++;
      const pf: ParsedPatchFile = {
        id: `patch-file-${fileSeq}`,
        oldPath: oldCheck.clean,
        newPath: newCheck.clean,
        targetPath: chosen.clean,
        isNewFile,
        isDeleteFile,
        isRename,
        hunks: [],
        additions: 0,
        deletions: 0,
        validationError: !oldCheck.ok
          ? oldCheck.error
          : !newCheck.ok
            ? newCheck.error
            : chosen.clean === '/dev/null'
              ? 'Invalid patch target (/dev/null -> /dev/null).'
              : undefined,
      };
      i += 2;

      let hunkSeq = 0;
      while (i < lines.length && lines[i].startsWith('@@ ')) {
        const header = lines[i];
        const m = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(header);
        if (!m) {
          errors.push(`Malformed hunk header "${header}" in ${pf.targetPath || 'unknown file'}.`);
          i++;
          continue;
        }
        hunkSeq++;
        const hunk: PatchHunk = {
          id: `${pf.id}-hunk-${hunkSeq}`,
          header,
          oldStart: Number(m[1]),
          oldCount: m[2] === undefined ? 1 : Number(m[2]),
          newStart: Number(m[3]),
          newCount: m[4] === undefined ? 1 : Number(m[4]),
          lines: [],
          additions: 0,
          deletions: 0,
        };
        i++;
        while (i < lines.length) {
          const hl = lines[i];
          if (hl.startsWith('@@ ') || hl.startsWith('--- ') || hl.startsWith('diff --git ')) break;
          if (hl.startsWith('\\')) {
            if (hunk.lines.length > 0 && /no newline/i.test(hl)) {
              hunk.lines[hunk.lines.length - 1].noTrailingNewline = true;
            }
            i++;
            continue;
          }
          if (hl.startsWith('+')) {
            hunk.lines.push({ kind: 'add', text: hl.slice(1) });
            hunk.additions++;
            pf.additions++;
          } else if (hl.startsWith('-')) {
            hunk.lines.push({ kind: 'remove', text: hl.slice(1) });
            hunk.deletions++;
            pf.deletions++;
          } else if (hl.startsWith(' ')) {
            hunk.lines.push({ kind: 'context', text: hl.slice(1) });
          } else if (hl === '' && i === lines.length - 1) {
            break;
          } else {
            errors.push(`Unexpected line inside hunk "${header}": "${hl.slice(0, 40)}".`);
            break;
          }
          i++;
        }
        pf.hunks.push(hunk);
      }

      if (pf.hunks.length === 0 && !pf.isNewFile && !pf.isDeleteFile && !pf.isRename) {
        errors.push(`No hunks found for file "${pf.targetPath}".`);
      }
      files.push(pf);
    } else {
      i++;
    }
  }

  flushRenameOnly();

  if (files.length === 0 && errors.length === 0) {
    errors.push('No unified diff hunks found (expected "--- ", "+++ ", and "@@ -a,b +c,d @@").');
  }
  return { ok: files.length > 0 && errors.length === 0, files, errors };
}

export type HunkCheckStatus = 'clean' | 'conflict' | 'unsupported' | 'unselected';

export interface HunkCheckResult {
  hunkId: string;
  filePath: string;
  status: HunkCheckStatus;
  reason?: string;
  matchLine?: number;
}

export interface PatchApplicationResult {
  ok: boolean;
  hunkChecks: HunkCheckResult[];
  updatedFiles: Record<string, string>;
  createdFiles: string[];
  deletedFiles: string[];
  renamedFiles: Array<{ from: string; to: string }>;
  undoSnapshot: Record<string, string | null>;
  conflicts: HunkCheckResult[];
  appliedCount: number;
}

function splitContentLines(original: string): { lines: string[]; eol: '\r\n' | '\n'; hadTrailingNewline: boolean } {
  const eol: '\r\n' | '\n' = original.includes('\r\n') ? '\r\n' : '\n';
  const normalized = original.replace(/\r\n/g, '\n');
  if (normalized === '') {
    return { lines: [], eol, hadTrailingNewline: false };
  }
  const hadTrailingNewline = normalized.endsWith('\n');
  const trimmed = hadTrailingNewline ? normalized.slice(0, -1) : normalized;
  return { lines: trimmed.split('\n'), eol, hadTrailingNewline };
}

function joinContentLines(lines: string[], eol: '\r\n' | '\n', trailingNewline: boolean): string {
  if (lines.length === 0) return '';
  return lines.join(eol) + (trailingNewline ? eol : '');
}

function findHunkStart(srcLines: string[], hunk: PatchHunk): { index: number; exact: boolean } | null {
  const expected = hunk.lines.filter((l) => l.kind !== 'add').map((l) => l.text);
  if (expected.length === 0) {
    const idx = Math.max(0, Math.min(srcLines.length, hunk.oldStart));
    return { index: idx, exact: true };
  }

  const matchesAt = (start: number): boolean => {
    if (start < 0 || start + expected.length > srcLines.length) return false;
    for (let j = 0; j < expected.length; j++) {
      if (srcLines[start + j] !== expected[j]) return false;
    }
    return true;
  };

  const preferred = Math.max(0, hunk.oldStart - 1);
  if (matchesAt(preferred)) return { index: preferred, exact: true };

  for (let start = 0; start <= srcLines.length - expected.length; start++) {
    if (matchesAt(start)) return { index: start, exact: false };
  }
  return null;
}

/**
 * Evaluates and applies selected hunks against `latestBuffers` (falling back
 * to `persistedFiles`). Refuses to modify any file that contains a selected
 * conflicting/overlapping/unsupported hunk or validation error.
 */
export function evaluateAndApplyPatch(params: {
  persistedFiles: Array<{ path: string; content: string }>;
  latestBuffers?: Record<string, string>;
  parsedFiles: ParsedPatchFile[];
  selectedHunkIds: Set<string>;
  selectedFileIds?: Set<string>;
  dryRun?: boolean;
}): PatchApplicationResult {
  const currentMap = new Map<string, string>();
  for (const f of params.persistedFiles) {
    currentMap.set(f.path.replace(/\\/g, '/'), f.content ?? '');
  }
  if (params.latestBuffers) {
    for (const [p, content] of Object.entries(params.latestBuffers)) {
      currentMap.set(p.replace(/\\/g, '/'), content);
    }
  }

  const hunkChecks: HunkCheckResult[] = [];
  const conflicts: HunkCheckResult[] = [];
  const updatedFiles: Record<string, string> = {};
  const createdFiles: string[] = [];
  const deletedFiles: string[] = [];
  const renamedFiles: Array<{ from: string; to: string }> = [];
  const undoSnapshot: Record<string, string | null> = {};
  let appliedCount = 0;

  // Detect duplicate target sections in one patch
  const seenTargets = new Map<string, number>();
  for (const pf of params.parsedFiles) {
    const key = pf.targetPath.toLowerCase();
    seenTargets.set(key, (seenTargets.get(key) ?? 0) + 1);
  }

  for (const pf of params.parsedFiles) {
    const fileExplicitlySelected = params.selectedFileIds ? params.selectedFileIds.has(pf.id) : false;

    // Rename-only patch (no hunks)
    if (pf.isRename && pf.hunks.length === 0) {
      if (!fileExplicitlySelected) continue;
      if (pf.validationError) {
        const chk: HunkCheckResult = {
          hunkId: pf.id,
          filePath: pf.targetPath,
          status: 'unsupported',
          reason: pf.validationError,
        };
        hunkChecks.push(chk);
        conflicts.push(chk);
        continue;
      }
      if (!currentMap.has(pf.oldPath)) {
        const chk: HunkCheckResult = {
          hunkId: pf.id,
          filePath: pf.oldPath,
          status: 'conflict',
          reason: `Rename source "${pf.oldPath}" does not exist.`,
        };
        hunkChecks.push(chk);
        conflicts.push(chk);
        continue;
      }
      if (currentMap.has(pf.newPath)) {
        const chk: HunkCheckResult = {
          hunkId: pf.id,
          filePath: pf.newPath,
          status: 'conflict',
          reason: `Rename destination "${pf.newPath}" already exists.`,
        };
        hunkChecks.push(chk);
        conflicts.push(chk);
        continue;
      }
      if (!params.dryRun) {
        const content = currentMap.get(pf.oldPath)!;
        undoSnapshot[pf.oldPath] = content;
        undoSnapshot[pf.newPath] = null;
        renamedFiles.push({ from: pf.oldPath, to: pf.newPath });
        appliedCount++;
      }
      continue;
    }

    const selected = pf.hunks.filter((h) => params.selectedHunkIds.has(h.id));
    if (selected.length === 0 && !(pf.isNewFile && pf.hunks.length === 0 && fileExplicitlySelected)) {
      for (const h of pf.hunks) {
        hunkChecks.push({ hunkId: h.id, filePath: pf.targetPath, status: 'unselected' });
      }
      continue;
    }

    if (pf.validationError) {
      for (const h of selected) {
        const chk: HunkCheckResult = {
          hunkId: h.id,
          filePath: pf.targetPath,
          status: 'unsupported',
          reason: pf.validationError,
        };
        hunkChecks.push(chk);
        conflicts.push(chk);
      }
      continue;
    }

    if ((seenTargets.get(pf.targetPath.toLowerCase()) ?? 0) > 1) {
      for (const h of selected) {
        const chk: HunkCheckResult = {
          hunkId: h.id,
          filePath: pf.targetPath,
          status: 'conflict',
          reason: `Multiple patch sections target "${pf.targetPath}". Split them into separate patches to avoid ambiguity.`,
        };
        hunkChecks.push(chk);
        conflicts.push(chk);
      }
      continue;
    }

    const exists = currentMap.has(pf.targetPath);
    if (!exists && !pf.isNewFile) {
      for (const h of selected) {
        const chk: HunkCheckResult = {
          hunkId: h.id,
          filePath: pf.targetPath,
          status: 'conflict',
          reason: `Target file "${pf.targetPath}" does not exist in active project.`,
        };
        hunkChecks.push(chk);
        conflicts.push(chk);
      }
      continue;
    }

    if (exists && pf.isNewFile) {
      for (const h of selected) {
        const chk: HunkCheckResult = {
          hunkId: h.id,
          filePath: pf.targetPath,
          status: 'conflict',
          reason: `Target file "${pf.targetPath}" already exists (patch marks it as a new file).`,
        };
        hunkChecks.push(chk);
        conflicts.push(chk);
      }
      continue;
    }

    // Empty new file
    if (pf.isNewFile && pf.hunks.length === 0) {
      if (!params.dryRun) {
        undoSnapshot[pf.targetPath] = null;
        updatedFiles[pf.targetPath] = '';
        createdFiles.push(pf.targetPath);
        appliedCount++;
      }
      continue;
    }

    const original = exists ? currentMap.get(pf.targetPath)! : '';
    const parsedContent = exists && !pf.isNewFile
      ? splitContentLines(original)
      : { lines: [] as string[], eol: '\n' as const, hadTrailingNewline: true };
    const srcLines = parsedContent.lines;
    const matched: Array<{ hunk: PatchHunk; index: number; oldLen: number; replacement: string[]; endsNoNewline: boolean }> = [];
    let fileHasConflict = false;

    for (const h of pf.hunks) {
      if (!params.selectedHunkIds.has(h.id)) {
        hunkChecks.push({ hunkId: h.id, filePath: pf.targetPath, status: 'unselected' });
        continue;
      }
      const found = findHunkStart(srcLines, h);
      if (!found) {
        fileHasConflict = true;
        const chk: HunkCheckResult = {
          hunkId: h.id,
          filePath: pf.targetPath,
          status: 'conflict',
          reason: `Context mismatch in "${pf.targetPath}" near line ${h.oldStart} (checked latest editor buffer).`,
        };
        hunkChecks.push(chk);
        conflicts.push(chk);
      } else {
        const oldLen = h.lines.filter((l) => l.kind !== 'add').length;
        const newLineObjs = h.lines.filter((l) => l.kind !== 'remove');
        const endsNoNewline = Boolean(
          newLineObjs.length > 0 && newLineObjs[newLineObjs.length - 1].noTrailingNewline,
        );
        matched.push({
          hunk: h,
          index: found.index,
          oldLen,
          replacement: newLineObjs.map((l) => l.text),
          endsNoNewline,
        });
      }
    }

    // Check overlapping selected hunks before marking clean or applying
    const sortedAsc = [...matched].sort((a, b) => a.index - b.index);
    const overlappingIds = new Set<string>();
    for (let k = 1; k < sortedAsc.length; k++) {
      const prev = sortedAsc[k - 1];
      const cur = sortedAsc[k];
      const prevEnd = prev.index + Math.max(prev.oldLen, 0);
      if (cur.index < prevEnd || (prev.oldLen === 0 && cur.oldLen === 0 && cur.index === prev.index)) {
        overlappingIds.add(prev.hunk.id);
        overlappingIds.add(cur.hunk.id);
      }
    }
    if (overlappingIds.size > 0) fileHasConflict = true;

    for (const m of matched) {
      if (overlappingIds.has(m.hunk.id)) {
        const chk: HunkCheckResult = {
          hunkId: m.hunk.id,
          filePath: pf.targetPath,
          status: 'conflict',
          reason: `Hunk overlaps another selected hunk in "${pf.targetPath}" near line ${m.index + 1}.`,
          matchLine: m.index + 1,
        };
        hunkChecks.push(chk);
        conflicts.push(chk);
      } else {
        hunkChecks.push({
          hunkId: m.hunk.id,
          filePath: pf.targetPath,
          status: 'clean',
          matchLine: m.index + 1,
        });
      }
    }

    if (fileHasConflict || matched.length === 0 || params.dryRun) continue;

    // Handle full file deletion when all hunks selected and isDeleteFile
    if (pf.isDeleteFile && selected.length === pf.hunks.length) {
      const remaining = [...srcLines];
      matched.sort((a, b) => b.index - a.index);
      for (const m of matched) {
        remaining.splice(m.index, m.oldLen, ...m.replacement);
        appliedCount++;
      }
      if (remaining.length === 0) {
        undoSnapshot[pf.targetPath] = original;
        deletedFiles.push(pf.targetPath);
        continue;
      }
      undoSnapshot[pf.targetPath] = original;
      updatedFiles[pf.targetPath] = joinContentLines(remaining, parsedContent.eol, parsedContent.hadTrailingNewline);
      continue;
    }

    // Apply from bottom to top so earlier line indices remain valid.
    matched.sort((a, b) => b.index - a.index);
    const nextLines = [...srcLines];
    let trailingNewline = parsedContent.hadTrailingNewline;
    const totalSrcEnd = srcLines.length;
    for (const m of matched) {
      const touchesEof = m.index + m.oldLen >= totalSrcEnd;
      if (touchesEof && m.endsNoNewline) {
        trailingNewline = false;
      }
      nextLines.splice(m.index, m.oldLen, ...m.replacement);
      appliedCount++;
    }
    undoSnapshot[pf.targetPath] = exists ? original : null;
    if (!exists) createdFiles.push(pf.targetPath);
    if (pf.isRename && pf.oldPath !== pf.newPath && currentMap.has(pf.oldPath)) {
      undoSnapshot[pf.oldPath] = currentMap.get(pf.oldPath)!;
      renamedFiles.push({ from: pf.oldPath, to: pf.newPath });
    }
    updatedFiles[pf.targetPath] = joinContentLines(nextLines, parsedContent.eol, trailingNewline);
  }

  return {
    ok: conflicts.length === 0,
    hunkChecks,
    updatedFiles,
    createdFiles,
    deletedFiles,
    renamedFiles,
    undoSnapshot,
    conflicts,
    appliedCount,
  };
}

/**
 * Computes a preview-time content baseline map covering every file targeted by
 * `parsedFiles` (plus all persisted files) for atomic optimistic conflict checks.
 */
export function computePatchBaseline(
  persistedFiles: Array<{ path: string; content: string }>,
): Map<string, string> {
  const baseline = new Map<string, string>();
  for (const f of persistedFiles) {
    baseline.set(f.path.replace(/\\/g, '/'), f.content ?? '');
  }
  return baseline;
}

/**
 * Reconstructs a clean unified diff containing only the currently selected hunks.
 */
export function buildSelectedUnifiedDiff(
  parsedFiles: ParsedPatchFile[],
  selectedHunkIds: Set<string>,
): string {
  const out: string[] = [];
  for (const pf of parsedFiles) {
    const selected = pf.hunks.filter((h) => selectedHunkIds.has(h.id));
    if (selected.length === 0) continue;
    out.push(`--- ${pf.isNewFile ? '/dev/null' : `a/${pf.oldPath}`}`);
    out.push(`+++ ${pf.isDeleteFile ? '/dev/null' : `b/${pf.newPath}`}`);
    for (const h of selected) {
      out.push(h.header);
      for (const l of h.lines) {
        out.push(`${l.kind === 'add' ? '+' : l.kind === 'remove' ? '-' : ' '}${l.text}`);
        if (l.noTrailingNewline) out.push('\\ No newline at end of file');
      }
    }
  }
  return out.join('\n');
}
