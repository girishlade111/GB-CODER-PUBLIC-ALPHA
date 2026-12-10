import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { test } from 'node:test';

// Operator keys exist in the environment on purpose: the whole point of this
// suite is that they are NEVER used as a fallback for a caller-supplied key.
process.env.INCEPTION_API_KEY = 'operator-inception-secret';
process.env.ATRIA_API_KEY = 'operator-atria-secret';
process.env.NVIDIA_API_KEY = 'operator-nvidia-secret';
process.env.GEMINI_API_KEY = 'operator-gemini-secret';
delete process.env.VERCEL;
delete process.env.VERCEL_ENV;

const require = createRequire(import.meta.url);
const axios = require('axios');

let axiosCalls = [];
let axiosResponder = async () => ({
  status: 200,
  data: { choices: [{ message: { content: '{"file":"html","fixedCode":"<p>x</p>","explanation":"ok"}' } }] },
});
axios.post = async (url, data, config) => {
  axiosCalls.push({ url, data, config });
  return axiosResponder(url, data, config);
};

const { GoogleGenerativeAI } = require('@google/generative-ai');
let geminiModelCalls = 0;
GoogleGenerativeAI.prototype.getGenerativeModel = function getGenerativeModel() {
  geminiModelCalls += 1;
  return {
    generateContent: async () => ({ response: { text: () => '```html\n<div>hi</div>\n```' } }),
  };
};

const aiHandler = require('../api/ai.js');
const inlineHandler = require('../api/ai/inline-completion.js');
const visionHandler = require('../api/vision-to-code.js');
const healthHandler = require('../api/health.js');

let ipSeq = 0;
const mockRes = () => {
  const res = {
    headers: {},
    statusCode: 200,
    body: undefined,
    setHeader(k, v) { this.headers[k] = v; return this; },
    status(code) { this.statusCode = code; return this; },
    json(obj) { this.body = obj; return this; },
    send(text) { this.body = text; return this; },
    write() { return true; },
    end() { return this; },
    writableEnded: false,
  };
  return res;
};
const mockReq = (body) => ({
  method: 'POST',
  body,
  headers: {},
  socket: { remoteAddress: `10.0.0.${(ipSeq += 1)}` },
  on() {},
});

test('getProviderConfig never falls back to operator env keys', () => {
  assert.equal(aiHandler.getProviderConfig('inception', undefined), null);
  assert.equal(aiHandler.getProviderConfig('inception', ''), null);
  assert.equal(aiHandler.getProviderConfig('inception', '   '), null);
  assert.equal(aiHandler.getProviderConfig('inception', 'short'), null);
  assert.equal(aiHandler.getProviderConfig('inception', 'has space in key'), null);
  assert.equal(aiHandler.getProviderConfig(undefined, 'user-key-123456'), null);
  assert.equal(aiHandler.getProviderConfig('openai', 'user-key-123456'), null);
  assert.equal(aiHandler.getProviderConfig('evil', 'user-key-123456'), null);
  const cfg = aiHandler.getProviderConfig('inception', 'user-key-123456');
  assert.equal(cfg.apiKey, 'user-key-123456');
  assert.match(cfg.invokeUrl, /^https:\/\/api\.inceptionlabs\.ai\//);
});

test('/api/ai rejects missing/malformed key before any upstream call', async () => {
  for (const apiKey of [undefined, '', '   ', 'short', 'bad key with spaces']) {
    axiosCalls = [];
    const res = mockRes();
    await aiHandler(mockReq({ feature: 'explain', provider: 'inception', apiKey, code: 'x' }), res);
    assert.equal(res.statusCode, 401, `apiKey=${JSON.stringify(apiKey)}`);
    assert.equal(axiosCalls.length, 0);
  }
});

test('/api/ai rejects unsupported or missing provider before any upstream call', async () => {
  for (const provider of [undefined, '', 'openai', 'anthropic', '../../etc']) {
    axiosCalls = [];
    const res = mockRes();
    await aiHandler(mockReq({ feature: 'explain', provider, apiKey: 'user-key-123456', code: 'x' }), res);
    assert.equal(res.statusCode, 400, `provider=${JSON.stringify(provider)}`);
    assert.equal(axiosCalls.length, 0);
  }
});

test('/api/ai sends a legitimate BYOK key only to the named provider', async () => {
  axiosResponder = async () => ({
    status: 200,
    data: { choices: [{ message: { content: 'plain explanation' } }] },
  });
  axiosCalls = [];
  const res = mockRes();
  await aiHandler(
    mockReq({ feature: 'explain', provider: 'nvidia', apiKey: 'user-nvidia-key-99', code: 'x' }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(axiosCalls.length, 1);
  assert.match(axiosCalls[0].url, /^https:\/\/integrate\.api\.nvidia\.com\//);
  assert.equal(axiosCalls[0].config.headers.Authorization, 'Bearer user-nvidia-key-99');
  assert.equal(axiosCalls[0].config.maxRedirects, 0);
});

test('/api/ai never echoes the user key or upstream body in errors', async () => {
  axiosResponder = async () => ({ status: 500, data: { error: 'boom user-nvidia-key-99 leaked' } });
  const res = mockRes();
  await aiHandler(
    mockReq({ feature: 'explain', provider: 'nvidia', apiKey: 'user-nvidia-key-99', code: 'x' }),
    res,
  );
  assert.equal(res.statusCode, 502);
  assert.doesNotMatch(JSON.stringify(res.body), /user-nvidia-key-99|boom/);
  axiosResponder = async () => ({
    status: 200,
    data: { choices: [{ message: { content: '{"file":"html","fixedCode":"<p>x</p>","explanation":"ok"}' } }] },
  });
});

test('inline completion requires a user Gemini key (no env fallback)', async () => {
  geminiModelCalls = 0;
  for (const body of [
    { language: 'javascript', prefix: 'const a =', suffix: '' },
    { language: 'javascript', prefix: 'const a =', suffix: '', apiKey: '' },
    { language: 'javascript', prefix: 'const a =', suffix: '', apiKey: 'short' },
  ]) {
    const res = mockRes();
    await inlineHandler(mockReq(body), res);
    assert.equal(res.statusCode, 401);
  }
  assert.equal(geminiModelCalls, 0);
});

test('inline completion accepts a legitimate BYOK key', async () => {
  geminiModelCalls = 0;
  const res = mockRes();
  await inlineHandler(
    mockReq({ language: 'javascript', prefix: 'const a =', suffix: '', apiKey: 'user-gemini-key-123' }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(geminiModelCalls, 1);
});

test('vision-to-code requires a user Gemini key (no env fallback)', async () => {
  geminiModelCalls = 0;
  const res = mockRes();
  await visionHandler(
    mockReq({ imageBase64: 'aGVsbG8=', mimeType: 'image/png', framework: 'html-tailwind' }),
    res,
  );
  assert.equal(res.statusCode, 401);
  assert.equal(geminiModelCalls, 0);
});

test('vision-to-code accepts a legitimate BYOK key', async () => {
  const res = mockRes();
  await visionHandler(
    mockReq({ imageBase64: 'aGVsbG8=', mimeType: 'image/png', framework: 'html-tailwind', apiKey: 'user-gemini-key-123' }),
    res,
  );
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.code, '<div>hi</div>');
});

test('health endpoint exposes no operator configuration', async () => {
  const res = mockRes();
  healthHandler({ method: 'GET', headers: {}, socket: { remoteAddress: '10.0.0.250' } }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body, { status: 'ok' });
  assert.doesNotMatch(JSON.stringify(res.body), /configured|operator-|API_KEY|inception|atria|nvidia/i);
});
