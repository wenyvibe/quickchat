import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';
import { importAiService } from './lib/import-ai.mjs';

const source = await readFile(new URL('../shared/thinkingEfforts.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const { effortLabel, resolveModelThinkingEfforts, resolveThinkingLevel, thinkingEffortsKey, thinkingLevelOnEdit } =
  await import('data:text/javascript;base64,' + Buffer.from(outputText).toString('base64'));

const google = {
  model_id: 'gemini-4-neon',
  provider: 'openai_compatible',
  api_endpoint: 'https://generativelanguage.googleapis.com/v1beta/openai/',
};

test('Gemini 4 menu matches each model and leaves the default implicit', () => {
  for (const id of ['gemini-4-neon', 'gemini-4-hydrogen', 'models/Gemini-4-Neon', 'google/gemini-4-hydrogen']) {
    const meta = resolveModelThinkingEfforts({ ...google, model_id: id }, {});
    assert.deepEqual(meta.efforts, ['low', 'medium', 'high', 'xhigh']);
    assert.equal(meta.defaultEffort, 'high');
    assert.equal(resolveThinkingLevel(meta, null), null);
    assert.equal(resolveThinkingLevel(meta, 'XHIGH'), 'xhigh');
    assert.equal(resolveThinkingLevel(meta, 'minimal'), null);
  }
  assert.equal(effortLabel('xhigh'), '超高');
  const carbon = resolveModelThinkingEfforts({ ...google, model_id: 'gemini-4-carbon' }, {});
  assert.deepEqual(carbon, { efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' });
  assert.equal(resolveThinkingLevel(carbon, 'xhigh'), null);
  assert.equal(resolveModelThinkingEfforts({ ...google, model_id: 'unrelated' }, {}), null);
});

test('Gemini 3 preserves old saved levels and filters unsupported ones', () => {
  const flash = resolveModelThinkingEfforts({ ...google, model_id: 'gemini-3-flash-preview' }, {});
  assert.equal(resolveThinkingLevel(flash, 'MEDIUM'), 'medium');
  assert.equal(resolveThinkingLevel(flash, 'minimal'), 'minimal');
  const pro = resolveModelThinkingEfforts({ ...google, model_id: 'gemini-3-pro-preview' }, {});
  assert.equal(resolveThinkingLevel(pro, 'MEDIUM'), null);
  assert.equal(resolveThinkingLevel(pro, 'HIGH'), 'high');
});

test('OpenRouter metadata takes precedence for routed Gemini and never leaks to direct Google', () => {
  const routed = { ...google, api_endpoint: 'https://openrouter.ai/api/v1/' };
  const meta = { efforts: ['minimal', 'high'], defaultEffort: 'minimal' };
  const cache = { [thinkingEffortsKey(routed)]: meta };
  assert.equal(resolveModelThinkingEfforts(routed, {}), null);
  assert.equal(resolveModelThinkingEfforts(routed, cache), meta);
  assert.equal(resolveModelThinkingEfforts(google, cache).defaultEffort, 'high');
  assert.equal(resolveThinkingLevel(meta, 'low'), null);
});

test('editing the same model keeps the last choice, replacing it resets the choice', () => {
  const existing = { ...google, thinking_level: 'xhigh' };
  assert.equal(thinkingLevelOnEdit(existing, google.model_id, google.api_endpoint.slice(0, -1)), 'xhigh');
  assert.equal(thinkingLevelOnEdit(existing, 'gemini-4-carbon', google.api_endpoint), null);
  assert.equal(thinkingLevelOnEdit(existing, google.model_id, 'https://openrouter.ai/api/v1'), null);
  assert.equal(thinkingLevelOnEdit(null, google.model_id, google.api_endpoint), null);
});

test('Electron sends the selected Gemini 4 effort exactly once and omits it on reset', async (t) => {
  const { chatCompletion } = await importAiService();
  const meta = resolveModelThinkingEfforts(google, {});
  const bodies = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, google.api_endpoint + 'chat/completions');
    bodies.push(JSON.parse(init.body));
    return new Response('data: {"choices":[{"delta":{"content":"ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n');
  });
  for (const level of [...meta.efforts, null]) {
    const result = await chatCompletion({
      model: { ...google, api_key: 'mock', temperature: 0.6, top_p: 1, max_tokens: null },
      messages: [{ role: 'user', content: 'hi' }],
      thinkingLevel: resolveThinkingLevel(meta, level),
    });
    for await (const chunk of result.stream) assert.equal(chunk.accumulated, 'ok');
  }
  assert.deepEqual(bodies.map(body => body.reasoning_effort), ['low', 'medium', 'high', 'xhigh', undefined]);
  assert.ok(bodies.every(body => body.stream && body.model === google.model_id && !body.extra_body));
});
