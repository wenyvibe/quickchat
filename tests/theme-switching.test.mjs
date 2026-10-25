import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import test from 'node:test';
import { parseHTML } from 'linkedom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import ts from 'typescript';

const STORAGE_KEY = 'quick_chat_theme';

async function mountTheme(t, { stored = 'light', systemDark = false, blockedStorage = false } = {}) {
  const { window, document } = parseHTML('<html><body><div id="root"></div></body></html>');
  const storage = new Map(stored ? [[STORAGE_KEY, stored]] : []);
  window.matchMedia = () => ({ matches: systemDark });
  const globals = {
    window, document, MutationObserver: window.MutationObserver,
    IS_REACT_ACT_ENVIRONMENT: true,
    localStorage: {
      getItem(key) { if (blockedStorage) throw new Error('Storage blocked'); return storage.get(key) ?? null; },
      setItem(key, value) { if (blockedStorage) throw new Error('Storage blocked'); storage.set(key, value); },
    },
  };
  const saved = Object.fromEntries(Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  Object.assign(globalThis, globals);
  const buildRoot = fileURLToPath(new URL('./.transpiled/', import.meta.url));
  await mkdir(buildRoot, { recursive: true });
  const dir = await mkdtemp(join(buildRoot, 'theme-'));
  const source = await readFile(new URL('../src/hooks/useTheme.ts', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } });
  await writeFile(join(dir, 'theme.mjs'), outputText);
  let root;
  t.after(async () => {
    if (root) await act(async () => root.unmount());
    for (const [key, descriptor] of Object.entries(saved)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
    await rm(dir, { recursive: true, force: true });
  });
  const { useTheme, useDocumentTheme } = await import(pathToFileURL(join(dir, 'theme.mjs')));
  const Mirror = React.memo(() => React.createElement('span', { id: 'mirror' }, useDocumentTheme()));
  const Controls = () => {
    const { theme, toggleTheme, setTheme } = useTheme();
    return React.createElement(React.Fragment, null,
      React.createElement('button', { id: 'toggle', onClick: toggleTheme }, theme),
      React.createElement('button', { id: 'light', onClick: () => setTheme('light') }, 'Light'),
      React.createElement(Mirror));
  };
  const mount = async () => {
    root = createRoot(document.getElementById('root'));
    await act(async () => root.render(React.createElement(React.StrictMode, null, React.createElement(Controls))));
  };
  await mount();
  return {
    document, storage,
    click: async id => act(async () => document.getElementById(id).click()),
    remount: async () => { await act(async () => root.unmount()); await mount(); },
  };
}

test('explicit theme wins over system preference, switches immediately and survives remount', async (t) => {
  const { document, storage, click, remount } = await mountTheme(t, { stored: 'light', systemDark: true });
  assert.equal(document.documentElement.classList.contains('dark'), false);
  assert.equal(document.getElementById('mirror').textContent, 'light');
  await click('toggle');
  assert.equal(document.documentElement.classList.contains('dark'), true);
  assert.equal(document.getElementById('mirror').textContent, 'dark');
  assert.equal(storage.get(STORAGE_KEY), 'dark');
  await remount();
  assert.equal(document.getElementById('toggle').textContent, 'dark');
  await click('light');
  assert.equal(document.documentElement.classList.contains('dark'), false);
  assert.equal(document.getElementById('mirror').textContent, 'light');
  assert.equal(storage.get(STORAGE_KEY), 'light');
});

test('invalid saved themes fall back to the system preference', async (t) => {
  const { document, storage } = await mountTheme(t, { stored: 'invalid', systemDark: true });
  assert.equal(document.documentElement.classList.contains('dark'), true);
  assert.equal(storage.get(STORAGE_KEY), 'dark');
});

test('theme switching still works when storage access is blocked', async (t) => {
  const { document, click } = await mountTheme(t, { systemDark: true, blockedStorage: true });
  assert.equal(document.documentElement.classList.contains('dark'), true);
  await click('toggle');
  assert.equal(document.documentElement.classList.contains('dark'), false);
  assert.equal(document.getElementById('mirror').textContent, 'light');
});

test('first-paint bootstrap honors saved themes and handles unavailable storage', async () => {
  const html = await readFile(new URL('../index.html', import.meta.url), 'utf8');
  const bootstrap = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  for (const [stored, systemDark, blocked, expected] of [
    ['light', true, false, false], ['dark', false, false, true],
    [null, true, false, true], [null, false, false, false],
    ['invalid', true, false, true], [null, true, true, true],
  ]) {
    const { document } = parseHTML('<html></html>');
    runInNewContext(bootstrap, {
      document, window: { matchMedia: () => ({ matches: systemDark }) },
      localStorage: { getItem() { if (blocked) throw new Error('Storage blocked'); return stored; } },
    });
    assert.equal(document.documentElement.classList.contains('dark'), expected);
  }
});
