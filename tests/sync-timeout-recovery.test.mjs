import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import ts from 'typescript';

async function importUtil(name) {
  const source = await readFile(new URL(`../src/utils/${name}.ts`, import.meta.url), 'utf8');
  const transformed = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.ESNext,
      target: ts.ScriptTarget.ES2022,
      verbatimModuleSyntax: true,
    },
  }).outputText;
  const dir = join(tmpdir(), 'quick-chat-tests');
  await mkdir(dir, { recursive: true });
  const modulePath = join(dir, `${name}-${Date.now()}-${Math.random().toString(36).slice(2)}.mjs`);
  await writeFile(modulePath, transformed);
  return import(`file:///${modulePath.replaceAll('\\', '/')}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test('sync revisions: first poll is a baseline, later polls report changed scopes', async () => {
  const { diffSyncRevisions } = await importUtil('syncMerge');
  assert.deepEqual(diffSyncRevisions(null, { conversations: '1', models: '1' }), { conversations: false, models: false });
  assert.deepEqual(
    diffSyncRevisions({ conversations: '1', models: '1' }, { conversations: '2', models: '1' }),
    { conversations: true, models: false },
  );
  assert.deepEqual(
    diffSyncRevisions({ conversations: '2', models: '1' }, { conversations: '2', models: '3' }),
    { conversations: false, models: true },
  );
});

test('conversation list merge keeps pending local creations and drops remote deletions', async () => {
  const { mergeConversationSummaries, findRemovedConversationIds } = await importUtil('syncMerge');
  const local = [{ id: 'new-local', title: 'Draft' }, { id: 'a', title: 'old A' }, { id: 'deleted', title: 'D' }];
  const server = [{ id: 'remote-new', title: 'From phone' }, { id: 'a', title: 'renamed A' }];
  const prevServerIds = new Set(['a', 'deleted']);
  const merged = mergeConversationSummaries(local, server, prevServerIds);
  assert.deepEqual(merged.map((c) => c.id), ['new-local', 'remote-new', 'a']);
  assert.equal(merged.find((c) => c.id === 'a').title, 'renamed A');
  assert.deepEqual(findRemovedConversationIds(prevServerIds, server), ['deleted']);
  assert.deepEqual(findRemovedConversationIds(null, server), []);
});

test('remote message merge reuses unchanged objects and keeps older paged history', async () => {
  const { mergeRemoteMessages } = await importUtil('syncMerge');
  const m = (id, created_at, content, status = 'completed') => ({ id, created_at, content, status, reasoning_content: null, thinking_summary: null });
  const older = m('old', 1, 'older page');
  const u1 = m('u1', 10, '![image](https://w.dev/api/attachments/abc?exp=1&sig=aa)');
  const a1 = m('a1', 11, '', 'streaming');
  const local = [older, u1, a1];

  // 无变化（只有签名参数不同）→ 原数组引用
  const sameRemote = [m('u1', 10, '![image](https://w.dev/api/attachments/abc?exp=2&sig=bb)'), m('a1', 11, '', 'streaming')];
  assert.equal(mergeRemoteMessages(local, sameRemote, false), local);

  // 另一端完成了回复并追加了新一轮
  const remote = [
    m('u1', 10, '![image](https://w.dev/api/attachments/abc?exp=3&sig=cc)'),
    m('a1', 11, '完成的回答'),
    m('u2', 20, '新问题'),
  ];
  const merged = mergeRemoteMessages(local, remote, false);
  assert.deepEqual(merged.map((x) => x.id), ['old', 'u1', 'a1', 'u2']);
  assert.equal(merged[0], older);
  assert.equal(merged[1], u1);
  assert.equal(merged[2].content, '完成的回答');

  // 拉到的是完整历史时，以服务端为准（本地多出的旧消息已被删除）
  const complete = mergeRemoteMessages(local, remote, true);
  assert.deepEqual(complete.map((x) => x.id), ['u1', 'a1', 'u2']);
});

test('stream watchdog warns on stall, resets on activity and times out after silence', async () => {
  const { createStreamWatchdog } = await importUtil('streamWatchdog');
  const events = [];
  const wd = createStreamWatchdog({
    stallWarningMs: 20,
    idleTimeoutMs: 60,
    toolTimeoutMs: 200,
    onStall: () => events.push('stall'),
    onTimeout: () => events.push('timeout'),
  });
  wd.touch();
  await sleep(35);
  assert.deepEqual(events, ['stall']);
  assert.equal(wd.stalled, true);
  assert.equal(wd.touch(), true, 'touch reports it was stalled');
  assert.equal(wd.stalled, false);
  // 工具阶段只用更长的工具超时，不提示 stall
  wd.touch('tool');
  await sleep(90);
  assert.deepEqual(events, ['stall']);
  wd.touch();
  await sleep(90);
  assert.deepEqual(events, ['stall', 'stall', 'timeout']);
  assert.equal(wd.timedOut, true);

  const stopped = [];
  const wd2 = createStreamWatchdog({ stallWarningMs: 10, idleTimeoutMs: 20, onStall: () => stopped.push('stall'), onTimeout: () => stopped.push('timeout') });
  wd2.touch();
  wd2.stop();
  await sleep(40);
  assert.deepEqual(stopped, []);
  assert.equal(wd2.timedOut, false);
});

test('failed message content is split back into composer text, images and attachments', async () => {
  const { splitComposerDraft, mergeRestoredText } = await importUtil('composerDraft');
  const attachments = [{ id: 'f1', name: 'a.txt', type: 'text/plain', size: 3, data: 'data:,abc', textContent: 'abc' }];
  const content = `帮我看看这张图\n\n![image](https://w.dev/api/attachments/img1?exp=1&sig=x)\n\n<!-- attachments:${JSON.stringify(attachments)} -->`;
  const parts = splitComposerDraft(content);
  assert.equal(parts.text, '帮我看看这张图');
  assert.deepEqual(parts.images, ['https://w.dev/api/attachments/img1?exp=1&sig=x']);
  assert.deepEqual(parts.attachments, attachments);

  assert.deepEqual(splitComposerDraft('纯文本'), { text: '纯文本', images: [], attachments: [] });
  assert.equal(mergeRestoredText('原消息', ''), '原消息');
  assert.equal(mergeRestoredText('原消息', '新输入'), '原消息\n新输入');
});
