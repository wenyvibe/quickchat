// tests/memory-integration.test.mjs
//
// 集成测试覆盖：
// 1. memory-service.ts：
//    - 记忆模型解析（独立指定优先，未配置/失效回退默认模型）
//    - 延迟触发：同一会话内连续对话不提取；只有在新/不同会话开始对话时才后台提取上一对话
//    - 增量水位：回到旧会话继续聊后再切新会话，仅提取新增消息
//    - 并发保护：上一会话仍在流式生成时切新会话会延后提取，待回复完成后补提取
// 2. chat.ts：
//    - 始终加载全局记忆 + 按需通过 load_memory 工具动态加载主题
//    - 同会话记忆复用：第 1 轮加载后持久化到会话，第 2 轮直接注入 Active Topic Memory
// 3. 设置页双入口结构校验（模型供应商页 & 记忆页均暴露记忆模型选择）

import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import ts from 'typescript';

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const buildRoot = join(projectRoot, 'tests', '.transpiled');
const compilerOptions = {
  module: ts.ModuleKind.ESNext,
  target: ts.ScriptTarget.ES2022,
  verbatimModuleSyntax: true,
};

async function transpileElectron(dir, srcName, outName, transform) {
  const source = await readFile(join(projectRoot, 'electron', srcName), 'utf8');
  let output = ts.transpileModule(source, { compilerOptions }).outputText;
  if (transform) output = transform(output);
  await writeFile(join(dir, outName), output, 'utf8');
}

function createInMemoryDbStub(initialModels) {
  const settings = new Map();
  const conversations = new Map(); // id -> { loaded_memory_topics: string[], memory_extracted_at: number | null }
  const messages = []; // { id, conversation_id, role, content, status, created_at }
  const models = [...initialModels];

  return {
    settings,
    conversations,
    messages,
    models,
    api: {
      getAppSetting(key) {
        return settings.has(key) ? settings.get(key) : null;
      },
      setAppSetting(key, value) {
        const trimmed = String(value).trim();
        if (!trimmed) settings.delete(key);
        else settings.set(key, trimmed);
      },
      getModelConfigs() {
        return [...models];
      },
      getConversationMemoryState(id) {
        const state = conversations.get(id);
        if (!state) return null;
        return {
          loaded_memory_topics: [...state.loaded_memory_topics],
          memory_extracted_at: state.memory_extracted_at,
        };
      },
      setConversationLoadedMemoryTopics(id, topics) {
        const state = conversations.get(id);
        if (!state) return;
        state.loaded_memory_topics = Array.from(new Set(topics));
      },
      setConversationMemoryExtractedAt(id, extractedAt) {
        const state = conversations.get(id);
        if (!state) return;
        state.memory_extracted_at = extractedAt;
      },
      getCompletedMessagesAfter(conversationId, afterTimestamp) {
        return messages
          .filter(
            (m) =>
              m.conversation_id === conversationId &&
              (m.role === 'user' || m.role === 'assistant') &&
              m.status === 'completed' &&
              (afterTimestamp === null || m.created_at > afterTimestamp),
          )
          .sort((a, b) => a.created_at - b.created_at);
      },
    },
  };
}

