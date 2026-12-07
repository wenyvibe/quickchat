// tests/memory-engine.test.mjs
//
// electron/memory.ts 端到端单元测试：
// - Markdown + YAML frontmatter 读写、原子更新、路径穿越防护、手工无头 .md 兜底
// - 敏感凭据脱敏
// - 全局记忆 + 同会话已加载主题 + 未加载主题目录提示词构建
// - touchMemoryTopicsUsedAt：按 ID/名称加载、刷新 last_used_at、已压缩主题重新激活
// - 后台静默提取与去重合并（含 Skill/附件/base64 清洗、已有主题复用、防重复创建覆盖）
// - 1 / 3 / 6 个月生命周期流转：轻度压缩、深度压缩、跨阶段跃迁、直接删除、压缩不刷新 last_used_at、全局记忆豁免

import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { importElectronModule } from './lib/import-electron.mjs';

test('memory markdown CRUD, frontmatter parsing, path traversal protection, and redaction', async () => {
  const memory = await importElectronModule('memory');
  const tmp = await mkdtemp(join(tmpdir(), 'qc-memory-crud-'));
  const root = join(tmp, 'memory');

  try {
    // 初始为空
    const emptyGlobal = await memory.readGlobalMemoryAt(root);
    assert.equal(emptyGlobal.content, '');
    assert.equal(emptyGlobal.updated_at, null);
    assert.deepEqual(await memory.listMemoryTopicsAt(root), []);

    // 写入全局记忆（含敏感信息应自动脱敏）
    const t0 = Date.UTC(2026, 0, 1, 10, 0, 0);
    const savedGlobal = await memory.writeGlobalMemoryAt(
      root,
      '## 用户基础信息\n- 系统：Fedora Linux\n- 误贴 Key：sk-1234567890abcdef123456\n\n## 回复风格偏好\n- 直接给结论与代码',
      t0,
    );
    assert.equal(savedGlobal.updated_at, t0);
    assert.ok(!savedGlobal.content.includes('sk-1234567890abcdef123456'));
    assert.ok(savedGlobal.content.includes('[REDACTED]'));

    const reloadedGlobal = await memory.readGlobalMemoryAt(root);
    assert.equal(reloadedGlobal.content, savedGlobal.content);
    assert.equal(reloadedGlobal.updated_at, t0);

    // 创建与读取主题记忆
    const topic1 = await memory.saveMemoryTopicAt(
      root,
      {
        id: 'elden-ring',
        name: '艾尔登法环',
        description: '游玩进度、当前配装与攻略偏好',
        content: '- 当前进度：王城罗德尔\n- 流派：双持大剑',
      },
      { now: t0 },
    );
    assert.equal(topic1.id, 'elden-ring');
    assert.equal(topic1.compression_stage, 0);
    assert.equal(topic1.last_used_at, t0);

    // 外部手工放入的无 frontmatter .md 文件也能正常读取
    await mkdir(join(root, 'topics'), { recursive: true });
    await writeFile(join(root, 'topics', 'manual-note.md'), '# 手写笔记\n- 喜欢手冲咖啡\n', 'utf8');

    const topics = await memory.listMemoryTopicsAt(root);
    assert.equal(topics.length, 2);
    const manual = topics.find((t) => t.id === 'manual-note');
    assert.ok(manual);
    assert.equal(manual.name, 'manual-note');
    assert.equal(manual.description, '手写笔记');
    assert.equal(manual.compression_stage, 0);

    // 路径穿越防护
    await assert.rejects(() => memory.readMemoryTopicAt(root, '../global'), /非法的记忆主题 ID/);
    await assert.rejects(() => memory.deleteMemoryTopicAt(root, '../../etc/passwd'), /非法的记忆主题 ID/);

    // 删除主题
    assert.equal(await memory.deleteMemoryTopicAt(root, 'manual-note'), true);
    assert.equal(await memory.deleteMemoryTopicAt(root, 'manual-note'), false);
    assert.equal(await memory.readMemoryTopicAt(root, 'manual-note'), null);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('buildMemorySystemPrompt separates global, active loaded topics, and unloaded catalog', async () => {
  const memory = await importElectronModule('memory');

  // 全部为空时返回 null，不污染系统提示词
  assert.equal(
    memory.buildMemorySystemPrompt({ globalContent: '   ', loadedTopics: [], unloadedTopics: [] }),
    null,
  );

  const prompt = memory.buildMemorySystemPrompt({
    globalContent: '## 回复风格偏好\n- 简洁直接',
    loadedTopics: [
      { id: 'elden-ring', name: '艾尔登法环', content: '- 进度：王城罗德尔' },
    ],
    unloadedTopics: [
      { id: 'fedora-kde', name: 'Fedora KDE', description: 'Linux 桌面环境与快捷键配置' },
    ],
  });

  assert.ok(prompt);
  assert.match(prompt, /## Global User Memory/);
  assert.match(prompt, /简洁直接/);
  assert.match(prompt, /## Active Topic Memory/);
  assert.match(prompt, /### 艾尔登法环 \(elden-ring\)/);
  assert.match(prompt, /## Available Memory Topics/);
  assert.match(prompt, /- fedora-kde \(Fedora KDE\): Linux 桌面环境与快捷键配置/);
  assert.match(prompt, /`load_memory`/);
});

test('touchMemoryTopicsUsedAt refreshes last_used_at and revives compressed topics', async () => {
  const memory = await importElectronModule('memory');
  const tmp = await mkdtemp(join(tmpdir(), 'qc-memory-touch-'));
  const root = join(tmp, 'memory');

  try {
    const t0 = Date.UTC(2026, 0, 1);
    const tCompressed = t0 + 95 * memory.DAY_MS;
    const tRevived = t0 + 110 * memory.DAY_MS;

    // 写入一个已深度压缩的主题
    await mkdir(join(root, 'topics'), { recursive: true });
    await writeFile(
      join(root, 'topics', 'bg3.md'),
      memory.serializeTopicMemory({
        id: 'bg3',
        name: '博德之门3',
        description: '博德之门3 队伍配置摘要',
        created_at: t0,
        updated_at: t0,
        last_used_at: t0,
        compression_stage: 2,
        compressed_at: tCompressed,
        content: '- 偏好荣誉模式圣武士开局',
      }),
      'utf8',
    );

    const { loaded, missing } = await memory.touchMemoryTopicsUsedAt(
      root,
      ['博德之门3', 'non-existent-topic'],
      tRevived,
    );

    assert.equal(loaded.length, 1);
    assert.equal(loaded[0].id, 'bg3');
    assert.equal(loaded[0].last_used_at, tRevived);
    assert.equal(loaded[0].compression_stage, 0);
    assert.equal(loaded[0].compressed_at, null);
    assert.deepEqual(missing, ['non-existent-topic']);

    const persisted = await memory.readMemoryTopicAt(root, 'bg3');
    assert.equal(persisted.last_used_at, tRevived);
    assert.equal(persisted.compression_stage, 0);
    assert.equal(persisted.compressed_at, null);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('extractMemoryFromConversationAt cleans noise, creates topics, and merges into existing topics', async () => {
  const memory = await importElectronModule('memory');
  const tmp = await mkdtemp(join(tmpdir(), 'qc-memory-extract-'));
  const root = join(tmp, 'memory');

  try {
    const t1 = Date.UTC(2026, 1, 1);
    const seenPrompts = [];

    // 第一次提取：更新全局记忆 + 新建主题；验证 skill-context / base64 图片已被剥离
    const report1 = await memory.extractMemoryFromConversationAt(
      root,
      [
        {
          role: 'user',
          content:
            '/guide 帮我看下法环王城怎么走 ![图](data:image/png;base64,AAAA1234)\n\n<!-- skill-context:guide\nSUPER LONG SKILL PROMPT\n-->',
        },
        {
          role: 'assistant',
          content: '可以直接从外墙进入王城。',
        },
      ],
      async (messages) => {
        seenPrompts.push(messages);
        return JSON.stringify({
          should_update: true,
          global_memory: '## 用户基础信息\n- 使用中文交流\n\n## 回复风格偏好\n- 偏好简洁直接的攻略步骤',
          topic_updates: [
            {
              action: 'create',
              id: 'elden-ring',
              name: '艾尔登法环',
              description: '艾尔登法环游玩进度与流派偏好',
              content: '- 当前进度：王城罗德尔',
            },
          ],
        });
      },
      { now: t1 },
    );

    assert.equal(report1.skipped, false);
    assert.equal(report1.global_updated, true);
    assert.deepEqual(report1.topics_created, ['elden-ring']);
    assert.deepEqual(report1.topics_updated, []);
    // 清洗验证：不包含 base64 原文和 skill-context 正文
    assert.ok(!seenPrompts[0][1].content.includes('AAAA1234'));
    assert.ok(!seenPrompts[0][1].content.includes('SUPER LONG SKILL PROMPT'));
    assert.ok(seenPrompts[0][1].content.includes('[图片]'));

    // 第二次提取：模型命中已有主题（即使误填 action: create 也会自动走合并，防止覆盖丢失旧事实）
    const t2 = t1 + 3 * memory.DAY_MS;
    let callIdx = 0;
    const report2 = await memory.extractMemoryFromConversationAt(
      root,
      [
        { role: 'user', content: '我把蒙葛特打过了，现在去雪山，换成了猎犬长牙' },
        { role: 'assistant', content: '恭喜通过王城，雪山注意提升血量。' },
      ],
      async () => {
        callIdx++;
        if (callIdx === 1) {
          return '```json\n' + JSON.stringify({
            should_update: true,
            global_memory: null,
            topic_updates: [
              {
                action: 'create', // 故意模拟模型填错 action，验证自动命中已有 id 并走合并
                id: 'elden-ring',
                name: '艾尔登法环',
                description: '艾尔登法环游玩进度与武器配装',
                new_facts: ['已击败蒙葛特，推进到巨人山顶雪山', '武器更换为猎犬长牙'],
              },
            ],
          }) + '\n```';
        }
        return JSON.stringify({
          description: '艾尔登法环游玩进度（巨人山顶）与猎犬长牙配装',
          content: '- 当前进度：巨人山顶雪山（已过王城蒙葛特）\n- 当前武器：猎犬长牙',
        });
      },
      { now: t2 },
    );

    assert.equal(callIdx, 2);
    assert.equal(report2.global_updated, false);
    assert.deepEqual(report2.topics_created, []);
    assert.deepEqual(report2.topics_updated, ['elden-ring']);

    const merged = await memory.readMemoryTopicAt(root, 'elden-ring');
    assert.equal(merged.created_at, t1);
    assert.equal(merged.updated_at, t2);
    assert.equal(merged.last_used_at, t2);
    assert.match(merged.content, /巨人山顶/);
    assert.match(merged.description, /猎犬长牙/);

    // 第三次提取：普通闲聊 should_update: false，文件保持不变
    const report3 = await memory.extractMemoryFromConversationAt(
      root,
      [
        { role: 'user', content: '今天天气不错' },
        { role: 'assistant', content: '是的！' },
      ],
      async () => '{"should_update": false}',
      { now: t2 + 1000 },
    );
    assert.equal(report3.skipped, true);
    assert.equal(report3.global_updated, false);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('runMemoryMaintenanceAt handles 1/3/6-month compression & deletion without resetting last_used_at', async () => {
  const memory = await importElectronModule('memory');
  const tmp = await mkdtemp(join(tmpdir(), 'qc-memory-maint-'));
  const root = join(tmp, 'memory');

  try {
    const t0 = Date.UTC(2026, 0, 1);
    await memory.writeGlobalMemoryAt(root, '## 回复风格偏好\n- 简洁', t0);

    // 4 个不同闲置时长的主题 + 1 个 185 天到期直接删除的主题
    await memory.saveMemoryTopicAt(
      root,
      { id: 'active-topic', name: '活跃主题', description: '活跃', content: '- 细节很多' },
      { now: t0 },
    );
    await memory.saveMemoryTopicAt(
      root,
      { id: 'month1-topic', name: '1月闲置', description: '原摘要1', content: '- 细节 A\n- 细节 B\n- 细节 C' },
      { now: t0 },
    );
    await memory.saveMemoryTopicAt(
      root,
      { id: 'jump-month3-topic', name: '直达3月', description: '原摘要3', content: '- 很多内容...' },
      { now: t0 - 65 * memory.DAY_MS },
    );
    await memory.saveMemoryTopicAt(
      root,
      { id: 'expired-topic', name: '已满6月', description: '应删除', content: '- 旧内容' },
      { now: t0 - 155 * memory.DAY_MS },
    );

    // 模拟时间推进到 t0 + 35 天：
    // - active-topic (先刷新到 t0+20 天) -> 闲置 15 天，不动
    // - month1-topic -> 闲置 35 天，stage 0 -> 1
    // - jump-month3-topic -> 闲置 100 天，stage 0 -> 2（一步到位，不跑两遍）
    // - expired-topic -> 闲置 190 天，直接删除（不调用 LLM）
    const now35 = t0 + 35 * memory.DAY_MS;
    await memory.touchMemoryTopicsUsedAt(root, ['active-topic'], t0 + 20 * memory.DAY_MS);

    const compressedCalls = [];
    const report1 = await memory.runMemoryMaintenanceAt(
      root,
      async (messages) => {
        const userText = messages[1].content;
        compressedCalls.push(userText);
        if (userText.includes('month1-topic')) {
          return JSON.stringify({ description: '精简摘要1', content: '- 轻度压缩后核心要点' });
        }
        if (userText.includes('jump-month3-topic')) {
          return JSON.stringify({ description: '深度摘要3', content: '- 极简长期要点' });
        }
        throw new Error(`不应被调用: ${userText}`);
      },
      { now: now35 },
    );

    assert.deepEqual(report1.compressed_stage1, ['month1-topic']);
    assert.deepEqual(report1.compressed_stage2, ['jump-month3-topic']);
    assert.deepEqual(report1.deleted, ['expired-topic']);
    assert.deepEqual(report1.failed, []);
    assert.equal(compressedCalls.length, 2); // expired-topic 没有调用 LLM

    // 验证 6 个月到期主题已物理删除
    assert.equal(await stat(join(root, 'topics', 'expired-topic.md')).catch(() => null), null);

    // 关键验证：压缩后 last_used_at 绝不能被刷新
    const m1After = await memory.readMemoryTopicAt(root, 'month1-topic');
    assert.equal(m1After.compression_stage, 1);
    assert.equal(m1After.compressed_at, now35);
    assert.equal(m1After.last_used_at, t0);
    assert.equal(m1After.description, '精简摘要1');

    const m3After = await memory.readMemoryTopicAt(root, 'jump-month3-topic');
    assert.equal(m3After.compression_stage, 2);
    assert.equal(m3After.last_used_at, t0 - 65 * memory.DAY_MS);

    // 模拟时间到 t0 + 60 天：month1-topic 仍是 stage 1，不应重复压缩
    const report2 = await memory.runMemoryMaintenanceAt(
      root,
      async () => {
        throw new Error('不应再次压缩');
      },
      { now: t0 + 60 * memory.DAY_MS },
    );
    assert.deepEqual(report2.compressed_stage1, []);
    assert.deepEqual(report2.compressed_stage2, []);
    assert.deepEqual(report2.deleted, []);

    // 模拟时间到 t0 + 95 天：month1-topic 从 stage 1 推进到 stage 2
    const report3 = await memory.runMemoryMaintenanceAt(
      root,
      async () => JSON.stringify({ description: '超简摘要1', content: '- 深度压缩要点' }),
      { now: t0 + 95 * memory.DAY_MS },
    );
    assert.deepEqual(report3.compressed_stage2, ['month1-topic']);
    const m1Stage2 = await memory.readMemoryTopicAt(root, 'month1-topic');
    assert.equal(m1Stage2.compression_stage, 2);
    assert.equal(m1Stage2.last_used_at, t0);

    // 模拟时间到 t0 + 185 天：month1-topic 满 6 个月被直接删除；全局记忆依然完好
    const report4 = await memory.runMemoryMaintenanceAt(root, null, { now: t0 + 185 * memory.DAY_MS });
    assert.ok(report4.deleted.includes('month1-topic'));
    assert.equal(await memory.readMemoryTopicAt(root, 'month1-topic'), null);

    const globalAfter = await memory.readGlobalMemoryAt(root);
    assert.match(globalAfter.content, /简洁/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});
