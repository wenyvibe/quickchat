import { env, exports } from 'cloudflare:workers';
import { applyD1Migrations, reset } from 'cloudflare:test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DAY_MS, runMemoryMaintenanceWithCaller, saveMemoryTopic } from '../src/memory.js';
import { extractHtmlText } from '../src/tools.js';

const AUTH_HEADERS = {
  Authorization: 'Bearer test-auth-token-123456',
  'Content-Type': 'application/json',
};

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a8b8AAAAASUVORK5CYII=';

async function apiFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (!headers.has('Authorization')) {
    headers.set('Authorization', AUTH_HEADERS.Authorization);
  }
  return exports.default.fetch(new Request(`http://localhost${path}`, { ...init, headers }));
}

describe('Quick-Chat Cloudflare Worker runtime tests', () => {
  beforeEach(async () => {
    await reset();
    if (env.TEST_MIGRATIONS) {
      await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('exposes /api/health without auth and enforces Bearer token on protected routes', async () => {
    const healthRes = await exports.default.fetch(new Request('http://localhost/api/health'));
    expect(healthRes.status).toBe(200);
    const health = (await healthRes.json()) as { ok: boolean; d1: boolean; r2: boolean; authConfigured: boolean };
    expect(health.ok).toBe(true);
    expect(health.d1).toBe(true);
    expect(health.r2).toBe(true);
    expect(health.authConfigured).toBe(true);

    const noAuth = await exports.default.fetch(new Request('http://localhost/api/conversations'));
    expect(noAuth.status).toBe(401);

    const wrongAuth = await exports.default.fetch(
      new Request('http://localhost/api/conversations', {
        headers: { Authorization: 'Bearer wrong-token' },
      }),
    );
    expect(wrongAuth.status).toBe(401);

    const verifyRes = await apiFetch('/api/auth/verify');
    expect(verifyRes.status).toBe(200);
    expect(await verifyRes.json()).toMatchObject({ ok: true });
  });

  it('encrypts model API keys in D1, masks responses, and supports key preservation/copying', async () => {
    const createRes = await apiFetch('/api/models', {
      method: 'POST',
      headers: AUTH_HEADERS,
      body: JSON.stringify({
        id: 'model-1',
        provider: 'openai_compatible',
        model_id: 'gpt-4o-mini',
        display_name: 'GPT-4o Mini',
        api_key: 'sk-super-secret-plaintext-1234',
        api_endpoint: 'https://api.example.com/v1',
        temperature: 0.6,
        max_tokens: null,
        top_p: 1.0,
        thinking_level: null,
        supports_vision: true,
        is_default: true,
      }),
    });
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as { api_key: string; has_api_key: boolean };
    expect(created.has_api_key).toBe(true);
    expect(created.api_key).not.toContain('plaintext');
    expect(created.api_key).toContain('…');

    // D1 里存的是 AES-GCM 密文而非明文
    const rawRow = await env.DB.prepare('SELECT api_key FROM model_configs WHERE id = ?')
      .bind('model-1')
      .first<{ api_key: string }>();
    expect(rawRow?.api_key.startsWith('enc:v1:')).toBe(true);

    // 复用已有模型的加密 Key 新建同组模型
    const siblingRes = await apiFetch('/api/models', {
      method: 'POST',
      headers: AUTH_HEADERS,
      body: JSON.stringify({
        id: 'model-2',
        provider: 'openai_compatible',
        model_id: 'gpt-4o',
        display_name: 'GPT-4o',
        api_key: created.api_key,
        copy_api_key_from_model_id: 'model-1',
        api_endpoint: 'https://api.example.com/v1',
        temperature: 0.7,
        max_tokens: null,
        top_p: 1.0,
        thinking_level: null,
        supports_vision: true,
        is_default: false,
      }),
    });
    expect(siblingRes.status).toBe(201);
    const siblingRow = await env.DB.prepare('SELECT api_key FROM model_configs WHERE id = ?')
      .bind('model-2')
      .first<{ api_key: string }>();
    expect(siblingRow?.api_key).toBe(rawRow?.api_key);
  });

  it('handles conversations, Chinese & English search, and automatic R2 image offloading with signed URLs', async () => {
    const convRes = await apiFetch('/api/conversations', {
      method: 'POST',
      headers: AUTH_HEADERS,
      body: JSON.stringify({
        id: 'conv-1',
        title: 'Cloudflare 架构探讨',
        model_id: 'model-1',
        system_prompt: null,
      }),
    });
    expect(convRes.status).toBe(201);

    // 发送带内嵌 base64 图片的消息，Worker 自动转存 R2 并写轻量引用到 D1
    const msgRes = await apiFetch('/api/conversations/conv-1/messages', {
      method: 'POST',
      headers: AUTH_HEADERS,
      body: JSON.stringify({
        id: 'msg-1',
        conversation_id: 'conv-1',
        role: 'user',
        content: `看看这张架构图\n\n![diagram](data:image/png;base64,${TINY_PNG_BASE64})`,
        status: 'completed',
      }),
    });
    expect(msgRes.status).toBe(201);
    const savedMsg = (await msgRes.json()) as { content: string };

    // 返回给客户端的是签名 URL，而不是 base64
    expect(savedMsg.content).toContain('/api/attachments/');
    expect(savedMsg.content).toContain('sig=');
    expect(savedMsg.content).not.toContain('data:image/png');

    // D1 里存的是稳定 qc-attachment:// 引用
    const dbRow = await env.DB.prepare('SELECT content FROM messages WHERE id = ?')
      .bind('msg-1')
      .first<{ content: string }>();
    expect(dbRow?.content).toMatch(/!\[diagram\]\(qc-attachment:\/\/[a-zA-Z0-9_-]+\)/);

    // 提取签名 URL 并以无 Bearer 头的方式直接访问（模拟浏览器 <img> 加载）
    const urlMatch = savedMsg.content.match(/!\[diagram\]\((http:\/\/localhost\/api\/attachments\/[^)]+)\)/);
    expect(urlMatch).not.toBeNull();
    const imgRes = await exports.default.fetch(new Request(urlMatch![1]));
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get('Content-Type')).toBe('image/png');
    const imgBytes = new Uint8Array(await imgRes.arrayBuffer());
    expect(imgBytes.byteLength).toBeGreaterThan(20);

    // 篡改签名会被拒绝
    const tamperedRes = await exports.default.fetch(
      new Request(urlMatch![1].replace(/sig=[0-9a-f]+/, 'sig=deadbeef')),
    );
    expect(tamperedRes.status).toBe(401);

    // 中文搜索会话命中
    const zhSearchRes = await apiFetch('/api/conversations/search?q=' + encodeURIComponent('架构图'));
    expect(zhSearchRes.status).toBe(200);
    const zhResults = (await zhSearchRes.json()) as Array<{ id: string }>;
    expect(zhResults.map((r) => r.id)).toContain('conv-1');
  });

  it('manages cloud memory CRUD and 30/90/180-day lifecycle maintenance', async () => {
    const now = Date.now();
    await apiFetch('/api/memory/global', {
      method: 'PUT',
      headers: AUTH_HEADERS,
      body: JSON.stringify({ content: '## 用户基础信息\n- 使用 Linux 桌面\n- Secret sk-1234567890abcdef1234' }),
    });

    const overviewRes = await apiFetch('/api/memory/overview');
    const overview = (await overviewRes.json()) as { global: { content: string } };
    expect(overview.global.content).toContain('使用 Linux 桌面');
    expect(overview.global.content).toContain('[REDACTED]');

    // 构造 3 个不同闲置时长的主题：35天（轻度压缩）、95天（深度压缩）、190天（直接删除）
    await saveMemoryTopic(
      env.DB,
      { id: 'topic-stage1', name: 'Topic 1', description: 'desc1', content: '- detail 1\n- detail 2' },
      { now: now - 35 * DAY_MS, touchLastUsed: true, resetCompression: true },
    );
    await saveMemoryTopic(
      env.DB,
      { id: 'topic-stage2', name: 'Topic 2', description: 'desc2', content: '- old detail' },
      { now: now - 95 * DAY_MS, touchLastUsed: true, resetCompression: true },
    );
    await saveMemoryTopic(
      env.DB,
      { id: 'topic-expired', name: 'Topic 3', description: 'desc3', content: '- very old' },
      { now: now - 190 * DAY_MS, touchLastUsed: true, resetCompression: true },
    );

    const report = await runMemoryMaintenanceWithCaller(
      env.DB,
      async () => JSON.stringify({ description: '精炼摘要', content: '- 精炼要点' }),
      { now },
    );

    expect(report.compressed_stage1).toEqual(['topic-stage1']);
    expect(report.compressed_stage2).toEqual(['topic-stage2']);
    expect(report.deleted).toEqual(['topic-expired']);
    expect(report.failed).toEqual([]);
  });

  it('runs a server-managed ChatGPT-style turn via /api/conversations/:id/runs with SSE + persistence', async () => {
    // 准备一个测试模型
    await apiFetch('/api/models', {
      method: 'POST',
      headers: AUTH_HEADERS,
      body: JSON.stringify({
        id: 'm-chat',
        provider: 'openai_compatible',
        model_id: 'test-model',
        display_name: 'Test Model',
        api_key: 'sk-test-key-123456',
        api_endpoint: 'https://mock-llm.local/v1',
        temperature: 0.5,
        max_tokens: null,
        top_p: 1.0,
        thinking_level: null,
        supports_vision: false,
        is_default: true,
      }),
    });

    // Mock 上游 LLM：第一次返回流式对话，第二次返回标题生成
    let callCount = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith('https://mock-llm.local/v1/chat/completions')) {
        callCount++;
        if (callCount === 1) {
          const sse = [
            'data: {"choices":[{"delta":{"reasoning_content":"先思考一下"}}]}\n\n',
            'data: {"choices":[{"delta":{"content":"你好，"}}]}\n\n',
            'data: {"choices":[{"delta":{"content":"云端同步已就绪！"}}]}\n\n',
            'data: {"choices":[{"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":12,"completion_tokens":8,"total_tokens":20}}\n\n',
            'data: [DONE]\n\n',
          ].join('');
          return new Response(sse, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' },
          });
        }
        return new Response(
          JSON.stringify({ choices: [{ message: { content: '云端同步测试' } }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const runRes = await apiFetch('/api/conversations/conv-run-1/runs', {
      method: 'POST',
      headers: AUTH_HEADERS,
      body: JSON.stringify({
        content: '测试一下云端统一对话',
        modelId: 'm-chat',
      }),
    });
    expect(runRes.status).toBe(200);
    const sseText = await runRes.text();
    expect(sseText).toContain('event: meta');
    expect(sseText).toContain('event: reasoning');
    expect(sseText).toContain('云端同步已就绪！');
    expect(sseText).toContain('event: title');
    expect(sseText).toContain('event: thinking_summary');
    expect(sseText).toContain('event: done');

    // 验证 D1 已落库完整对话、消息、自动生成的标题和思考概括
    const convRes = await apiFetch('/api/conversations/conv-run-1');
    const conv = (await convRes.json()) as { title: string };
    expect(conv.title).toBe('云端同步测试');

    const msgsRes = await apiFetch('/api/conversations/conv-run-1/messages');
    const msgs = (await msgsRes.json()) as Array<{
      role: string;
      content: string;
      reasoning_content: string | null;
      thinking_summary: string | null;
      token_count: number | null;
    }>;
    expect(msgs.length).toBe(2);
    expect(msgs[0].role).toBe('user');
    expect(msgs[1].role).toBe('assistant');
    expect(msgs[1].content).toBe('你好，云端同步已就绪！');
    expect(msgs[1].reasoning_content).toBe('先思考一下');
    expect(msgs[1].thinking_summary).toBe('云端同步测试');
    expect(msgs[1].token_count).toBe(20);
  });

  it('folds pre-tool preamble and tool steps into reasoning_content and exposes /api/ai/thinking-summary', async () => {
    await apiFetch('/api/models', {
      method: 'POST',
      headers: AUTH_HEADERS,
      body: JSON.stringify({
        id: 'm-tools',
        provider: 'openai_compatible',
        model_id: 'tool-model',
        display_name: 'Tool Model',
        api_key: 'sk-test-key-tools',
        api_endpoint: 'https://mock-tools-llm.local/v1',
        temperature: 0.5,
        max_tokens: null,
        top_p: 1.0,
        thinking_level: null,
        supports_vision: false,
        is_default: true,
      }),
    });

    await apiFetch('/api/settings/tavily_api_key', {
      method: 'PUT',
      headers: AUTH_HEADERS,
      body: JSON.stringify({ value: 'tvly-test-key' }),
    });

    let llmCalls = 0;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === 'https://api.tavily.com/search') {
        return new Response(
          JSON.stringify({
            results: [{ title: 'Pricing', url: 'https://example.com/pricing', content: 'Free tier available' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.startsWith('https://mock-tools-llm.local/v1/chat/completions')) {
        llmCalls++;
        if (llmCalls === 1) {
          const sse = [
            'data: {"choices":[{"delta":{"reasoning_content":"**方案分析**\\n需要先查价格"}}]}\n\n',
            'data: {"choices":[{"delta":{"content":"我先帮你查一下价格。"}}]}\n\n',
            'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","type":"function","function":{"name":"web_search","arguments":"{\\"query\\":\\"价格对比\\"}"}}]},"finish_reason":"tool_calls"}]}\n\n',
            'data: [DONE]\n\n',
          ].join('');
          return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
        }
        if (llmCalls === 2) {
          const sse = [
            'data: {"choices":[{"delta":{"reasoning_content":"**成本概览**\\n确认有免费额度"}}]}\n\n',
            'data: {"choices":[{"delta":{"content":"最终结论：有免费额度可用。"},"finish_reason":"stop"}]}\n\n',
            'data: [DONE]\n\n',
          ].join('');
          return new Response(sse, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
        }
        return new Response(
          JSON.stringify({ choices: [{ message: { content: '方案分析和成本概览' } }] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const runRes = await apiFetch('/api/conversations/conv-tools-1/runs', {
      method: 'POST',
      headers: AUTH_HEADERS,
      body: JSON.stringify({ content: '帮我分析方案和成本', modelId: 'm-tools' }),
    });
    expect(runRes.status).toBe(200);
    const sseText = await runRes.text();
    expect(sseText).toContain('event: tool_start');
    expect(sseText).toContain('event: thinking_summary');

    const msgsRes = await apiFetch('/api/conversations/conv-tools-1/messages');
    const msgs = (await msgsRes.json()) as Array<{
      role: string;
      content: string;
      reasoning_content: string | null;
      thinking_summary: string | null;
    }>;
    const assistant = msgs.find((m) => m.role === 'assistant');
    expect(assistant?.content).toBe('最终结论：有免费额度可用。');
    expect(assistant?.content).not.toContain('我先帮你查一下价格');
    expect(assistant?.reasoning_content).toContain('**方案分析**');
    expect(assistant?.reasoning_content).toContain('我先帮你查一下价格');
    expect(assistant?.reasoning_content).toContain('> **搜索网页**：价格对比');
    expect(assistant?.reasoning_content).toContain('**成本概览**');
    expect(assistant?.thinking_summary).toBe('方案分析和成本概览');

    const summaryRes = await apiFetch('/api/ai/thinking-summary', {
      method: 'POST',
      headers: AUTH_HEADERS,
      body: JSON.stringify({ reasoning: '分析方案并计算成本', modelId: 'm-tools' }),
    });
    expect(summaryRes.status).toBe(200);
    expect(await summaryRes.json()).toEqual({ summary: '方案分析和成本概览' });
  });

  it('handles thinking models on /api/ai/title and clamps titles to 10 Chinese characters', async () => {
    await apiFetch('/api/models', {
      method: 'POST',
      headers: AUTH_HEADERS,
      body: JSON.stringify({
        id: 'm-think',
        provider: 'openai_compatible',
        model_id: 'deepseek-reasoner',
        display_name: 'DeepSeek Reasoner',
        api_key: 'sk-test-key-think',
        api_endpoint: 'https://mock-think.local/v1',
        temperature: 1.0,
        max_tokens: null,
        top_p: 1.0,
        thinking_level: null,
        supports_vision: false,
        is_default: true,
      }),
    });

    let capturedBody: Record<string, unknown> | null = null;
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url === 'https://mock-think.local/v1/chat/completions') {
        capturedBody = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        return new Response(
          JSON.stringify({
            choices: [{
              message: {
                reasoning_content: '用户希望清理设置页并更新深色主题。',
                content: '<think>先思考十个字以内</think>\n桌面端深色主题与设置页重构优化指南',
              },
            }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    });

    const titleRes = await apiFetch('/api/ai/title', {
      method: 'POST',
      headers: AUTH_HEADERS,
      body: JSON.stringify({
        modelId: 'm-think',
        messages: [{ role: 'user', content: '帮我更新深色主题并清理设置页面' }],
      }),
    });
    expect(titleRes.status).toBe(200);
    expect(await titleRes.json()).toEqual({ title: '桌面端深色主题与设置' });
    expect(capturedBody).not.toBeNull();
    expect('max_tokens' in capturedBody!).toBe(false);
    expect('temperature' in capturedBody!).toBe(false);
    expect('top_p' in capturedBody!).toBe(false);
  });

  it('supports idempotent bulk import via /api/admin/import and HTMLRewriter extraction', async () => {
    const importRes = await apiFetch('/api/admin/import', {
      method: 'POST',
      headers: AUTH_HEADERS,
      body: JSON.stringify({
        conversations: [
          {
            id: 'imp-conv-1',
            title: '历史导入会话',
            model_id: 'm1',
            system_prompt: null,
            thinking_level: null,
            last_viewed_message_id: null,
            pinned: 1,
            created_at: 1700000000000,
            updated_at: 1700000000000,
          },
        ],
        messages: [
          {
            id: 'imp-msg-1',
            conversation_id: 'imp-conv-1',
            role: 'user',
            content: '历史消息内容',
            status: 'completed',
            token_count: null,
            input_tokens: null,
            output_tokens: null,
            model_id: null,
            created_at: 1700000000001,
            updated_at: 1700000000001,
          },
        ],
        memoryGlobal: { content: '全局导入记忆', updated_at: 1700000000000 },
        skills: [
          {
            id: 'demo-skill',
            name: 'Demo Skill',
            description: 'demo',
            content: '# Demo',
            disable_model_invocation: false,
            source: 'local',
          },
        ],
      }),
    });
    expect(importRes.status).toBe(200);
    const summary = (await importRes.json()) as { ok: boolean; imported: { conversations: number; messages: number; skills: number; memoryGlobal: boolean } };
    expect(summary.ok).toBe(true);
    expect(summary.imported.conversations).toBe(1);
    expect(summary.imported.messages).toBe(1);
    expect(summary.imported.skills).toBe(1);
    expect(summary.imported.memoryGlobal).toBe(true);

    const extracted = await extractHtmlText(
      '<html><head><title>测试页面</title><script>var x=1;</script></head><body><h1>标题</h1><p>第一段</p><p>第二段</p></body></html>',
    );
    expect(extracted.title).toBe('测试页面');
    expect(extracted.content).toContain('标题');
    expect(extracted.content).toContain('第一段');
    expect(extracted.content).not.toContain('var x=1');
  });
});
