import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import ts from 'typescript';
import { importElectronModule } from './lib/import-electron.mjs';

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const buildRoot = join(projectRoot, 'tests', '.transpiled');

async function loadCloudModule() {
  const source = await readFile(join(projectRoot, 'src', 'services', 'cloud.ts'), 'utf8');
  const stubbed = source
    .replace(
      "import { invoke, isElectron } from '@/services/bridge';",
      'const isElectron = () => true; const invoke = async () => { throw new Error("no electron"); };',
    )
    .replace(/import\.meta\.env/g, '({})');

  const transpiled = ts.transpileModule(stubbed, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      verbatimModuleSyntax: true,
    },
  }).outputText;

  const dir = join(buildRoot, `client-settings-cloud-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await mkdir(dir, { recursive: true });
  const modPath = join(dir, 'cloud.mjs');
  await writeFile(modPath, transpiled);
  return import(pathToFileURL(modPath));
}

test('electron client-settings persists atomically, distinguishes empty string from missing, and recovers from corrupt JSON', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'qc-client-settings-'));
  t.after(() => rm(dir, { recursive: true, force: true }));

  const mod = await importElectronModule('client-settings');
  mod.setClientSettingsDir(dir);

  assert.deepEqual(mod.getAllClientSettings(), {});
  assert.equal(mod.getClientSetting('quick_chat_cloud_config'), null);

  mod.setClientSetting(
    'quick_chat_cloud_config',
    JSON.stringify({ mode: 'cloud', baseUrl: 'https://api.example.workers.dev', authToken: 'tok-123' }),
  );
  // Empty string is distinct from null (used for explicitly disabled global shortcut).
  mod.setClientSetting('quick_chat_global_shortcut', '');
  mod.setClientSetting('quick_chat_theme', 'dark');

  assert.equal(mod.getClientSetting('quick_chat_global_shortcut'), '');
  assert.equal(mod.getClientSetting('quick_chat_theme'), 'dark');

  // Verify independent module instance reads the exact persisted file (simulates app restart).
  const restarted = await importElectronModule('client-settings');
  restarted.setClientSettingsDir(dir);
  const all = restarted.getAllClientSettings();
  assert.equal(all.quick_chat_theme, 'dark');
  assert.equal(all.quick_chat_global_shortcut, '');
  assert.equal(JSON.parse(all.quick_chat_cloud_config).mode, 'cloud');

  if (process.platform !== 'win32') {
    const info = await stat(mod.clientSettingsPath());
    assert.equal(info.mode & 0o777, 0o600);
  }

  // Concurrent/separate writer merging: writing a different key preserves existing keys on disk.
  restarted.setClientSetting('quick_chat_vision_model_id', 'vision-1');
  mod.setClientSetting('quick_chat_sidebar_width', '280');
  const merged = restarted.getAllClientSettings();
  assert.equal(merged.quick_chat_vision_model_id, 'vision-1');
  assert.equal(merged.quick_chat_sidebar_width, '280');
  assert.equal(merged.quick_chat_theme, 'dark');

  // Remove deletes the key so it returns null.
  mod.removeClientSetting('quick_chat_vision_model_id');
  assert.equal(restarted.getClientSetting('quick_chat_vision_model_id'), null);

  // Corrupt JSON degrades gracefully to empty object and can be overwritten cleanly.
  await writeFile(mod.clientSettingsPath(), '{corrupt', 'utf8');
  assert.deepEqual(restarted.getAllClientSettings(), {});
  restarted.setClientSetting('quick_chat_theme', 'light');
  assert.equal(mod.getClientSetting('quick_chat_theme'), 'light');
});

test('cloud config uses Electron bridge storage even when localStorage fails or resets, and migrates legacy localStorage', async (t) => {
  const savedWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
  const savedLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  t.after(() => {
    if (savedWindow) Object.defineProperty(globalThis, 'window', savedWindow);
    else delete globalThis.window;
    if (savedLocalStorage) Object.defineProperty(globalThis, 'localStorage', savedLocalStorage);
    else delete globalThis.localStorage;
  });

  const bridgeMap = new Map();
  let localMap = new Map([
    [
      'quick_chat_cloud_config',
      JSON.stringify({ mode: 'cloud', baseUrl: 'https://legacy.workers.dev', authToken: 'legacy-tok' }),
    ],
  ]);

  globalThis.window = {
    __QC_BRIDGE__: {
      storage: {
        getItem: (k) => (bridgeMap.has(k) ? bridgeMap.get(k) : null),
        setItem: (k, v) => bridgeMap.set(k, String(v)),
        removeItem: (k) => bridgeMap.delete(k),
      },
    },
  };
  globalThis.localStorage = {
    getItem: (k) => (localMap.has(k) ? localMap.get(k) : null),
    setItem: (k, v) => localMap.set(k, String(v)),
    removeItem: (k) => localMap.delete(k),
  };

  const cloud = await loadCloudModule();

  // First read migrates legacy localStorage value into Electron bridge storage.
  const migrated = cloud.getCloudConfig();
  assert.equal(migrated.mode, 'cloud');
  assert.equal(migrated.baseUrl, 'https://legacy.workers.dev');
  assert.equal(migrated.authToken, 'legacy-tok');
  assert.equal(bridgeMap.has('quick_chat_cloud_config'), true);

  // Save a new config while localStorage throws (or gets wiped on restart).
  globalThis.localStorage = {
    getItem: () => null,
    setItem: () => {
      throw new Error('localStorage unavailable');
    },
    removeItem: () => {
      throw new Error('localStorage unavailable');
    },
  };
  cloud.saveCloudConfig({
    mode: 'cloud',
    baseUrl: 'https://durable.workers.dev/',
    authToken: 'durable-tok',
  });

  // Simulated restart with empty localStorage still reads from Electron bridge storage.
  localMap = new Map();
  globalThis.localStorage = {
    getItem: (k) => (localMap.has(k) ? localMap.get(k) : null),
    setItem: (k, v) => localMap.set(k, String(v)),
    removeItem: (k) => localMap.delete(k),
  };
  const afterRestart = await loadCloudModule();
  assert.equal(afterRestart.isCloudModeEnabled(), true);
  assert.deepEqual(afterRestart.getCloudConfig(), {
    mode: 'cloud',
    baseUrl: 'https://durable.workers.dev',
    authToken: 'durable-tok',
  });
});

test('index.html first-paint theme bootstrap prefers Electron bridge storage over empty localStorage', async () => {
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  const bootstrap = html.match(/<script>([\s\S]*?)<\/script>/)[1];

  const { document } = parseHTML('<html></html>');
  runInNewContext(bootstrap, {
    document,
    window: {
      matchMedia: () => ({ matches: false }),
      __QC_BRIDGE__: {
        storage: {
          getItem: (k) => (k === 'quick_chat_theme' ? 'dark' : null),
        },
      },
    },
    localStorage: {
      getItem: () => null,
    },
  });
  assert.equal(document.documentElement.classList.contains('dark'), true);
});
