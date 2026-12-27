/**
 * Patch Studio service (#100).
 *
 * Parses unified diffs safely, validates target paths against project boundaries,
 * checks hunk context against the latest editor buffers (never overwriting
 * unsaved edits with stale disk state), applies only selected clean hunks, and
 * returns an undo snapshot. Never writes to connected local folders silently.
 */

export interface PatchHunkLine {
  kind: 'context' | 'add' | 'remove';
  text: string;
}

export interface PatchHunk {
  id: string;
  header: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: PatchHunkLine[];
}

export interface ParsedPatchFile {
  id: string;
  oldPath: string;
  newPath: string;
  targetPath: string;
  isNewFile: boolean;
  isDeleteFile: boolean;
  hunks: PatchHunk[];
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
  while (i < lines.length) {
    const line = lines[i];
    if (line.startsWith('--- ')) {
      const oldRaw = line.slice(4).split('\t')[0].trim();
      const nextLine = lines[i + 1] ?? '';
      if (!nextLine.startsWith('+++ ')) {
        errors.push(`Malformed patch header at line ${i + 1}: expected "+++ " after "--- ".`);
        i++;
        continue;
      }
      const newRaw = nextLine.slice(4).split('\t')[0].trim();
      const oldCheck = isSafePatchTargetPath(oldRaw);
      const newCheck = isSafePatchTargetPath(newRaw);
      const isNewFile = oldRaw === '/dev/null';
      const isDeleteFile = newRaw === '/dev/null';
      const chosen = isDeleteFile ? oldCheck : newCheck;

      fileSeq++;
      const pf: ParsedPatchFile = {
        id: `patch-file-${fileSeq}`,
        oldPath: oldCheck.clean,
        newPath: newCheck.clean,
        targetPath: chosen.clean,
        isNewFile,
        isDeleteFile,
        hunks: [],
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
        };
        i++;
        while (i < lines.length) {
          const hl = lines[i];
          if (hl.startsWith('@@ ') || hl.startsWith('--- ') || hl.startsWith('diff --git ')) break;
          if (hl.startsWith('\\')) {
            i++;
            continue;
          }
          if (hl.startsWith('+')) {
            hunk.lines.push({ kind: 'add', text: hl.slice(1) });
          } else if (hl.startsWith('-')) {
            hunk.lines.push({ kind: 'remove', text: hl.slice(1) });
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
      files.push(pf);
    } else {
      i++;
    }
  }

  if (files.length === 0 && errors.length === 0) {
    errors.push('No unified diff hunks found (expected "--- ", "+++ ", and "@@ -a,b +c,d @@").');
  }
  return { ok: files.length > 0 && errors.length === 0, files, errors };
}

export interface HunkCheckResult {
  hunkId: string;
  filePath: string;
  status: 'clean' | 'conflict' | 'unselected';
  reason?: string;
  matchLine?: number;
}

export interface PatchApplicationResult {
  ok: boolean;
  hunkChecks: HunkCheckResult[];
  updatedFiles: Record<string, string>;
  undoSnapshot: Record<string, string | null>;
  conflicts: HunkCheckResult[];
  appliedCount: number;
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
 * conflicting hunk or validation error.
 */
export function evaluateAndApplyPatch(params: {
  persistedFiles: Array<{ path: string; content: string }>;
  latestBuffers?: Record<string, string>;
  parsedFiles: ParsedPatchFile[];
  selectedHunkIds: Set<string>;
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
  const undoSnapshot: Record<string, string | null> = {};
  let appliedCount = 0;

  for (const pf of params.parsedFiles) {
    const selected = pf.hunks.filter((h) => params.selectedHunkIds.has(h.id));
    if (selected.length === 0) {
      for (const h of pf.hunks) {
        hunkChecks.push({ hunkId: h.id, filePath: pf.targetPath, status: 'unselected' });
      }
      continue;
    }
    if (pf.validationError) {
      for (const h of selected) {
        const chk: HunkCheckResult = { hunkId: h.id, filePath: pf.targetPath, status: 'conflict', reason: pf.validationError };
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

    const original = exists ? currentMap.get(pf.targetPath)! : '';
    const srcLines = original === '' && pf.isNewFile ? [] : original.replace(/\r\n/g, '\n').split('\n');
    const matched: Array<{ hunk: PatchHunk; index: number; oldLen: number; replacement: string[] }> = [];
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
        hunkChecks.push({
          hunkId: h.id,
          filePath: pf.targetPath,
          status: 'clean',
          matchLine: found.index + 1,
        });
        matched.push({
          hunk: h,
          index: found.index,
          oldLen: h.lines.filter((l) => l.kind !== 'add').length,
          replacement: h.lines.filter((l) => l.kind !== 'remove').map((l) => l.text),
        });
      }
    }

    if (fileHasConflict || matched.length === 0 || params.dryRun) continue;

    // Apply from bottom to top so earlier line indices remain valid.
    matched.sort((a, b) => b.index - a.index);
    const nextLines = [...srcLines];
    for (const m of matched) {
      nextLines.splice(m.index, m.oldLen, ...m.replacement);
      appliedCount++;
    }
    undoSnapshot[pf.targetPath] = exists ? original : null;
    updatedFiles[pf.targetPath] = nextLines.join('\n');
  }

  return {
    ok: conflicts.length === 0,
    hunkChecks,
    updatedFiles,
    undoSnapshot,
    conflicts,
    appliedCount,
  };
}
