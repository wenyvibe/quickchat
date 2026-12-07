import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import ts from 'typescript';

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const buildRoot = join(projectRoot, 'tests', '.transpiled');

async function loadCloudModule() {
  const source = await readFile(join(projectRoot, 'src', 'services', 'cloud.ts'), 'utf8');
  const stubbed = source
    .replace(
      "import { invoke, isElectron } from '@/services/bridge';",
      'const isElectron = () => false; const invoke = async () => { throw new Error("no electron"); };',
    )
    .replace(/import\.meta\.env/g, '({})');

  const transpiled = ts.transpileModule(stubbed, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      verbatimModuleSyntax: true,
    },
  }).outputText;

  const dir = join(buildRoot, `cloud-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await mkdir(dir, { recursive: true });
  const modPath = join(dir, 'cloud.mjs');
  await writeFile(modPath, transpiled);
  return import(pathToFileURL(modPath));
}

test('cloud config saves, normalizes baseUrl, and toggles cloud mode cleanly', async () => {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };

  const cloud = await loadCloudModule();
  assert.equal(cloud.isCloudModeEnabled(), false);

  cloud.saveCloudConfig({
    mode: 'cloud',
    baseUrl: 'https://quick-chat-api.example.workers.dev///',
    authToken: '  secret-123  ',
  });

  const cfg = cloud.getCloudConfig();
  assert.equal(cfg.mode, 'cloud');
  assert.equal(cfg.baseUrl, 'https://quick-chat-api.example.workers.dev');
  assert.equal(cfg.authToken, 'secret-123');
  assert.equal(cloud.isCloudModeEnabled(), true);

  cloud.saveCloudConfig({ mode: 'local', baseUrl: cfg.baseUrl, authToken: cfg.authToken });
  assert.equal(cloud.isCloudModeEnabled(), false);
});

test('cloudStreamSse parses multi-chunk named SSE events and sends Bearer auth header', async () => {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k),
  };

  const cloud = await loadCloudModule();
  cloud.saveCloudConfig({
    mode: 'cloud',
    baseUrl: 'https://api.example.workers.dev',
    authToken: 'tok-xyz',
  });

  let capturedAuth = '';
  const origFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    capturedAuth = init.headers.Authorization;
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode('event: reasoning\ndata: {"delta":"思","accumulated":"思"}\n\n'));
        controller.enqueue(encoder.encode('event: text\ndata: {"delta":"你好",'));
        controller.enqueue(encoder.encode('"accumulated":"你好"}\n\n'));
        controller.enqueue(encoder.encode('event: done\ndata: {"ok":true,"content":"你好"}\n\n'));
        controller.close();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream' },
    });
  };

  try {
    const received = [];
    await cloud.cloudStreamSse(
      '/api/ai/chat',
      { messages: [] },
      {
        onEvent: (event, data) => received.push({ event, data }),
      },
    );

    assert.equal(capturedAuth, 'Bearer tok-xyz');
    assert.deepEqual(received, [
      { event: 'reasoning', data: { delta: '思', accumulated: '思' } },
      { event: 'text', data: { delta: '你好', accumulated: '你好' } },
      { event: 'done', data: { ok: true, content: '你好' } },
    ]);
  } finally {
    globalThis.fetch = origFetch;
  }
});
