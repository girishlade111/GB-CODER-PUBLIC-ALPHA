import assert from 'node:assert/strict';
import {
  clampHistoryPage,
  formatHistoryDate,
  getHistoryDownloadFilename,
  getHistoryMimeType,
  getHistoryTimestamp,
  isSupportedHistoryLanguage,
  isValidCodeFile,
  isValidHistoryItem,
  parseCodeHistoryRaw,
  removeCodeFileFromRawHistory,
} from '../src/components/history/codeHistoryUtils.ts';

let passed = 0;

function test(name, fn) {
  fn();
  passed += 1;
  console.log(`PASS: ${name}`);
}

const validHtml = {
  id: 'h-1',
  title: 'index',
  language: 'html',
  code_content: '<main>Hello</main>',
  created_at: '2026-12-01T10:00:00.000Z',
};

const validCss = {
  id: 'c-1',
  title: 'styles.css',
  language: 'css',
  code_content: 'body { color: #222; }',
  created_at: '2026-12-02T10:00:00.000Z',
};

const validJs = {
  id: 'j-1',
  title: 'debounce',
  language: 'javascript',
  code_content: 'export const debounce = (fn) => fn;',
  created_at: '2026-12-03T10:00:00.000Z',
};

// Issue #142: Runtime validation & non-destructive recovery
test('#142 empty/null storage returns clean empty state', () => {
  assert.deepEqual(parseCodeHistoryRaw(null), {
    files: [],
    invalidEntryCount: 0,
    hasMalformedStorage: false,
    storageWarning: null,
  });
  assert.deepEqual(parseCodeHistoryRaw('[]'), {
    files: [],
    invalidEntryCount: 0,
    hasMalformedStorage: false,
    storageWarning: null,
  });
});

test('#142 malformed JSON is rejected safely with warning', () => {
  const res = parseCodeHistoryRaw('{invalid-json');
  assert.equal(res.files.length, 0);
  assert.equal(res.hasMalformedStorage, true);
  assert.equal(res.invalidEntryCount, 0);
  assert.match(res.storageWarning || '', /could not be parsed/i);
});

test('#142 non-array JSON payloads are rejected safely', () => {
  for (const raw of ['{}', 'null', '"raw string"', '42', 'true']) {
    const res = parseCodeHistoryRaw(raw);
    assert.equal(res.files.length, 0);
    assert.equal(res.hasMalformedStorage, true);
    assert.ok(res.storageWarning);
  }
});

test('#142 mixed valid and invalid array preserves valid records and counts skipped entries', () => {
  const mixed = [
    validHtml,
    null,
    'bad',
    { id: 'x', title: 'Missing lang', code_content: 'a', created_at: '2026-12-01' },
    { id: 'y', title: 'Bad lang', language: 'python', code_content: 'print(1)', created_at: '2026-12-01' },
    { id: 'z', title: 'Missing content', language: 'css', created_at: '2026-12-01' },
    { id: '', title: 'Empty id', language: 'html', code_content: '<p/>', created_at: '2026-12-01' },
    { id: 'w', title: 'Missing date', language: 'javascript', code_content: '1' },
    validJs,
  ];
  const res = parseCodeHistoryRaw(JSON.stringify(mixed));
  assert.equal(res.files.length, 2);
  assert.equal(res.files[0].id, 'h-1');
  assert.equal(res.files[1].id, 'j-1');
  assert.equal(res.invalidEntryCount, 7);
  assert.equal(res.hasMalformedStorage, false);
  assert.match(res.storageWarning || '', /7 invalid history entries/i);
});

test('#142 deleting one valid entry from mixed array preserves invalid entries verbatim', () => {
  const broken = { id: 'broken', bad: true };
  const raw = JSON.stringify([validHtml, broken, validJs]);
  const res = removeCodeFileFromRawHistory(raw, 'h-1');
  assert.equal(res.ok, true);
  const parsed = JSON.parse(res.nextRaw);
  assert.equal(parsed.length, 2);
  assert.deepEqual(parsed[0], broken);
  assert.equal(parsed[1].id, 'j-1');
});

test('#142 delete refuses to overwrite malformed or non-array raw storage', () => {
  assert.equal(removeCodeFileFromRawHistory('{broken', 'h-1').ok, false);
  assert.equal(removeCodeFileFromRawHistory('{}', 'h-1').ok, false);
  assert.equal(removeCodeFileFromRawHistory(null, 'h-1').ok, false);
});

