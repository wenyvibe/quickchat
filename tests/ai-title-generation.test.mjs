import assert from 'node:assert/strict';
import test from 'node:test';

import { importAiService } from './lib/import-ai.mjs';

function modelConfig(overrides = {}) {
  return {
    id: 'model-1',
    provider: 'openai_compatible',
    model_id: 'gemini-3-flash-preview',
    display_name: 'Gemini',
    api_key: 'test-key',
    api_endpoint: 'https://example.test/v1',
    temperature: 0.7,
    max_tokens: 1024,
    top_p: 0.95,
    thinking_level: null,
    supports_vision: false,
    is_default: true,
    created_at: 1,
    updated_at: 1,
    ...overrides,
  };
}

test('conversation title generation uses the passed model instead of a hard-coded OpenRouter model', async () => {
  const { generateConversationTitle } = await importAiService();
  let requestUrl;
  let requestBody;

  globalThis.fetch = async (url, init) => {
    requestUrl = String(url);
    requestBody = JSON.parse(init.body);
    return new Response(JSON.stringify({
      choices: [{ message: { content: '「Redis 数据结构」' } }],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const title = await generateConversationTitle([
    { role: 'user', content: '# Redis 底层数据结构：压缩列表与 Listpack 详解' },
    { role: 'assistant', content: 'Redis 使用紧凑编码优化小对象。' },
  ], modelConfig());

  assert.equal(requestUrl, 'https://example.test/v1/chat/completions');
  assert.equal(requestBody.model, 'gemini-3-flash-preview');
  assert.equal(requestBody.stream, false);
  assert.equal('max_tokens' in requestBody, false);
  assert.equal('temperature' in requestBody, false);
  assert.equal('top_p' in requestBody, false);
  assert.match(requestBody.messages[0].content, /10\s*个汉字以内/);
  assert.equal(title, 'Redis 数据结构');
});

test('conversation title generation works with thinking models and clamps to 10 Chinese characters', async () => {
  const { generateConversationTitle, cleanTitleText } = await importAiService();

  // 1) reasoning_content + 正常 content（思考模型标准响应）
  globalThis.fetch = async () => new Response(JSON.stringify({
    choices: [{
      message: {
        reasoning_content: '用户讨论了桌面端深色主题与设置页重构，需要提炼一个十个字以内的标题。',
        content: '「桌面端深色主题与设置页全面优化重构方案」',
      },
    }],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });

  const longTitle = await generateConversationTitle(
    [{ role: 'user', content: '优化桌面端深色主题和设置页面' }],
    modelConfig({ model_id: 'deepseek-reasoner' }),
  );
  assert.equal(longTitle, '桌面端深色主题与设置');
  assert.equal(Array.from(longTitle).length, 10);

  // 2) 内联 <think>...</think> 标签 + 多行内容
  globalThis.fetch = async () => new Response(JSON.stringify({
    choices: [{
      message: {
        content: '<think>\n分析对话主题...\n</think>\n\n**标题：深色主题与代码高亮**\n（附说明）',
      },
    }],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });

  const strippedTitle = await generateConversationTitle(
    [{ role: 'user', content: '改一下深色主题' }],
    modelConfig({ model_id: 'qwen3-thinking' }),
  );
  assert.equal(strippedTitle, '深色主题与代码高亮');

  // 3) 结构化 content 数组（含 thinking 块 + text 块）
  globalThis.fetch = async () => new Response(JSON.stringify({
    choices: [{
      message: {
        content: [
          { type: 'thinking', thinking: '先推理再给标题' },
          { type: 'text', text: 'Cloudflare 同步配置' },
        ],
      },
    }],
  }), { status: 200, headers: { 'Content-Type': 'application/json' } });

  const structuredTitle = await generateConversationTitle(
    [{ role: 'user', content: '配置 Cloudflare 同步' }],
    modelConfig({ model_id: 'claude-thinking' }),
  );
  assert.equal(structuredTitle, 'Cloudflare 同步配置');

  // 4) 未闭合 <think> 截断不能泄露成标题
  assert.equal(cleanTitleText('<think>思考到一半被截断'), null);
  // 5) 英文截断回退到词边界，不超过等效 10 个汉字宽度（20 半角单位）
  assert.equal(cleanTitleText('Cloudflare Workers Deployment Guide'), 'Cloudflare Workers');
});

test('fallback conversation title cleans the first user message and enforces 10-Chinese-char width', async () => {
  const { generateFallbackConversationTitle, isPlaceholderConversationTitle } = await importAiService();

  assert.equal(isPlaceholderConversationTitle('New Chat'), true);
  assert.equal(
    generateFallbackConversationTitle([
      {
        role: 'user',
        content: '# Redis 底层数据结构：压缩列表与 Listpack 详解\n\n<!-- attachments:[] -->',
      },
    ]),
    'Redis 底层数据结构',
  );
  assert.equal(
    generateFallbackConversationTitle([
      {
        role: 'user',
        content: '请帮我把桌面端设置页面的多余标题和描述全部清理一下',
      },
    ]),
    '请帮我把桌面端设置页',
  );
});
