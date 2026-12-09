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

test('extractMemoryFromConversationAt cleans noise, supports explicit promotion, and merges into existing topics', async () => {
  const memory = await importElectronModule('memory');
  const tmp = await mkdtemp(join(tmpdir(), 'qc-memory-extract-'));
  const root = join(tmp, 'memory');

  try {
    const t1 = Date.UTC(2026, 1, 1);
    const seenPrompts = [];

    // 第一次提取：更新全局记忆 + 显式记住直接新建长期主题；验证 skill-context / base64 图片已被剥离
    let firstPhaseCalls = 0;
    const report1 = await memory.extractMemoryFromConversationAt(
      root,
      [
        {
          role: 'user',
          content:
            '/guide 记住我法环现在在王城罗德尔 ![图](data:image/png;base64,AAAA1234)\n\n<!-- skill-context:guide\nSUPER LONG SKILL PROMPT\n-->',
        },
        {
          role: 'assistant',
          content: '好的，已记下你的王城进度。',
        },
      ],
      async (messages) => {
        firstPhaseCalls++;
        seenPrompts.push(messages);
        if (firstPhaseCalls === 1) {
          return JSON.stringify({
            should_update: true,
            global_memory: '## 用户基础信息\n- 使用中文交流\n\n## 回复风格偏好\n- 偏好简洁直接的攻略步骤',
            topic_updates: [
              {
                id: 'elden-ring',
                name: '艾尔登法环',
                description: '艾尔登法环游玩进度与流派偏好',
                short_term_id: 'leyndell-progress',
                short_term_title: '王城进度',
                summary: '当前进度在王城罗德尔',
                new_facts: ['当前进度：王城罗德尔'],
                explicit_remember: true,
              },
            ],
          });
        }
        return JSON.stringify({
          description: '艾尔登法环游玩进度与流派偏好',
          content: '- 当前进度：王城罗德尔',
        });
      },
      { now: t1, conversationId: 'conv-1' },
    );

    assert.equal(report1.skipped, false);
    assert.equal(report1.global_updated, true);
    assert.deepEqual(report1.topics_created, ['elden-ring']);
    assert.deepEqual(report1.topics_updated, []);
    assert.equal(report1.promoted.length, 1);
    // 清洗验证：不包含 base64 原文和 skill-context 正文
    assert.ok(!seenPrompts[0][1].content.includes('AAAA1234'));
    assert.ok(!seenPrompts[0][1].content.includes('SUPER LONG SKILL PROMPT'));
    assert.ok(seenPrompts[0][1].content.includes('[图片]'));

    // 第二次提取：命中已有主题并显式更新（即使模型未写 action 或误写 action，也自动合并防止覆盖丢失）
    const t2 = t1 + 3 * memory.DAY_MS;
    let callIdx = 0;
    const report2 = await memory.extractMemoryFromConversationAt(
      root,
      [
        { role: 'user', content: '记住我把蒙葛特打过了，现在去雪山，换成了猎犬长牙' },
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
                action: 'create',
                id: 'elden-ring',
                name: '艾尔登法环',
                description: '艾尔登法环游玩进度与武器配装',
                short_term_id: 'mountaintops-build',
                short_term_title: '雪山进度与猎犬长牙',
                summary: '已击败蒙葛特进入巨人山顶，改用猎犬长牙',
                new_facts: ['已击败蒙葛特，推进到巨人山顶雪山', '武器更换为猎犬长牙'],
                explicit_remember: true,
              },
            ],
          }) + '\n```';
        }
        return JSON.stringify({
          description: '艾尔登法环游玩进度（巨人山顶）与猎犬长牙配装',
          content: '- 当前进度：巨人山顶雪山（已过王城蒙葛特）\n- 当前武器：猎犬长牙',
        });
      },
      { now: t2, conversationId: 'conv-2' },
    );

    assert.equal(callIdx, 2);
    assert.equal(report2.global_updated, false);
    assert.deepEqual(report2.topics_created, []);
    assert.deepEqual(report2.topics_updated, ['elden-ring']);

    const merged = await memory.readMemoryTopicAt(root, 'elden-ring');
    assert.equal(merged.tier, 'long_term');
    assert.equal(merged.reinforce_count, 2);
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
      { now: t2 + 1000, conversationId: 'conv-3' },
    );
    assert.equal(report3.skipped, true);
    assert.equal(report3.global_updated, false);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('short-term candidate topics promote after 3 sessions or deep discussion, while resisting pasted-log spoofing', async () => {
  const memory = await importElectronModule('memory');
  const tmp = await mkdtemp(join(tmpdir(), 'qc-memory-tiers-'));
  const root = join(tmp, 'memory');

  try {
    const t0 = Date.UTC(2026, 2, 1, 10, 0, 0);

    // 1. 反刷分验证：单轮贴大段代码日志问一句，不应误升为长期记忆
    const hugeCodeLog = '帮我看看这个报错：\n```text\n' + 'Error: stack frame line\n'.repeat(300) + '```\n怎么修？';
    let spoofCalls = 0;
    const spoofReport = await memory.extractMemoryFromConversationAt(
      root,
      [
        { role: 'user', content: hugeCodeLog },
        { role: 'assistant', content: '这是依赖版本冲突导致的问题，升级即可。'.repeat(80) },
      ],
      async () => {
        spoofCalls++;
        return JSON.stringify({
          should_update: true,
          global_memory: null,
          topic_updates: [
            {
              id: 'rust-learning',
              name: 'Rust 学习',
              description: 'Rust 编译器报错与语法学习',
              short_term_id: 'borrow-checker',
              short_term_title: '借用检查器报错',
              summary: '遇到了借用检查器相关编译报错',
              focus: 'primary',
              explicit_remember: false,
            },
          ],
        });
      },
      { now: t0, conversationId: 'conv-rust-1' },
    );
    assert.equal(spoofCalls, 1); // 未触发二次合并 LLM
    assert.equal(spoofReport.promoted.length, 0);
    assert.deepEqual(spoofReport.short_term_updated, ['rust-learning']);

    let rust = await memory.readMemoryTopicAt(root, 'rust-learning');
    assert.equal(rust.tier, 'short_term');
    assert.equal(rust.content, '');
    assert.equal(rust.short_term.length, 1);
    assert.equal(rust.short_term[0].session_count, 1);
    assert.ok(rust.short_term[0].score < 1.5);

    // 2. 同会话重复增量提取：不应把同一对话误算为第 2 次会话
    await memory.extractMemoryFromConversationAt(
      root,
      [
        { role: 'user', content: '明白了，谢谢' },
        { role: 'assistant', content: '不客气！' },
      ],
      async () =>
        JSON.stringify({
          should_update: true,
          global_memory: null,
          topic_updates: [
            {
              id: 'rust-learning',
              name: 'Rust 学习',
              short_term_id: 'borrow-checker',
              short_term_title: '借用检查器报错',
              summary: '理解了借用检查器基础规则',
              explicit_remember: false,
            },
          ],
        }),
      { now: t0 + 3600_000, conversationId: 'conv-rust-1' },
    );
    rust = await memory.readMemoryTopicAt(root, 'rust-learning');
    assert.equal(rust.short_term[0].session_count, 1);
    assert.equal(rust.tier, 'short_term');

    // 3. 第 2 个对话再次聊到同一短期子话题：仍留在短期观察池，但 session_count 变为 2
    const tDay2 = t0 + 2 * memory.DAY_MS;
    let conv2Calls = 0;
    await memory.extractMemoryFromConversationAt(
      root,
      [
        { role: 'user', content: 'Rust 的生命周期标注和借用检查还是有点绕，再举个例子' },
        { role: 'assistant', content: '好的，我们看一个结构体引用示例。' },
      ],
      async (msgs) => {
        conv2Calls++;
        // 验证提取提示词已携带现有观察中主题及其短期条目目录
        assert.match(msgs[1].content, /rust-learning.*\[观察中\]/);
        assert.match(msgs[1].content, /\[borrow-checker\]/);
        return JSON.stringify({
          should_update: true,
          global_memory: null,
          topic_updates: [
            {
              id: 'rust-learning',
              name: 'Rust 学习',
              short_term_id: 'borrow-checker',
              short_term_title: '借用检查器报错',
              summary: '进一步探讨生命周期标注与借用检查器',
              explicit_remember: false,
            },
          ],
        });
      },
      { now: tDay2, conversationId: 'conv-rust-2' },
    );
    assert.equal(conv2Calls, 1);
    rust = await memory.readMemoryTopicAt(root, 'rust-learning');
    assert.equal(rust.tier, 'short_term');
    assert.equal(rust.short_term[0].session_count, 2);
    assert.ok(rust.short_term[0].score > 2.0 && rust.short_term[0].score < 3.0);

    // 4. 第 3 个对话再次提及：跨会话 3 次综合分 ≥ 3.0，自动晋升为长期记忆！
    const tDay4 = t0 + 4 * memory.DAY_MS;
    let conv3Calls = 0;
    const promoteReport = await memory.extractMemoryFromConversationAt(
      root,
      [
        { role: 'user', content: '我写异步函数时又碰到借用检查器和生命周期冲突了，怎么拆分所有权？' },
        { role: 'assistant', content: '建议配合 Arc 或调整作用域拆分。' },
      ],
      async () => {
        conv3Calls++;
        if (conv3Calls === 1) {
          return JSON.stringify({
            should_update: true,
            global_memory: null,
            topic_updates: [
              {
                id: 'rust-learning',
                name: 'Rust 学习',
                short_term_id: 'borrow-checker',
                short_term_title: '借用检查器报错',
                summary: '异步代码中遇到所有权与生命周期冲突，重点学习借用检查模型',
                explicit_remember: false,
              },
            ],
          });
        }
        return JSON.stringify({
          description: 'Rust 学习记录（重点关注所有权、借用检查与生命周期）',
          content: '- 正在系统学习 Rust，反复聚焦所有权、借用检查器与异步场景下的生命周期处理',
        });
      },
      { now: tDay4, conversationId: 'conv-rust-3' },
    );

    assert.equal(conv3Calls, 2); // 1 次提取 + 1 次晋升合并
    assert.equal(promoteReport.promoted.length, 1);
    assert.equal(promoteReport.promoted[0].topic_id, 'rust-learning');
    assert.equal(promoteReport.promoted[0].topic_promoted, true);

    rust = await memory.readMemoryTopicAt(root, 'rust-learning');
    assert.equal(rust.tier, 'long_term');
    assert.equal(rust.reinforce_count, 1);
    assert.equal(rust.short_term.length, 0);
    assert.match(rust.content, /借用检查器/);

    // 5. 单次深度长对话（8 轮 + 足够有效字数）直接一次晋升为长期记忆
    const deepMessages = Array.from({ length: 8 }, (_, idx) => [
      {
        role: 'user',
        content: `第 ${idx + 1} 轮深入讨论：我们在设计分布式任务调度器的状态机、重试退避策略、幂等键约束、故障恢复检查点与监控指标，请结合具体边界情况展开说明。`,
      },
      { role: 'assistant', content: `第 ${idx + 1} 轮分析回复。` },
    ]).flat();

    let deepCalls = 0;
    const deepReport = await memory.extractMemoryFromConversationAt(
      root,
      deepMessages,
      async () => {
        deepCalls++;
        if (deepCalls === 1) {
          return JSON.stringify({
            should_update: true,
            global_memory: null,
            topic_updates: [
              {
                id: 'distributed-scheduler',
                name: '分布式调度器设计',
                description: '分布式任务调度器架构与容错设计',
                short_term_id: 'state-machine-design',
                short_term_title: '状态机与容错设计',
                summary: '深度讨论状态机、幂等键与故障恢复检查点',
                explicit_remember: false,
              },
            ],
          });
        }
        return JSON.stringify({
          description: '分布式任务调度器架构与容错方案',
          content: '- 关注状态机设计、重试退避、幂等约束与故障恢复检查点',
        });
      },
      { now: tDay4 + 1000, conversationId: 'conv-deep-1' },
    );

    assert.equal(deepCalls, 2);
    assert.equal(deepReport.promoted.length, 1);
    const scheduler = await memory.readMemoryTopicAt(root, 'distributed-scheduler');
    assert.equal(scheduler.tier, 'long_term');
    assert.match(scheduler.content, /状态机设计/);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('Top 5 recent discussion signals, prompt relevance guardrails, and manual short-term promote/delete', async () => {
  const memory = await importElectronModule('memory');
  const tmp = await mkdtemp(join(tmpdir(), 'qc-memory-signals-'));
  const root = join(tmp, 'memory');

  try {
    const now = Date.UTC(2026, 3, 10);

    // 写入 6 条短期条目，验证只取 Top 5 且排除已加载主题
    for (let i = 1; i <= 6; i++) {
      await memory.saveMemoryTopicAt(
        root,
        {
          id: `topic-${i}`,
          name: `主题 ${i}`,
          description: `描述 ${i}`,
          content: i === 1 ? '- 长期正文 1' : '',
          tier: i === 1 ? 'long_term' : 'short_term',
          short_term: [
            {
              id: `sub-${i}`,
              title: `子话题 ${i}`,
              summary: `摘要 ${i}`,
              session_count: i,
              conversation_ids: [`c-${i}`],
              turn_count: i,
              effective_chars: i * 100,
              score: 1 + i * 0.25,
              first_seen_at: now - (7 - i) * memory.DAY_MS,
              last_seen_at: now - (7 - i) * memory.DAY_MS,
            },
          ],
        },
        { now },
      );
    }

    const all = await memory.readAllMemoryTopicsAt(root);
    const signals = memory.collectRecentMemorySignals(all, {
      now,
      excludeTopicIds: ['topic-6'],
    });
    assert.equal(signals.length, 5);
    assert.equal(signals[0].topic_id, 'topic-5'); // 排除 topic-6 后最高分排第一
    assert.ok(!signals.some((s) => s.topic_id === 'topic-6'));

    // 验证系统提示词注入 Top 5 与防强行串台/跑题约束
    const prompt = memory.buildMemorySystemPrompt({
      globalContent: '## 回复风格偏好\n- 详细串联整个流程并用图示讲解',
      loadedTopics: [
        {
          id: 'topic-1',
          name: '主题 1',
          content: '- 长期正文 1',
          shortTerm: all.find((t) => t.id === 'topic-1').short_term,
        },
      ],
      unloadedTopics: [{ id: 'java-notes', name: 'Java 笔记', description: 'Java 并发与 JVM 笔记' }],
      recentDiscussions: signals,
      now,
    });
    assert.ok(prompt);
    assert.match(prompt, /## Recent Discussion Signals \(Top 5 Short-Term Memory\)/);
    assert.match(prompt, /Strict relevance boundary/);
    assert.match(prompt, /comparing Python to Java/);
    assert.match(prompt, /\[topic-5\] 子话题 5/);
    assert.match(prompt, /#### Long-Term Memory/);
    assert.match(prompt, /#### Recent Short-Term Threads/);

    // 手动升级短期条目（无 LLM 时走兜底合并）
    const promoted = await memory.promoteShortTermItemAt(root, 'topic-2', 'sub-2', null, { now });
    assert.equal(promoted.tier, 'long_term');
    assert.equal(promoted.reinforce_count, 1);
    assert.equal(promoted.short_term.length, 0);
    assert.match(promoted.content, /子话题 2：摘要 2/);

    // 手动移除候选主题的最后一条短期条目 → 自动删除空候选主题
    const afterDelete = await memory.deleteShortTermItemAt(root, 'topic-3', 'sub-3', { now });
    assert.equal(afterDelete, null);
    assert.equal(await memory.readMemoryTopicAt(root, 'topic-3'), null);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('dynamic decay extends windows for reinforced long-term topics and prunes expired short-term items without LLM', async () => {
  const memory = await importElectronModule('memory');
  const tmp = await mkdtemp(join(tmpdir(), 'qc-memory-dyn-decay-'));
  const root = join(tmp, 'memory');

  try {
    const t0 = Date.UTC(2026, 0, 1);
    const thresholds0 = memory.computeTopicDecayThresholds(0);
    const thresholds8 = memory.computeTopicDecayThresholds(8);
    assert.equal(thresholds0.multiplier, 1);
    assert.ok(thresholds8.multiplier >= 1.9);
    assert.ok(thresholds8.stage1IdleMs > 55 * memory.DAY_MS);
    assert.ok(thresholds8.deleteIdleMs > 340 * memory.DAY_MS);

    // 1. 高频强化的长期主题（reinforce_count = 8）+ 一条过期短期条目
    await memory.saveMemoryTopicAt(
      root,
      {
        id: 'core-project',
        name: '核心项目',
        description: '高频长期项目',
        content: '- 架构细节',
        tier: 'long_term',
        reinforce_count: 8,
        short_term: [
          {
            id: 'old-sub',
            title: '旧的短期讨论',
            summary: '很久前随口提过',
            session_count: 1,
            conversation_ids: ['c-old'],
            turn_count: 1,
            effective_chars: 40,
            score: 1.05,
            first_seen_at: t0,
            last_seen_at: t0,
          },
        ],
      },
      { now: t0 },
    );

    // 2. 候选短期主题（无长期内容），25 天后应零 LLM 成本直接清理
    await memory.saveMemoryTopicAt(
      root,
      {
        id: 'temp-interest',
        name: '临时兴趣',
        description: '随口问过一次',
        content: '',
        tier: 'short_term',
        short_term: [
          {
            id: 'temp-sub',
            title: '临时话题',
            summary: '只聊过一次',
            session_count: 1,
            conversation_ids: ['c-temp'],
            turn_count: 1,
            effective_chars: 30,
            score: 1.03,
            first_seen_at: t0,
            last_seen_at: t0,
          },
        ],
      },
      { now: t0 },
    );

    // 35 天后巡检：
    // - temp-interest 满 21 天闲置直接删除（不调 LLM）
    // - core-project 的短期条目被清理，但因其 reinforce_count=8（轻度压缩阈值 ~60 天），本身不应进入 stage 1！
    let llmCalled = 0;
    const report35 = await memory.runMemoryMaintenanceAt(
      root,
      async () => {
        llmCalled++;
        return JSON.stringify({ description: 'x', content: 'x' });
      },
      { now: t0 + 35 * memory.DAY_MS },
    );

    assert.equal(llmCalled, 0);
    assert.deepEqual(report35.deleted, ['temp-interest']);
    assert.deepEqual(report35.compressed_stage1, []);
    assert.equal(report35.pruned_short_term, 2);

    const coreAfter35 = await memory.readMemoryTopicAt(root, 'core-project');
    assert.equal(coreAfter35.compression_stage, 0);
    assert.equal(coreAfter35.short_term.length, 0);
    assert.equal(coreAfter35.last_used_at, t0); // 清理短期条目绝不刷新长期 last_used_at

    // 65 天后巡检：此时超过 core-project 的动态轻度压缩窗口（~60 天），触发 stage 1
    const report65 = await memory.runMemoryMaintenanceAt(
      root,
      async () => JSON.stringify({ description: '精简核心项目', content: '- 精简架构' }),
      { now: t0 + 65 * memory.DAY_MS },
    );
    assert.deepEqual(report65.compressed_stage1, ['core-project']);

    // 200 天后巡检：普通主题 180 天已删除，但 core-project 动态删除阈值 ~358 天，仍应存活（进入 stage 2）
    const report200 = await memory.runMemoryMaintenanceAt(
      root,
      async () => JSON.stringify({ description: '深度精简核心项目', content: '- 核心要点' }),
      { now: t0 + 200 * memory.DAY_MS },
    );
    assert.deepEqual(report200.deleted, []);
    assert.deepEqual(report200.compressed_stage2, ['core-project']);
    assert.ok(await memory.readMemoryTopicAt(root, 'core-project'));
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