test('#142 invalid dates do not crash timestamp or formatting helpers', () => {
  assert.equal(getHistoryTimestamp('not-a-date'), 0);
  assert.equal(formatHistoryDate('not-a-date'), 'Unknown date');
  assert.ok(getHistoryTimestamp(validHtml.created_at) > 0);
  assert.equal(isValidCodeFile(validCss), true);
  assert.equal(isValidCodeFile({ ...validCss, language: 'ruby' }), false);
  assert.equal(isValidHistoryItem({ id: 'a', timestamp: 1, operation: 'explain', language: 'html', codePreview: 'x', result: { explanation: 'ok' } }), true);
  assert.equal(isValidHistoryItem({ id: 'a', timestamp: NaN }), false);
});

// Issue #143: Pagination clamping
test('#143 clampHistoryPage bounds page numbers safely across filter/delete shrinks', () => {
  assert.equal(clampHistoryPage(1, 0, 10), 1);
  assert.equal(clampHistoryPage(3, 0, 10), 1);
  assert.equal(clampHistoryPage(2, 10, 10), 1);
  assert.equal(clampHistoryPage(2, 11, 10), 2);
  assert.equal(clampHistoryPage(5, 11, 10), 2);
  assert.equal(clampHistoryPage(0, 25, 10), 1);
  assert.equal(clampHistoryPage(-2, 25, 10), 1);
  assert.equal(clampHistoryPage(Number.NaN, 25, 10), 1);
});

// Issue #144: Supported language gating
test('#144 isSupportedHistoryLanguage accepts only html, css, javascript', () => {
  assert.equal(isSupportedHistoryLanguage('html'), true);
  assert.equal(isSupportedHistoryLanguage('css'), true);
  assert.equal(isSupportedHistoryLanguage('javascript'), true);
  assert.equal(isSupportedHistoryLanguage('typescript'), false);
  assert.equal(isSupportedHistoryLanguage('python'), false);
  assert.equal(isSupportedHistoryLanguage(null), false);
});

// Issue #145: Download filename & MIME normalization
test('#145 getHistoryDownloadFilename normalizes all required cases without duplicates', () => {
  assert.equal(getHistoryDownloadFilename('debounce', 'javascript'), 'debounce.js');
  assert.equal(getHistoryDownloadFilename('debounce.js', 'javascript'), 'debounce.js');
  assert.equal(getHistoryDownloadFilename('debounce.JS', 'javascript'), 'debounce.js');
  assert.equal(getHistoryDownloadFilename('debounce.javascript', 'javascript'), 'debounce.js');
  assert.equal(getHistoryDownloadFilename('debounce.js.javascript', 'javascript'), 'debounce.js');
  assert.equal(getHistoryDownloadFilename('styles', 'css'), 'styles.css');
  assert.equal(getHistoryDownloadFilename('styles.css', 'css'), 'styles.css');
  assert.equal(getHistoryDownloadFilename('styles.CSS', 'css'), 'styles.css');
  assert.equal(getHistoryDownloadFilename('index', 'html'), 'index.html');
  assert.equal(getHistoryDownloadFilename('index.html', 'html'), 'index.html');
  assert.equal(getHistoryDownloadFilename('index.HTML', 'html'), 'index.html');
  assert.equal(getHistoryDownloadFilename('', 'javascript'), 'snippet.js');
  assert.equal(getHistoryDownloadFilename('   ', 'css'), 'snippet.css');
  assert.equal(getHistoryDownloadFilename('.javascript', 'javascript'), 'snippet.js');
  assert.equal(getHistoryDownloadFilename('dir/bad:name?', 'html'), 'dir-bad-name-.html');
});

test('#145 getHistoryMimeType returns appropriate MIME types', () => {
  assert.equal(getHistoryMimeType('html'), 'text/html;charset=utf-8');
  assert.equal(getHistoryMimeType('css'), 'text/css;charset=utf-8');
  assert.equal(getHistoryMimeType('javascript'), 'text/javascript;charset=utf-8');
});

console.log(`\nALL ${passed} CODE HISTORY UNIT TESTS PASSED`);
