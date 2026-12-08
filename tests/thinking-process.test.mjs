import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import test from 'node:test';
import ts from 'typescript';

import { importAiService } from './lib/import-ai.mjs';

const projectRoot = dirname(dirname(fileURLToPath(import.meta.url)));
const buildRoot = join(projectRoot, 'tests', '.transpiled');

const compilerOptions = {
  module: ts.ModuleKind.ESNext,
  target: ts.ScriptTarget.ES2022,
  verbatimModuleSyntax: true,
};

async function loadTranspiledTs(relPath) {
  const source = await readFile(join(projectRoot, relPath), 'utf8');
  const output = ts.transpileModule(source, { compilerOptions }).outputText;
  const dir = join(buildRoot, `tp-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await mkdir(dir, { recursive: true });
  const filePath = join(dir, 'mod.mjs');
  await writeFile(filePath, output, 'utf8');
  return import(pathToFileURL(filePath));
}

async function loadChatLoopModule() {
  const dir = join(buildRoot, `chat-${Date.now()}-${Math.random().toString(36).slice(2)}`);
  await mkdir(dir, { recursive: true });

  for (const name of ['sse-transport', 'ai', 'chat']) {
    const source = await readFile(join(projectRoot, 'electron', `${name}.ts`), 'utf8');
    let output = ts.transpileModule(source, { compilerOptions }).outputText;
    if (name === 'chat') {
      output = output
        .replace(/from '\.\/commands\.js';/, "from './commands.mjs';")
        .replace(/from '\.\/memory\.js';/, "from './memory.mjs';")
        .replace(/from '\.\/skills\.js';/, "from './skills.mjs';")
        .replace(/from '\.\/ai\.js';/, "from './ai.mjs';");
    } else if (name === 'ai') {
      output = output.replace(/from '\.\/sse-transport\.js';/, "from './sse-transport.mjs';");
    }
    await writeFile(join(dir, `${name}.mjs`), output, 'utf8');
  }

  await writeFile(
    join(dir, 'commands.mjs'),
    `
    export async function fetchUrl(url) { return { url, title: 'Example', content: 'Doc body', truncated: false }; }
    export function formatUrlContent(p) { return 'URL:' + p.url + ' ' + p.content; }
    export async function searchWeb(query) { return { results: [{ title: 'Result', url: 'https://example.com', content: 'Info for ' + query }] }; }
    export function normalizeTavilySearchResponse(d) { return d.results ?? []; }
    export function formatSearchResults(q, r) { return 'SEARCH:' + q + ' (' + r.length + ')'; }
    `,
    'utf8',
  );
  await writeFile(join(dir, 'memory.mjs'), 'export function buildMemorySystemPrompt() { return null; }\n', 'utf8');
  await writeFile(
    join(dir, 'skills.mjs'),
    'export async function listSkills() { return []; }\nexport async function readSkill() { return ""; }\n',
    'utf8',
  );

  return import(pathToFileURL(join(dir, 'chat.mjs')));
}

function makeSseResponse(events) {
  const body = events.map((ev) => `data: ${JSON.stringify(ev)}\n\n`).join('') + 'data: [DONE]\n\n';
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode(body));
        controller.close();
      },
    }),
    { status: 200, headers: { 'Content-Type': 'text/event-stream' } },
  );
}

function fakeModel() {
  return {
    provider: 'openai_compatible',
    model_id: 'test-thinking-model',
    api_key: 'test-key',
    api_endpoint: 'https://example.test/v1',
    temperature: 0.7,
    max_tokens: null,
    top_p: 1.0,
  };
}

test('extractFallbackThinkingSummary extracts paired headings, tool actions, and clean prose', async () => {
  const { extractFallbackThinkingSummary, cleanThinkingSummary } = await importAiService();

  assert.equal(
    extractFallbackThinkingSummary('**方案分析**\n比较架构 A 和 B\n\n**成本概览**\n估算月度费用'),
    '方案分析和成本概览',
  );
  assert.equal(
    extractFallbackThinkingSummary('> **搜索网页**：Cloudflare Workers 价格'),
    '检索「Cloudflare W…」',
  );
  assert.equal(
    extractFallbackThinkingSummary('> **搜索网页**：短词'),
    '检索「短词」',
  );
  assert.equal(
    extractFallbackThinkingSummary('> **搜索网页**：价格\n> **读取网页**：https://example.com'),
    '搜索并读取网页资料',
  );
  assert.equal(
    cleanThinkingSummary('思考内容：「方案分析和成本概览。」'),
    '方案分析和成本概览',
  );
  assert.equal(cleanThinkingSummary('正在思考中'), null);
});

test('desktop thinkingSummary helper formats concise tool activity labels', async () => {
  const helper = await loadTranspiledTs('src/utils/thinkingSummary.ts');
  assert.equal(helper.formatToolActivityLabel(['web_search']), '正在搜索网页');
  assert.equal(helper.formatToolActivityLabel(['read_url']), '正在读取网页');
  assert.equal(helper.formatToolActivityLabel(['use_skill']), '正在加载技能');
  assert.equal(helper.formatToolActivityLabel(['load_memory']), '正在检索记忆');
  assert.equal(helper.formatToolActivityLabel(['web_search', 'read_url']), '正在搜索网页 · 读取网页');
  assert.equal(
    helper.extractFallbackThinkingSummary('### 方案分析\n细节\n### 成本概览\n预算'),
    '方案分析和成本概览',
  );
});

test('generateThinkingSummary calls the passed model and cleans its one-line summary', async () => {
  const { generateThinkingSummary } = await importAiService();
  const originalFetch = globalThis.fetch;
  let capturedBody = null;

  globalThis.fetch = async (_url, init) => {
    capturedBody = JSON.parse(init.body);
    return new Response(
      JSON.stringify({ choices: [{ message: { content: '「方案分析和成本概览」' } }] }),
      { status: 200, headers: { 'Content-Type': 'application/json' } },
    );
  };

  try {
    const summary = await generateThinkingSummary('先分析方案，再评估成本。', fakeModel());
    assert.equal(capturedBody.model, 'test-thinking-model');
    assert.equal(capturedBody.stream, false);
    assert.equal('max_tokens' in capturedBody, false);
    assert.equal('temperature' in capturedBody, false);
    assert.equal('top_p' in capturedBody, false);
    assert.equal(summary, '方案分析和成本概览');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('generateThinkingSummary strips inline think blocks and handles structured content arrays', async () => {
  const { generateThinkingSummary, cleanThinkingSummary } = await importAiService();
  const originalFetch = globalThis.fetch;

  globalThis.fetch = async () => new Response(
    JSON.stringify({
      choices: [{
        message: {
          reasoning_content: '思考怎么概括',
          content: '<think>分析一下</think>\n排查思考模型标题截断',
        },
      }],
    }),
    { status: 200, headers: { 'Content-Type': 'application/json' } },
  );

  try {
    const summary = await generateThinkingSummary('先排查 max_tokens，再修复思考标签。', fakeModel());
    assert.equal(summary, '排查思考模型标题截断');
    assert.equal(cleanThinkingSummary('<think>未闭合的思考'), null);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('runChatLoop accumulates multi-round reasoning, records tool steps, and hides pre-tool preamble from final answer', async () => {
  const { runChatLoop } = await loadChatLoopModule();
  const originalFetch = globalThis.fetch;
  let round = 0;

  globalThis.fetch = async () => {
    round++;
    if (round === 1) {
      return makeSseResponse([
        { choices: [{ delta: { reasoning_content: '第一轮：先查最新价格。' } }] },
        { choices: [{ delta: { content: '让我帮你先联网搜索一下。' } }] },
        {
          choices: [
            {
              delta: {
                tool_calls: [
                  {
                    index: 0,
                    id: 'call_search_1',
                    type: 'function',
                    function: { name: 'web_search', arguments: '{"query":"Cloudflare 价格"}' },
                  },
                ],
              },
              finish_reason: 'tool_calls',
            },
          ],
        },
      ]);
    }
    return makeSseResponse([
      { choices: [{ delta: { reasoning_content: '第二轮：汇总检索到的成本信息。' } }] },
      { choices: [{ delta: { content: '最终回答：免费套餐即可起步。' }, finish_reason: 'stop' }] },
    ]);
  };

  const events = [];
  try {
    const outcome = await runChatLoop(
      {
        model: fakeModel(),
        messages: [{ role: 'user', content: 'Cloudflare 贵吗？' }],
      },
      (ev) => events.push(ev),
    );

    assert.equal(outcome.ok, true);
    // 最终回答只包含最终一轮回答，不包含工具调用前的过渡前言
    assert.equal(outcome.content, '最终回答：免费套餐即可起步。');
    assert.ok(!outcome.content.includes('让我帮你先联网搜索一下'));

    // 思考与工具过程统一收拢进 reasoningContent，且两轮思考均保留
    assert.match(outcome.reasoningContent, /第一轮：先查最新价格/);
    assert.match(outcome.reasoningContent, /让我帮你先联网搜索一下/);
    assert.match(outcome.reasoningContent, /> \*\*搜索网页\*\*：Cloudflare 价格/);
    assert.match(outcome.reasoningContent, /第二轮：汇总检索到的成本信息/);

    // 流式阶段先重置过渡前言为空，再触发工具事件
    assert.ok(events.some((ev) => ev.type === 'text' && ev.delta === '' && ev.accumulated === ''));
    assert.ok(events.some((ev) => ev.type === 'tool_start' && ev.names.includes('web_search')));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('desktop and mobile thinking UIs hide process by default with circular bot face and height-limited downward card', async () => {
  const desktopThinking = await readFile(join(projectRoot, 'src/components/chat/ThinkingBlock.tsx'), 'utf8');
  const desktopMessageContent = await readFile(join(projectRoot, 'src/components/chat/MessageContent.tsx'), 'utf8');
  const mobileThinking = await readFile(join(projectRoot, 'mobile/src/components/ThinkingBlock.tsx'), 'utf8');
  const mobileMessageBubble = await readFile(join(projectRoot, 'mobile/src/components/MessageBubble.tsx'), 'utf8');

  // 桌面端：默认收起、极简纯双眼圆形小圆脸（无嘴无外环）、单行截断、向下展开限高卡片、移除独立 ActivityPill
  assert.match(desktopThinking, /useState\(false\)/);
  assert.doesNotMatch(desktopThinking, /manualExpanded \?\? isLive/);
  assert.match(desktopThinking, /export const BotFace/);
  assert.match(desktopThinking, /qc-bot-happy-pop/);
  assert.match(desktopThinking, /qc-bot-smile-eyes/);
  assert.doesNotMatch(desktopThinking, /qc-bot-orbit/);
  assert.doesNotMatch(desktopThinking, /M8\.8 13\.85/);
  assert.match(desktopThinking, /origin-top/);
  assert.match(desktopThinking, /max-h-\[280px\]/);
  assert.match(desktopThinking, /truncate/);
  assert.doesNotMatch(desktopMessageContent, /ActivityPill/);
  assert.match(desktopMessageContent, /thinkingSummary/);

  // 移动端：默认收起、极简纯双眼圆形小圆脸（无嘴无外环）、单行 numberOfLines={1}、Reanimated 向下展开限高卡片、移除独立 toolPill
  assert.match(mobileThinking, /useState\(false\)/);
  assert.doesNotMatch(mobileThinking, /manualExpanded \?\? isLive/);
  assert.match(mobileThinking, /export const BotFace/);
  assert.doesNotMatch(mobileThinking, /thinkMouth|toolMouth/);
  assert.match(mobileThinking, /smileEyesStyle/);
  assert.match(mobileThinking, /MAX_CARD_BODY_HEIGHT/);
  assert.match(mobileThinking, /numberOfLines=\{1\}/);
  assert.match(mobileThinking, /cardCollapseStyle/);
  assert.doesNotMatch(mobileMessageBubble, /toolPill/);
  assert.match(mobileMessageBubble, /thinking_summary/);
});