async function loadMemoryStack(dbStub, memoryDir, llmHandler) {
  const dir = join(buildRoot, `mem-stack-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await mkdir(dir, { recursive: true });

  globalThis.__qcTestDbStub = dbStub.api;
  globalThis.__qcTestMemoryRoot = memoryDir;
  globalThis.__qcTestCompleteMemory = llmHandler;

  await transpileElectron(dir, 'sse-transport.ts', 'sse-transport.mjs');
  await transpileElectron(dir, 'skills.ts', 'skills.mjs');
  await transpileElectron(dir, 'commands.ts', 'commands.mjs');
  await transpileElectron(dir, 'memory.ts', 'memory.mjs', (out) =>
    out.replace(
      /export function memoryRoot\(\)\s*\{[\s\S]*?\n\}/,
      'export function memoryRoot() { return globalThis.__qcTestMemoryRoot; }',
    ),
  );
  await transpileElectron(dir, 'ai.ts', 'ai.mjs', (out) =>
    out
      .replace(/(['"])\.\/sse-transport\.js\1/g, '$1./sse-transport.mjs$1')
      .replace(
        /export async function completeMemoryPrompt[\s\S]*$/,
        'export async function completeMemoryPrompt(messages, model) { return globalThis.__qcTestCompleteMemory(messages, model); }\n',
      ),
  );

  // Stub db-service.mjs 供 memory-service.mjs 导入
  await writeFile(
    join(dir, 'db-service.mjs'),
    [
      'export const getAppSetting = (...a) => globalThis.__qcTestDbStub.getAppSetting(...a);',
      'export const setAppSetting = (...a) => globalThis.__qcTestDbStub.setAppSetting(...a);',
      'export const getModelConfigs = (...a) => globalThis.__qcTestDbStub.getModelConfigs(...a);',
      'export const getConversationMemoryState = (...a) => globalThis.__qcTestDbStub.getConversationMemoryState(...a);',
      'export const setConversationLoadedMemoryTopics = (...a) => globalThis.__qcTestDbStub.setConversationLoadedMemoryTopics(...a);',
      'export const setConversationMemoryExtractedAt = (...a) => globalThis.__qcTestDbStub.setConversationMemoryExtractedAt(...a);',
      'export const getCompletedMessagesAfter = (...a) => globalThis.__qcTestDbStub.getCompletedMessagesAfter(...a);',
    ].join('\n'),
    'utf8',
  );

  await transpileElectron(dir, 'memory-service.ts', 'memory-service.mjs', (out) =>
    out
      .replace(/(['"])\.\/ai\.js\1/g, '$1./ai.mjs$1')
      .replace(/(['"])\.\/db-service\.js\1/g, '$1./db-service.mjs$1')
      .replace(/(['"])\.\/memory\.js\1/g, '$1./memory.mjs$1'),
  );

  await transpileElectron(dir, 'chat.ts', 'chat.mjs', (out) =>
    out
      .replace(/(['"])\.\/ai\.js\1/g, '$1./ai.mjs$1')
      .replace(/(['"])\.\/commands\.js\1/g, '$1./commands.mjs$1')
      .replace(/(['"])\.\/memory\.js\1/g, '$1./memory.mjs$1')
      .replace(/(['"])\.\/memory-service\.js\1/g, '$1./memory-service.mjs$1')
      .replace(/(['"])\.\/skills\.js\1/g, '$1./skills.mjs$1'),
  );

  const memory = await import(pathToFileURL(join(dir, 'memory.mjs')));
  const memoryService = await import(pathToFileURL(join(dir, 'memory-service.mjs')));
  const chat = await import(pathToFileURL(join(dir, 'chat.mjs')));
  return { memory, memoryService, chat };
}

test('memory-service resolves dedicated memory model and delays extraction until a new conversation starts', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'qc-mem-int-'));
  const memDir = join(tmp, 'memory');

  const defaultModel = {
    id: 'model-default',
    provider: 'openai_compatible',
    model_id: 'default-chat-model',
    display_name: 'Default Model',
    api_key: 'test-key-default',
    api_endpoint: 'https://example.invalid/v1',
    temperature: 0.7,
    max_tokens: null,
    top_p: 1,
    thinking_level: null,
    supports_vision: false,
    is_default: true,
    created_at: 1,
    updated_at: 1,
  };
  const dedicatedModel = {
    ...defaultModel,
    id: 'model-memory',
    model_id: 'dedicated-memory-model',
    display_name: 'Memory Model',
    is_default: false,
  };

  const dbStub = createInMemoryDbStub([defaultModel, dedicatedModel]);
  const extractionCalls = [];

  try {
    const { memory, memoryService } = await loadMemoryStack(dbStub, memDir, async (messages, model) => {
      extractionCalls.push({ modelId: model.model_id, userPrompt: messages[1].content });
      if (messages[0].content.includes('记忆合并助手')) {
        return JSON.stringify({
          description: '黑神话悟空进度（二郎神）与 Boss 攻略记录',
          content: '- 已过小黄龙，当前挑战二郎神',
        });
      }
      if (messages[1].content.includes('二郎神')) {
        return JSON.stringify({
          should_update: true,
          global_memory: null,
          topic_updates: [
            {
              id: 'black-myth-wukong',
              name: '黑神话：悟空',
              description: '黑神话悟空进度与 Boss 攻略记录',
              short_term_id: 'boss-progress',
              short_term_title: 'Boss 推进进度',
              summary: '已过小黄龙，目前打到二郎神',
              new_facts: ['已过小黄龙，目前打到二郎神'],
              explicit_remember: true,
            },
          ],
        });
      }
      if (messages[1].content.includes('小黄龙怎么打')) {
        return JSON.stringify({
          should_update: true,
          global_memory: null,
          topic_updates: [
            {
              id: 'black-myth-wukong',
              name: '黑神话：悟空',
              description: '黑神话悟空进度与 Boss 攻略记录',
              short_term_id: 'boss-progress',
              short_term_title: 'Boss 推进进度',
              summary: '当前卡关小黄龙',
              explicit_remember: false,
            },
          ],
        });
      }
      return '{"should_update": false}';
    });

    // 1. 模型解析：默认跟随默认模型；设置独立记忆模型后优先使用独立记忆模型
    assert.equal(memoryService.resolveMemoryModel().model_id, 'default-chat-model');
    memoryService.setMemoryModelId('model-memory');
    assert.equal(memoryService.resolveMemoryModel().model_id, 'dedicated-memory-model');

    // 2. 在会话 A 中连续对话：绝不触发提取
    dbStub.conversations.set('conv-a', { loaded_memory_topics: [], memory_extracted_at: null });
    dbStub.messages.push(
      { id: 'm1', conversation_id: 'conv-a', role: 'user', content: '黑神话悟空小黄龙怎么打？', status: 'completed', created_at: 1000 },
      { id: 'm2', conversation_id: 'conv-a', role: 'assistant', content: '注意识破与蓄力重棍。', status: 'completed', created_at: 1001 },
    );
    memoryService.notifyConversationMessageStarted('conv-a');
    memoryService.notifyConversationMessageStarted('conv-a');
    await memoryService.enqueueMemoryJob(async () => {});
    assert.equal(extractionCalls.length, 0);

    // 3. 在新会话 B 开始对话：立即后台提取会话 A，且使用独立记忆模型
    dbStub.conversations.set('conv-b', { loaded_memory_topics: [], memory_extracted_at: null });
    memoryService.notifyConversationMessageStarted('conv-b');
    await memoryService.enqueueMemoryJob(async () => {});

    assert.equal(extractionCalls.length, 1);
    assert.equal(extractionCalls[0].modelId, 'dedicated-memory-model');
    const createdTopic = await memory.readMemoryTopicAt(memDir, 'black-myth-wukong');
    assert.ok(createdTopic);
    assert.equal(createdTopic.tier, 'short_term');
    assert.equal(createdTopic.short_term.length, 1);
    assert.match(createdTopic.short_term[0].summary, /小黄龙/);
    assert.equal(dbStub.conversations.get('conv-a').memory_extracted_at, 1001);

    // 4. 在会话 B 中继续发第二条消息：不再重复提取 A
    memoryService.notifyConversationMessageStarted('conv-b');
    await memoryService.enqueueMemoryJob(async () => {});
    assert.equal(extractionCalls.length, 1);

    // 5. 并发边界：回到 A 发新消息且仍在 streaming，此时用户迅速切去 C 发消息
    dbStub.conversations.set('conv-c', { loaded_memory_topics: [], memory_extracted_at: null });
    dbStub.messages.push(
      { id: 'm3', conversation_id: 'conv-a', role: 'user', content: '小黄龙过了，现在打二郎神', status: 'completed', created_at: 2000 },
      { id: 'm4', conversation_id: 'conv-a', role: 'assistant', content: '', status: 'streaming', created_at: 2001 },
    );
    memoryService.markConversationStreaming('conv-a');
    memoryService.notifyConversationMessageStarted('conv-a');
    await memoryService.enqueueMemoryJob(async () => {}); // 提取 B（无新消息）

    const callsBeforeC = extractionCalls.length;
    memoryService.notifyConversationMessageStarted('conv-c');
    await memoryService.enqueueMemoryJob(async () => {});
    // 因 A 仍在 streaming，此时延后提取 A
    assert.equal(extractionCalls.length, callsBeforeC);

    // A 生成完成落库后通知 turn completed -> 触发补提取，仅增量提取 m3/m4
    dbStub.messages[3].content = '二郎神建议用芭蕉扇破盾。';
    dbStub.messages[3].status = 'completed';
    memoryService.unmarkConversationStreaming('conv-a');
    memoryService.notifyConversationTurnCompleted('conv-a');
    await memoryService.enqueueMemoryJob(async () => {});

    assert.equal(extractionCalls.length, callsBeforeC + 2); // 1 次路由 + 1 次晋升合并
    const updatedTopic = await memory.readMemoryTopicAt(memDir, 'black-myth-wukong');
    assert.equal(updatedTopic.tier, 'long_term');
    assert.equal(updatedTopic.reinforce_count, 1);
    assert.match(updatedTopic.content, /二郎神/);
    assert.equal(dbStub.conversations.get('conv-a').memory_extracted_at, 2001);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('runChatLoop injects global memory, loads topic on demand via load_memory, and reuses it on next turn', async () => {
  const tmp = await mkdtemp(join(tmpdir(), 'qc-mem-chat-'));
  const memDir = join(tmp, 'memory');
  const dbStub = createInMemoryDbStub([]);
  const originalFetch = globalThis.fetch;

  try {
    const { memory, memoryService, chat } = await loadMemoryStack(dbStub, memDir, async () => '');
    const t0 = Date.now() - 2 * memory.DAY_MS;
    await memory.writeGlobalMemoryAt(memDir, '## 回复风格偏好\n- 使用中文，结论先行', t0);
    await memory.saveMemoryTopicAt(
      memDir,
      {
        id: 'elden-ring',
        name: '艾尔登法环',
        description: '艾尔登法环进度与配装偏好',
        content: '- 流派：纯近战大剑不用骨灰',
      },
      { now: t0 },
    );
    await memory.saveMemoryTopicAt(
      memDir,
      {
        id: 'python-study',
        name: 'Python 学习',
        description: 'Python 异步编程',
        content: '',
        tier: 'short_term',
        short_term: [
          {
            id: 'asyncio-loop',
            title: 'asyncio 事件循环',
            summary: '最近正在学习 Python 协程与事件循环机制',
            session_count: 2,
            conversation_ids: ['prev-1', 'prev-2'],
            turn_count: 4,
            effective_chars: 320,
            score: 2.35,
            first_seen_at: t0,
            last_seen_at: Date.now() - 3600_000,
          },
        ],
      },
      { now: Date.now() - 3600_000 },
    );

    dbStub.conversations.set('conv-1', { loaded_memory_topics: [], memory_extracted_at: null });

    const seenRequests = [];
    const makeSseResponse = (chunks) => {
      const encoder = new TextEncoder();
      const body = new ReadableStream({
        start(controller) {
          for (const chunk of chunks) {
            controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
          }
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        },
      });
      return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
    };

    let fetchCount = 0;
    globalThis.fetch = async (_url, init) => {
      const payload = JSON.parse(init.body);
      seenRequests.push(payload);
      fetchCount++;

      // Turn 1 Round 1: 模型调用 load_memory 加载 elden-ring
      if (fetchCount === 1) {
        return makeSseResponse([
          {
            choices: [
              {
                delta: {
                  tool_calls: [
                    {
                      index: 0,
                      id: 'call_mem_1',
                      type: 'function',
                      function: { name: 'load_memory', arguments: '{"topics":["elden-ring"]}' },
                    },
                  ],
                },
                finish_reason: 'tool_calls',
              },
            ],
          },
        ]);
      }

      // Turn 1 Round 2 & Turn 2 Round 1: 直接输出回答
      return makeSseResponse([
        { choices: [{ delta: { content: '建议大剑跳劈压制。' }, finish_reason: 'stop' }] },
      ]);
    };

    const fakeModel = {
      provider: 'openai_compatible',
      model_id: 'test-model',
      api_key: 'k',
      api_endpoint: 'https://example.invalid/v1',
      temperature: 0.7,
      max_tokens: null,
      top_p: 1,
    };

    // 第 1 轮：携带全局记忆 + 主题目录 + load_memory 工具
    const toolEvents = [];
    const turn1 = await chat.runChatLoop(
      {
        model: fakeModel,
        messages: [
          { role: 'system', content: 'BASE SYSTEM' },
          { role: 'user', content: '法环女武神怎么打？' },
        ],
        memoryContext: memoryService.createChatMemoryContext('conv-1'),
      },
      (ev) => {
        if (ev.type === 'tool_start') toolEvents.push(ev.names);
      },
    );

    assert.equal(turn1.ok, true);
    assert.deepEqual(toolEvents, [['load_memory']]);
    assert.ok(seenRequests[0].tools.some((t) => t.function.name === 'load_memory'));
    const turn1System = seenRequests[0].messages.find((m) => m.role === 'system' && m.content.includes('Global User Memory'));
    assert.ok(turn1System);
    assert.match(turn1System.content, /结论先行/);
    assert.match(turn1System.content, /Recent Discussion Signals/);
    assert.match(turn1System.content, /\[python-study\] asyncio 事件循环/);
    assert.match(turn1System.content, /Strict relevance boundary/);
    assert.match(turn1System.content, /Available Memory Topics/);
    assert.match(turn1System.content, /elden-ring/);
    // 候选 short_term 主题不挤占正式 Available Memory Topics 目录
    assert.ok(!turn1System.content.includes('- python-study (Python 学习)'));

    // 工具返回结果包含主题正文，且已持久化到同会话复用列表
    const toolResultMsg = seenRequests[1].messages.find((m) => m.role === 'tool' && m.tool_call_id === 'call_mem_1');
    assert.ok(toolResultMsg);
    assert.match(toolResultMsg.content, /纯近战大剑不用骨灰/);
    assert.deepEqual(dbStub.conversations.get('conv-1').loaded_memory_topics, ['elden-ring']);

    // 验证 last_used_at 已被刷新
    const touchedTopic = await memory.readMemoryTopicAt(memDir, 'elden-ring');
    assert.ok(touchedTopic.last_used_at > t0);

    // 第 2 轮（同会话追问）：直接复用已加载的 elden-ring 正文，无需再次提供 load_memory（已无未加载主题）
    const turn2 = await chat.runChatLoop(
      {
        model: fakeModel,
        messages: [
          { role: 'system', content: 'BASE SYSTEM' },
          { role: 'user', content: '法环女武神怎么打？' },
          { role: 'assistant', content: '建议大剑跳劈压制。' },
          { role: 'user', content: '那水鸟乱舞怎么躲？' },
        ],
        memoryContext: memoryService.createChatMemoryContext('conv-1'),
      },
      () => {},
    );

    assert.equal(turn2.ok, true);
    const turn2System = seenRequests[2].messages.find((m) => m.role === 'system' && m.content.includes('Active Topic Memory'));
    assert.ok(turn2System);
    assert.match(turn2System.content, /纯近战大剑不用骨灰/);
    assert.ok(!turn2System.content.includes('Available Memory Topics'));
    assert.ok(!seenRequests[2].tools.some((t) => t.function.name === 'load_memory'));
  } finally {
    globalThis.fetch = originalFetch;
    await rm(tmp, { recursive: true, force: true });
  }
});

test('Settings UI exposes Memory tab and dual MemoryModelSelector entry points', async () => {
  const settingsPanel = await readFile(join(projectRoot, 'src/components/settings/SettingsPanel.tsx'), 'utf8');
  const memorySettings = await readFile(join(projectRoot, 'src/components/settings/MemorySettings.tsx'), 'utf8');
  const thinkingSummary = await readFile(join(projectRoot, 'src/utils/thinkingSummary.ts'), 'utf8');

  assert.match(settingsPanel, /key:\s*'memory'/);
  assert.match(settingsPanel, /label:\s*'记忆'/);
  assert.match(settingsPanel, /<MemoryModelSelector/);
  assert.match(settingsPanel, /<MemorySettings/);
  assert.match(memorySettings, /<MemoryModelSelector/);
  assert.match(thinkingSummary, /load_memory:\s*'正在检索记忆'/);
});
