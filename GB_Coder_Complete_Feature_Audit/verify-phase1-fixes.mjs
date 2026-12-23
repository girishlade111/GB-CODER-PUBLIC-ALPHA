import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { optimize } from '../apps/marketing/node_modules/svgo/lib/svgo.js';

const require = createRequire(import.meta.url);

// 1. Verify SVGO + css-select@7.0.0 + domutils@4.1.2 compatibility
const svgInput = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><style>.cls{fill:#0969da}</style><rect class="cls" width="10" height="10"/><g></g></svg>';
const svgRes = optimize(svgInput, { plugins: ['preset-default', 'inlineStyles'] });
assert.ok(svgRes.data.includes('#0969da') || svgRes.data.includes('rect'), `Unexpected SVGO output: ${svgRes.data}`);
assert.ok(!svgRes.data.includes('<g></g>'), 'SVGO preset-default should remove empty <g>');
console.log('PASS: svgo@4.1.0 + css-select@7.0.0 optimize() works:', svgRes.data);

// 2. Verify api/ai/inline-completion.js (BUG-001)
const inlineMod = require('../api/ai/inline-completion.js');
assert.equal(inlineMod.DEFAULT_MODEL, 'gemini-3-flash-preview', 'Default inline model must be gemini-3-flash-preview');
assert.equal(inlineMod.resolveModel(''), 'gemini-3-flash-preview');
assert.equal(inlineMod.resolveModel('gemini-1.5-flash'), 'gemini-3-flash-preview', 'Retired 1.5-flash must fall back to default');
assert.equal(inlineMod.resolveModel('gemini-1.5-pro'), 'gemini-3-flash-preview', 'Retired 1.5-pro must fall back to default');
assert.equal(inlineMod.resolveModel('gemini-3.1-pro-preview'), 'gemini-3.1-pro-preview', 'Valid Gemini model must be respected');
assert.equal(inlineMod.resolveModel('../evil-model'), 'gemini-3-flash-preview', 'Malformed model must fall back safely');

// Mock handler validation checks (no paid API calls)
function makeRes() {
  return {
    statusCode: 200,
    headers: {},
    body: null,
    setHeader(k, v) { this.headers[k] = v; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    end() { return this; },
  };
}
const r400 = makeRes();
await inlineMod({ method: 'POST', headers: {}, socket: { remoteAddress: '127.0.0.1' }, body: { language: 'javascript', prefix: '', suffix: '' } }, r400);
assert.equal(r400.statusCode, 400);

const r401 = makeRes();
await inlineMod({ method: 'POST', headers: {}, socket: { remoteAddress: '127.0.0.1' }, body: { language: 'javascript', prefix: 'const x =', suffix: ';', apiKey: '' } }, r401);
assert.equal(r401.statusCode, 401);

const parsed = inlineMod.parseRequest({ language: 'typescript', prefix: 'const a = ', suffix: ';', model: 'gemini-1.5-flash' });
assert.equal(parsed.request.model, 'gemini-3-flash-preview');
console.log('PASS: api/ai/inline-completion.js model resolution, retired guard, and 400/401 checks');

// 3. Verify GeminiProvider & providerCatalog (BUG-002) via esbuild-less TS read + runtime check
const { readFileSync } = await import('node:fs');
const gp = readFileSync('src/services/ai/providers/geminiProvider.ts', 'utf8');
const pc = readFileSync('src/services/ai/providerCatalog.ts', 'utf8');
assert.ok(!gp.includes("'gemini-1.5-flash'") && !gp.includes("'gemini-1.5-pro'"), 'geminiProvider.ts must not contain retired gemini-1.5 IDs');
assert.ok(!pc.includes("'gemini-1.5-flash'") && !pc.includes("'gemini-1.5-pro'"), 'providerCatalog.ts must not contain retired gemini-1.5 IDs');
assert.ok(!pc.includes("'gemini-2.0-flash-exp'"), 'providerCatalog.ts must not contain obsolete gemini-2.0-flash-exp');
assert.ok(gp.includes("gemini-3-flash-preview") && gp.includes("gemini-3.1-pro-preview"));
assert.ok(pc.includes("gemini-3-flash-preview") && pc.includes("gemini-3.1-pro-preview"));

// Check env override dynamically in fresh module load
process.env.GEMINI_INLINE_MODEL = 'gemini-3.1-pro-preview';
const resolvedPath = require.resolve('../api/ai/inline-completion.js');
delete require.cache[resolvedPath];
const inlineEnv = require('../api/ai/inline-completion.js');
assert.equal(inlineEnv.DEFAULT_MODEL, 'gemini-3.1-pro-preview', 'GEMINI_INLINE_MODEL env override must work');
delete process.env.GEMINI_INLINE_MODEL;
console.log('PASS: GEMINI_INLINE_MODEL env override & retired model removal checks');
