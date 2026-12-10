// =============================================================================
// Quick-Chat Worker — Cloudflare Workers 统一后端入口（Hono + D1 + R2 + Cron）
// =============================================================================
// 为桌面端（Electron）与未来的独立移动端 UI 提供统一的云端数据存储、长期记忆、
// R2 附件托管、AI 流式对话编排与 Cron 定时维护能力。
// =============================================================================

import { Hono } from 'hono';
import { cors } from 'hono/cors';
import {
  completeMemoryPrompt,
  describeImage,
  fetchModelThinkingEfforts,
  generateConversationTitle,
  generateThinkingSummary,
  type AiModelConfig,
  type ChatMessage,
} from './ai.js';
import {
  buildSignedAttachmentPath,
  verifyAttachmentSignature,
  verifyBearerRequest,
} from './auth.js';
import {
  hydrateContentForClient,
  hydrateMessagesForClient,
  normalizeSignedUrlsToAttachmentRefs,
  offloadInlineAttachmentsToR2,
  resolveImageUrlForLlm,
  storeAttachmentBytes,
} from './attachments.js';
import { runChatLoop, runServerManagedTurn, type ChatLoopEnv } from './chat.js';
import {
  createConversation,
  deleteAttachmentRecord,
  deleteConversation,
  deleteMemoryTopicDb,
  deleteMessage,
  deleteModelConfig,
  deleteSkillDb,
  deleteSystemPrompt,
  getAppSettingPublic,
  getAppSettingRaw,
  getAttachmentRecord,
  getConversation,
  getConversations,
  getMessages,
  getModelConfigRawById,
  getModelConfigsMasked,
  getSystemPrompts,
  getThinkingEffortsCache,
  linkAttachmentsToMessage,
  listSkillsDb,
  readMemoryTopicDb,
  readSkillDb,
  saveMessage,
  saveModelConfig,
  saveSkillDb,
  saveSystemPrompt,
  saveThinkingEffortsCache,
  searchConversations,
  searchMessages,
  setAppSetting,
  setConversationLoadedMemoryTopics,
  setConversationMemoryExtractedAt,
  updateConversation,
  updateMessage,
  updateModelConfig,
  upsertMemoryTopicDb,
} from './db.js';
import {
  createChatMemoryContext,
  deleteShortTermItem,
  getMemoryOverview,
  getMemorySettings,
  notifyConversationMessageStarted,
  notifyConversationTurnCompleted,
  promoteShortTermItem,
  resolveMemoryModel,
  runMemoryMaintenanceTask,
  saveGlobalMemory,
  saveMemoryTopic,
  setMemoryEnabled,
  setMemoryModelId,
} from './memory.js';
import { fetchUrl, searchWeb } from './tools.js';
import {
  bumpSyncRevisionSafe,
  getSyncState,
  isReservedSyncSettingKey,
  recordMessageTombstones,
  resolveMutationSyncScopes,
} from './sync.js';
import type {
  Conversation,
  MemoryTopic,
  Message,
  ModelConfig,
  SystemPrompt,
  ThinkingEfforts,
} from './types.js';

const APP_VERSION = '0.1.0';
const sseEncoder = new TextEncoder();

function formatSseEvent(event: string, data: unknown): Uint8Array {
  return sseEncoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

function getRequestOrigin(request: Request): string {
  const url = new URL(request.url);
  return url.origin;
}

function createLoopEnv(env: Env): ChatLoopEnv {
  return {
    db: env.DB,
    bucket: env.ATTACHMENTS,
    encryptionKey: env.ENCRYPTION_KEY,
    tavilyApiKeyFallback: env.TAVILY_API_KEY,
  };
}

function slugifySkillId(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 64);
  if (cleaned) return cleaned;
  return `skill-${crypto.randomUUID().slice(0, 8)}`;
}

async function resolveModelForAiCall(
  env: Env,
  body: { modelId?: string; model?: Partial<ModelConfig> },
): Promise<AiModelConfig> {
  const lookupId = body.modelId?.trim() || body.model?.id?.trim();
  if (lookupId) {
    const stored = await getModelConfigRawById(env.DB, lookupId, env.ENCRYPTION_KEY);
    if (stored) {
      return {
        ...stored,
        // 允许单次请求覆盖采样参数，但 API Key 始终取服务端 D1 解密后的权威值
        ...(body.model?.temperature !== undefined ? { temperature: body.model.temperature } : {}),
        ...(body.model?.max_tokens !== undefined ? { max_tokens: body.model.max_tokens } : {}),
        ...(body.model?.top_p !== undefined ? { top_p: body.model.top_p } : {}),
      };
    }
  }

  if (body.model?.model_id && body.model.api_key && body.model.api_endpoint) {
    return {
      id: body.model.id,
      provider: body.model.provider ?? 'openai_compatible',
      model_id: body.model.model_id,
      api_key: body.model.api_key,
      api_endpoint: body.model.api_endpoint,
      temperature: body.model.temperature ?? 0.6,
      max_tokens: body.model.max_tokens ?? null,
      top_p: body.model.top_p ?? 1.0,
      supports_vision: body.model.supports_vision,
    };
  }

  throw new Error('未找到指定的模型配置或缺少有效 API Key');
}

function decodeBase64Payload(data: string): { bytes: Uint8Array; mimeFromDataUrl: string | null } {
  let mimeFromDataUrl: string | null = null;
  let pure = data;
  const dataUrlMatch = data.match(/^data:([^;]+);base64,([\s\S]+)$/);
  if (dataUrlMatch) {
    mimeFromDataUrl = dataUrlMatch[1];
    pure = dataUrlMatch[2];
  }
  const binary = atob(pure.replace(/\s+/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return { bytes, mimeFromDataUrl };
}

const app = new Hono<{ Bindings: Env }>();

// ---------------------------------------------------------------------------
// 全局中间件：CORS + 结构化日志 + 统一异常处理
// ---------------------------------------------------------------------------

app.use('/api/*', async (c, next) => {
  const configured = c.env.CORS_ORIGIN?.trim() || '*';
  const corsMiddleware = cors({
    origin: (origin) => {
      if (configured === '*') return origin || '*';
      const allowed = configured
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
      return allowed.includes(origin) ? origin : allowed[0] ?? '*';
    },
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowHeaders: ['Authorization', 'Content-Type'],
    exposeHeaders: ['Content-Type', 'Content-Disposition', 'ETag'],
    maxAge: 86400,
  });
  return corsMiddleware(c, next);
});

app.use('/api/*', async (c, next) => {
  const start = Date.now();
  await next();
  console.log(
    JSON.stringify({
      message: 'http request',
      method: c.req.method,
      path: new URL(c.req.url).pathname,
      status: c.res.status,
      durationMs: Date.now() - start,
    }),
  );
});

app.onError((err, c) => {
  const message = err instanceof Error ? err.message : String(err);
  console.error(
    JSON.stringify({
      message: 'unhandled route error',
      method: c.req.method,
      path: new URL(c.req.url).pathname,
      error: message,
    }),
  );
  return c.json({ error: message || 'Internal Server Error' }, 500);
});

// ---------------------------------------------------------------------------
// 公开健康检查（免鉴权，不暴露任何业务数据）
// ---------------------------------------------------------------------------

app.get('/api/health', async (c) => {
  let d1Ok = false;
  try {
    const row = await c.env.DB.prepare('SELECT 1 AS ok').first<{ ok: number }>();
    d1Ok = row?.ok === 1;
  } catch (e) {
    console.error(
      JSON.stringify({ message: 'health d1 check failed', error: e instanceof Error ? e.message : String(e) }),
    );
  }
  return c.json({
    ok: d1Ok,
    service: 'quick-chat-api',
    version: APP_VERSION,
    d1: d1Ok,
    r2: Boolean(c.env.ATTACHMENTS),
    authConfigured: Boolean(c.env.AUTH_TOKEN?.trim()),
    timestamp: Date.now(),
  });
});

// ---------------------------------------------------------------------------
// R2 附件流式读取（支持 HMAC 签名 URL 或 Bearer Token，直接流式透传零缓冲）
// ---------------------------------------------------------------------------

app.get('/api/attachments/:id', async (c) => {
  const id = c.req.param('id');
  const exp = c.req.query('exp');
  const sig = c.req.query('sig');

  const authorized =
    (await verifyAttachmentSignature(id, exp, sig, c.env.AUTH_TOKEN)) ||
    (await verifyBearerRequest(c.req.raw, c.env.AUTH_TOKEN));

  if (!authorized) {
    return c.json({ error: 'Unauthorized' }, 401);
  }

  const record = await getAttachmentRecord(c.env.DB, id);
  if (!record) {
    return c.json({ error: 'Attachment not found' }, 404);
  }

  const object = await c.env.ATTACHMENTS.get(record.r2_key);
  if (!object) {
    return c.json({ error: 'Attachment object missing in R2' }, 404);
  }

  const headers = new Headers();
  object.writeHttpMetadata(headers);
  if (!headers.has('Content-Type')) {
    headers.set('Content-Type', record.mime_type || 'application/octet-stream');
  }
  headers.set('ETag', object.httpEtag);
  headers.set('Cache-Control', 'private, max-age=3600');
  const encodedFilename = encodeURIComponent(record.name);
  const disposition = record.mime_type.startsWith('image/') ? 'inline' : 'attachment';
  headers.set('Content-Disposition', `${disposition}; filename*=UTF-8''${encodedFilename}`);

  return new Response(object.body, { status: 200, headers });
});

// ---------------------------------------------------------------------------
// 其余所有 /api/* 路由强制 Bearer Token 鉴权
// ---------------------------------------------------------------------------

app.use('/api/*', async (c, next) => {
  const pathname = new URL(c.req.url).pathname;
  if (pathname === '/api/health' || (c.req.method === 'GET' && pathname.startsWith('/api/attachments/'))) {
    return next();
  }
  if (c.req.method === 'OPTIONS') {
    return next();
  }

  const expected = c.env.AUTH_TOKEN?.trim();
  if (!expected) {
    return c.json(
      { error: 'Worker 未配置 AUTH_TOKEN Secret，请先执行 wrangler secret put AUTH_TOKEN' },
      503,
    );
  }

  const ok = await verifyBearerRequest(c.req.raw, expected);
  if (!ok) {
    return c.json({ error: 'Unauthorized' }, 401);
  }
  return next();
});

// 成功的写请求递增对应的多端同步版本号（供其他端轻量轮询感知变化）
app.use('/api/*', async (c, next) => {
  await next();
  if (c.res.status >= 400) return;
  const scopes = resolveMutationSyncScopes(c.req.method, new URL(c.req.url).pathname);
  if (scopes.length > 0) {
    await bumpSyncRevisionSafe(c.env.DB, scopes);
  }
});

app.get('/api/auth/verify', (c) => c.json({ ok: true, timestamp: Date.now() }));

// ---------------------------------------------------------------------------
// 多端同步：轻量版本号（客户端轮询，变化时再按需拉取数据）
// ---------------------------------------------------------------------------

app.get('/api/sync/state', async (c) => c.json(await getSyncState(c.env.DB)));

// ---------------------------------------------------------------------------
// 会话 (Conversations)
// ---------------------------------------------------------------------------

app.get('/api/conversations', async (c) => {
  const limit = Math.min(Math.max(Number(c.req.query('limit') ?? 100) || 100, 1), 200);
  const offset = Math.max(Number(c.req.query('offset') ?? 0) || 0, 0);
  const list = await getConversations(c.env.DB, limit, offset);
  return c.json(list);
});

app.get('/api/conversations/search', async (c) => {
  const q = c.req.query('q') ?? '';
  const limit = Math.min(Math.max(Number(c.req.query('limit') ?? 100) || 100, 1), 200);
  const offset = Math.max(Number(c.req.query('offset') ?? 0) || 0, 0);
  const list = await searchConversations(c.env.DB, q, limit, offset);
  return c.json(list);
});

app.post('/api/conversations', async (c) => {
  const body = (await c.req.json()) as Partial<Conversation>;
  const now = Date.now();
  const conv: Conversation = {
    id: body.id?.trim() || crypto.randomUUID(),
    title: body.title ?? 'New Chat',
    model_id: body.model_id ?? '',
    system_prompt: body.system_prompt ?? null,
    thinking_level: body.thinking_level ?? null,
    last_viewed_message_id: body.last_viewed_message_id ?? null,
    pinned: body.pinned ?? 0,
    created_at: body.created_at ?? now,
    updated_at: body.updated_at ?? now,
  };
  await createConversation(c.env.DB, conv);
  return c.json(conv, 201);
});

app.get('/api/conversations/:id', async (c) => {
  const conv = await getConversation(c.env.DB, c.req.param('id'));
  if (!conv) return c.json(null, 404);
  return c.json(conv);
});

app.patch('/api/conversations/:id', async (c) => {
  const id = c.req.param('id');
  const updates = (await c.req.json()) as Partial<Conversation>;
  await updateConversation(c.env.DB, id, updates);
  const updated = await getConversation(c.env.DB, id);
  return c.json(updated ?? { ok: true });
});

app.delete('/api/conversations/:id', async (c) => {
  const r2Keys = await deleteConversation(c.env.DB, c.req.param('id'));
  if (r2Keys.length > 0) {
    c.executionCtx.waitUntil(
      Promise.allSettled(r2Keys.map((key) => c.env.ATTACHMENTS.delete(key))).then(() => undefined),
    );
  }
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// 消息 (Messages)
// ---------------------------------------------------------------------------

app.get('/api/conversations/:id/messages', async (c) => {
  const id = c.req.param('id');
  const limit = Math.min(Math.max(Number(c.req.query('limit') ?? 200) || 200, 1), 500);
  const beforeRaw = c.req.query('before');
  const before = beforeRaw ? Number(beforeRaw) : null;
  const rows = await getMessages(c.env.DB, id, limit, Number.isFinite(before) ? before : null);
  const hydrated = await hydrateMessagesForClient(rows, getRequestOrigin(c.req.raw), c.env.AUTH_TOKEN!);
  return c.json(hydrated);
});

app.post('/api/conversations/:id/messages', async (c) => {
  const conversationId = c.req.param('id');
  const body = (await c.req.json()) as Message;
  const now = Date.now();
  const msgId = body.id?.trim() || crypto.randomUUID();
  const origin = getRequestOrigin(c.req.raw);

  const normalized = normalizeSignedUrlsToAttachmentRefs(body.content ?? '');
  const offloaded = await offloadInlineAttachmentsToR2({
    db: c.env.DB,
    bucket: c.env.ATTACHMENTS,
    origin,
    authSecret: c.env.AUTH_TOKEN!,
    content: normalized,
    conversationId,
    messageId: null,
  });

  const msg: Message = {
    id: msgId,
    conversation_id: conversationId,
    role: body.role,
    content: offloaded.content,
    reasoning_content: body.reasoning_content ?? null,
    thinking_ms: body.thinking_ms ?? null,
    thinking_summary: body.thinking_summary ?? null,
    status: body.status ?? 'completed',
    token_count: body.token_count ?? null,
    input_tokens: body.input_tokens ?? null,
    output_tokens: body.output_tokens ?? null,
    model_id: body.model_id ?? null,
    created_at: body.created_at ?? now,
    updated_at: body.updated_at ?? now,
  };
  await saveMessage(c.env.DB, msg);
  await linkAttachmentsToMessage(c.env.DB, offloaded.createdIds, conversationId, msgId);

  const hydratedContent = await hydrateContentForClient(msg.content, origin, c.env.AUTH_TOKEN!);
  return c.json({ ...msg, content: hydratedContent }, 201);
});

app.patch('/api/messages/:id', async (c) => {
  const id = c.req.param('id');
  const body = (await c.req.json()) as Partial<Message>;
  const updates: Partial<Message> = { ...body };

  if (typeof updates.content === 'string') {
    const normalized = normalizeSignedUrlsToAttachmentRefs(updates.content);
    const offloaded = await offloadInlineAttachmentsToR2({
      db: c.env.DB,
      bucket: c.env.ATTACHMENTS,
      origin: getRequestOrigin(c.req.raw),
      authSecret: c.env.AUTH_TOKEN!,
      content: normalized,
      messageId: id,
    });
    updates.content = offloaded.content;
  }

  await updateMessage(c.env.DB, id, updates);
  return c.json({ ok: true });
});

app.delete('/api/messages/:id', async (c) => {
  const messageId = c.req.param('id');
  // 先写墓碑再删除：仍在后台运行的服务端回合据此不再写回已撤回的消息
  await recordMessageTombstones(c.env.DB, [messageId]);
  const r2Keys = await deleteMessage(c.env.DB, messageId);
  if (r2Keys.length > 0) {
    c.executionCtx.waitUntil(
      Promise.allSettled(r2Keys.map((key) => c.env.ATTACHMENTS.delete(key))).then(() => undefined),
    );
  }
  return c.json({ ok: true });
});

app.get('/api/messages/search', async (c) => {
  const q = c.req.query('q') ?? '';
  const conversationId = c.req.query('conversationId') || null;
  const limit = Math.min(Math.max(Number(c.req.query('limit') ?? 50) || 50, 1), 100);
  const offset = Math.max(Number(c.req.query('offset') ?? 0) || 0, 0);
  const results = await searchMessages(c.env.DB, q, conversationId, limit, offset);
  const origin = getRequestOrigin(c.req.raw);
  const hydrated = await Promise.all(
    results.map(async (item) => ({
      ...item,
      message: {
        ...item.message,
        content: await hydrateContentForClient(item.message.content, origin, c.env.AUTH_TOKEN!),
      },
    })),
  );
  return c.json(hydrated);
});

// ---------------------------------------------------------------------------
// 附件上传与签发（R2）
// ---------------------------------------------------------------------------

app.post('/api/attachments', async (c) => {
  const origin = getRequestOrigin(c.req.raw);
  const contentType = c.req.header('Content-Type') ?? '';

  if (contentType.includes('multipart/form-data')) {
    const form = await c.req.formData();
    const file = form.get('file');
    if (!(file instanceof File)) {
      return c.json({ error: '缺少 file 表单字段' }, 400);
    }
    const bytes = new Uint8Array(await file.arrayBuffer());
    const uploaded = await storeAttachmentBytes({
      db: c.env.DB,
      bucket: c.env.ATTACHMENTS,
      origin,
      authSecret: c.env.AUTH_TOKEN!,
      id: typeof form.get('id') === 'string' ? String(form.get('id')) : undefined,
      name: file.name || 'attachment',
      mimeType: file.type || 'application/octet-stream',
      bytes,
      conversationId:
        typeof form.get('conversationId') === 'string' ? String(form.get('conversationId')) : null,
      messageId: typeof form.get('messageId') === 'string' ? String(form.get('messageId')) : null,
      textContent:
        typeof form.get('textContent') === 'string' ? String(form.get('textContent')) : null,
    });
    return c.json(uploaded, 201);
  }

  const body = (await c.req.json()) as {
    id?: string;
    name?: string;
    type?: string;
    data?: string;
    conversationId?: string | null;
    messageId?: string | null;
    textContent?: string | null;
  };
  if (!body.data) {
    return c.json({ error: '缺少附件内容 data (base64)' }, 400);
  }
  const { bytes, mimeFromDataUrl } = decodeBase64Payload(body.data);
  const uploaded = await storeAttachmentBytes({
    db: c.env.DB,
    bucket: c.env.ATTACHMENTS,
    origin,
    authSecret: c.env.AUTH_TOKEN!,
    id: body.id,
    name: body.name || 'attachment',
    mimeType: body.type || mimeFromDataUrl || 'application/octet-stream',
    bytes,
    conversationId: body.conversationId ?? null,
    messageId: body.messageId ?? null,
    textContent: body.textContent ?? null,
  });
  return c.json(uploaded, 201);
});

app.post('/api/attachments/:id/sign', async (c) => {
  const id = c.req.param('id');
  const record = await getAttachmentRecord(c.env.DB, id);
  if (!record) return c.json({ error: 'Attachment not found' }, 404);
  const signedPath = await buildSignedAttachmentPath(id, c.env.AUTH_TOKEN!);
  return c.json({
    id,
    url: `${getRequestOrigin(c.req.raw)}${signedPath}`,
    ref: `qc-attachment://${id}`,
  });
});

app.delete('/api/attachments/:id', async (c) => {
  const deleted = await deleteAttachmentRecord(c.env.DB, c.req.param('id'));
  if (deleted) {
    await c.env.ATTACHMENTS.delete(deleted.r2_key);
  }
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// ChatGPT 风格一站式服务端回合（未来移动端 UI 与薄客户端直接调用）
// ---------------------------------------------------------------------------

app.post('/api/conversations/:id/runs', async (c) => {
  const conversationId = c.req.param('id');
  const body = (await c.req.json()) as {
    content?: string;
    modelId?: string;
    thinkingLevel?: string | null;
    systemPrompt?: string | null;
    userMessageId?: string;
    assistantMessageId?: string;
    visionModelId?: string | null;
    extraSystemPrompt?: string | null;
  };

  if (!body.content || !body.content.trim()) {
    return c.json({ error: '消息内容不能为空' }, 400);
  }

  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();
  const origin = getRequestOrigin(c.req.raw);
  const ctx = c.executionCtx;

  let clientDisconnected = false;
  const safeEmit = (eventName: string, payload: unknown) => {
    if (clientDisconnected) return;
    writer.write(formatSseEvent(eventName, payload)).catch(() => {
      clientDisconnected = true;
    });
  };

  // 通过 ctx.waitUntil 绑定到 Worker 生命周期：即便移动端锁屏/断网，服务端依然完成落库与记忆提取
  ctx.waitUntil(
    (async () => {
      try {
        await runServerManagedTurn({
          input: {
            conversationId,
            content: body.content!,
            modelId: body.modelId,
            thinkingLevel: body.thinkingLevel,
            systemPrompt: body.systemPrompt,
            userMessageId: body.userMessageId,
            assistantMessageId: body.assistantMessageId,
            visionModelId: body.visionModelId,
            extraSystemPrompt: body.extraSystemPrompt,
          },
          loopEnv: createLoopEnv(c.env),
          origin,
          authSecret: c.env.AUTH_TOKEN!,
          ctx,
          emit: (event) => safeEmit(event.type, event),
        });
      } catch (err) {
        safeEmit('error', {
          type: 'error',
          errorMessage: err instanceof Error ? err.message : String(err),
        });
      } finally {
        await writer.close().catch(() => {});
      }
    })(),
  );

  return new Response(readable, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
});

// ---------------------------------------------------------------------------
// 桌面端兼容 AI 流式接口（/api/ai/*）
// ---------------------------------------------------------------------------

app.post('/api/ai/chat', async (c) => {
  const body = (await c.req.json()) as {
    modelId?: string;
    model?: Partial<ModelConfig>;
    messages?: ChatMessage[];
    thinkingLevel?: string | null;
    conversationId?: string | null;
  };

  const model = await resolveModelForAiCall(c.env, body);
  const conversationId =
    typeof body.conversationId === 'string' && body.conversationId.trim()
      ? body.conversationId.trim()
      : null;

  const ctx = c.executionCtx;
  if (conversationId) {
    await notifyConversationMessageStarted(c.env.DB, c.env.ENCRYPTION_KEY, conversationId, ctx);
  }
  const memoryContext = await createChatMemoryContext(c.env.DB, conversationId, ctx);

  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>();
  const writer = writable.getWriter();

  const abortController = new AbortController();
  const requestSignal = c.req.raw.signal;
  if (requestSignal) {
    if (requestSignal.aborted) {
      abortController.abort();
    } else {
      requestSignal.addEventListener('abort', () => abortController.abort(), { once: true });
    }
  }

  let writerClosed = false;
  const writeSse = (event: string, data: unknown) => {
    if (writerClosed) return;
    writer.write(formatSseEvent(event, data)).catch(() => {
      writerClosed = true;
      abortController.abort();
    });
  };

  ctx.waitUntil(
    (async () => {
      try {
        const outcome = await runChatLoop(
          {
            model,
            messages: Array.isArray(body.messages) ? body.messages : [],
            thinkingLevel: body.thinkingLevel ?? null,
            signal: abortController.signal,
            memoryContext,
            loopEnv: createLoopEnv(c.env),
          },
          (streamEvent) => {
            writeSse(streamEvent.type, streamEvent);
          },
        );
        writeSse('done', outcome);
      } catch (err) {
        writeSse('done', {
          ok: false,
          content: '',
          reasoningContent: '',
          usage: null,
          citations: [],
          finishReason: null,
          errorCode: 'error',
          errorMessage: err instanceof Error ? err.message : String(err),
        });
      } finally {
        writerClosed = true;
        await writer.close().catch(() => {});
      }
    })(),
  );

  return new Response(readable, {
    status: 200,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
});

app.post('/api/ai/title', async (c) => {
  const body = (await c.req.json()) as {
    messages: Array<{ role: string; content: string }>;
    modelId?: string;
    model?: Partial<ModelConfig>;
  };
  const model = await resolveModelForAiCall(c.env, body);
  const title = await generateConversationTitle(body.messages ?? [], model);
  return c.json({ title });
});

app.post('/api/ai/thinking-summary', async (c) => {
  const body = (await c.req.json()) as {
    reasoning?: string;
    modelId?: string;
    model?: Partial<ModelConfig>;
  };
  const model = await resolveModelForAiCall(c.env, body);
  const summary = await generateThinkingSummary(body.reasoning ?? '', model);
  return c.json({ summary });
});

app.post('/api/ai/describe-image', async (c) => {
  const body = (await c.req.json()) as {
    imageDataUrl: string;
    modelId?: string;
    model?: Partial<ModelConfig>;
  };
  const model = await resolveModelForAiCall(c.env, body);
  const resolved = await resolveImageUrlForLlm(c.env.DB, c.env.ATTACHMENTS, body.imageDataUrl);
  const description = await describeImage(resolved, model);
  return c.json({ description });
});

app.post('/api/ai/thinking-efforts', async (c) => {
  const body = (await c.req.json()) as {
    modelId?: string;
    model?: Partial<ModelConfig>;
  };
  const model = await resolveModelForAiCall(c.env, body);
  const efforts = await fetchModelThinkingEfforts(model);
  return c.json({ efforts });
});

// ---------------------------------------------------------------------------
// 模型配置 (Models)
// ---------------------------------------------------------------------------

app.get('/api/models', async (c) => {
  const models = await getModelConfigsMasked(c.env.DB, c.env.ENCRYPTION_KEY);
  return c.json(models);
});

app.post('/api/models', async (c) => {
  const body = (await c.req.json()) as ModelConfig;
  const now = Date.now();
  const saved = await saveModelConfig(
    c.env.DB,
    {
      ...body,
      id: body.id?.trim() || crypto.randomUUID(),
      provider: body.provider || 'openai_compatible',
      created_at: body.created_at ?? now,
      updated_at: body.updated_at ?? now,
    },
    c.env.ENCRYPTION_KEY,
  );
  return c.json(saved, 201);
});

app.patch('/api/models/:id', async (c) => {
  const updates = (await c.req.json()) as Partial<Omit<ModelConfig, 'id' | 'created_at'>>;
  await updateModelConfig(c.env.DB, c.req.param('id'), updates, c.env.ENCRYPTION_KEY);
  return c.json({ ok: true });
});

app.delete('/api/models/:id', async (c) => {
  await deleteModelConfig(c.env.DB, c.req.param('id'));
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// 系统提示词预设 (System Prompts)
// ---------------------------------------------------------------------------

app.get('/api/system-prompts', async (c) => c.json(await getSystemPrompts(c.env.DB)));

app.post('/api/system-prompts', async (c) => {
  const body = (await c.req.json()) as SystemPrompt;
  const now = Date.now();
  const prompt: SystemPrompt = {
    id: body.id?.trim() || crypto.randomUUID(),
    title: body.title,
    content: body.content,
    created_at: body.created_at ?? now,
    updated_at: body.updated_at ?? now,
  };
  await saveSystemPrompt(c.env.DB, prompt);
  return c.json(prompt, 201);
});

app.delete('/api/system-prompts/:id', async (c) => {
  await deleteSystemPrompt(c.env.DB, c.req.param('id'));
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// 应用设置 & 思考强度缓存
// ---------------------------------------------------------------------------

app.get('/api/settings/:key', async (c) => {
  const key = c.req.param('key');
  const value = await getAppSettingPublic(c.env.DB, key, c.env.ENCRYPTION_KEY);
  return c.json({ key, value });
});

app.put('/api/settings/:key', async (c) => {
  const key = c.req.param('key');
  if (isReservedSyncSettingKey(key)) {
    return c.json({ error: '该设置键为系统保留键' }, 400);
  }
  const body = (await c.req.json()) as { value?: string };
  await setAppSetting(c.env.DB, key, body.value ?? '', c.env.ENCRYPTION_KEY);
  return c.json({ ok: true });
});

app.get('/api/thinking-efforts', async (c) => c.json(await getThinkingEffortsCache(c.env.DB)));

app.put('/api/thinking-efforts', async (c) => {
  const body = (await c.req.json()) as { modelKey: string; efforts: ThinkingEfforts };
  if (!body.modelKey || !body.efforts) {
    return c.json({ error: '缺少 modelKey 或 efforts' }, 400);
  }
  await saveThinkingEffortsCache(c.env.DB, body.modelKey, body.efforts);
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// 长期记忆 (Memory)
// ---------------------------------------------------------------------------

app.get('/api/memory/overview', async (c) => c.json(await getMemoryOverview(c.env.DB)));

app.get('/api/memory/topics/:id', async (c) => {
  const topic = await readMemoryTopicDb(c.env.DB, c.req.param('id'));
  if (!topic) return c.json(null, 404);
  return c.json(topic);
});

app.put('/api/memory/global', async (c) => {
  const body = (await c.req.json()) as { content?: string };
  const saved = await saveGlobalMemory(c.env.DB, body.content ?? '');
  return c.json(saved);
});

app.put('/api/memory/topics', async (c) => {
  const body = (await c.req.json()) as {
    id?: string;
    name?: string;
    description?: string;
    content?: string;
  };
  const saved = await saveMemoryTopic(c.env.DB, {
    id: body.id?.trim() || undefined,
    name: body.name ?? '',
    description: body.description ?? '',
    content: body.content ?? '',
  });
  return c.json(saved);
});

app.delete('/api/memory/topics/:id', async (c) => {
  const deleted = await deleteMemoryTopicDb(c.env.DB, c.req.param('id'));
  return c.json({ deleted });
});

app.post('/api/memory/topics/:id/short-term/:itemId/promote', async (c) => {
  const topicId = c.req.param('id');
  const itemId = c.req.param('itemId');
  const model = await resolveMemoryModel(c.env.DB, c.env.ENCRYPTION_KEY);
  const caller = model ? (msgs: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>) => completeMemoryPrompt(msgs, model) : null;
  const updated = await promoteShortTermItem(c.env.DB, topicId, itemId, caller);
  if (!updated) return c.json(null, 404);
  return c.json(updated);
});

app.delete('/api/memory/topics/:id/short-term/:itemId', async (c) => {
  const topicId = c.req.param('id');
  const itemId = c.req.param('itemId');
  const updated = await deleteShortTermItem(c.env.DB, topicId, itemId);
  return c.json({ topic: updated, deleted: updated === null });
});

app.get('/api/memory/settings', async (c) => c.json(await getMemorySettings(c.env.DB)));

app.patch('/api/memory/settings', async (c) => {
  const body = (await c.req.json()) as { enabled?: boolean; modelId?: string | null };
  if (body.enabled !== undefined) {
    await setMemoryEnabled(c.env.DB, Boolean(body.enabled));
  }
  if (body.modelId !== undefined) {
    await setMemoryModelId(c.env.DB, body.modelId);
  }
  return c.json(await getMemorySettings(c.env.DB));
});

app.post('/api/memory/maintenance', async (c) => {
  const report = await runMemoryMaintenanceTask(c.env.DB, c.env.ENCRYPTION_KEY, { force: true });
  return c.json(report);
});

app.post('/api/memory/notify-turn-completed', async (c) => {
  const body = (await c.req.json()) as { conversationId?: string };
  const conversationId = body.conversationId?.trim() ?? '';
  if (conversationId) {
    await notifyConversationTurnCompleted(
      c.env.DB,
      c.env.ENCRYPTION_KEY,
      conversationId,
      c.executionCtx,
    );
  }
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// Skills 云端管理
// ---------------------------------------------------------------------------

app.get('/api/skills', async (c) => c.json(await listSkillsDb(c.env.DB)));

app.get('/api/skills/:id', async (c) => {
  const id = c.req.param('id');
  const content = await readSkillDb(c.env.DB, id);
  if (content === null) return c.json({ error: 'Skill not found' }, 404);
  return c.json({ id, content });
});

app.post('/api/skills', async (c) => {
  const body = (await c.req.json()) as {
    id?: string;
    name?: string;
    description?: string;
    content?: string;
    disableModelInvocation?: boolean;
    source?: string;
    hasAssets?: boolean;
  };
  const name = (body.name ?? '').trim();
  if (!name) return c.json({ error: 'Skill 名称不能为空' }, 400);
  const id = body.id?.trim() || slugifySkillId(name);
  const saved = await saveSkillDb(c.env.DB, {
    id,
    name,
    description: body.description ?? '',
    content: body.content ?? '',
    disable_model_invocation: Boolean(body.disableModelInvocation),
    source: body.source ?? 'cloud',
    has_assets: Boolean(body.hasAssets),
  });
  return c.json(saved, 201);
});

app.delete('/api/skills/:id', async (c) => {
  await deleteSkillDb(c.env.DB, c.req.param('id'));
  return c.json({ ok: true });
});

// ---------------------------------------------------------------------------
// 辅助工具接口（fetch_url / search_web）
// ---------------------------------------------------------------------------

app.post('/api/tools/fetch-url', async (c) => {
  const body = (await c.req.json()) as { url?: string };
  const result = await fetchUrl(body.url ?? '');
  return c.json(result);
});

app.post('/api/tools/search-web', async (c) => {
  const body = (await c.req.json()) as { query?: string };
  const keyFromDb = await getAppSettingRaw(c.env.DB, 'tavily_api_key', c.env.ENCRYPTION_KEY);
  const apiKey = keyFromDb?.trim() || c.env.TAVILY_API_KEY?.trim() || '';
  const result = await searchWeb(body.query ?? '', apiKey);
  return c.json(result);
});

// ---------------------------------------------------------------------------
// 幂等批量导入（用于将现有本地 SQLite + ~/.chat/memory + ~/.chat/skills 迁上云端）
// ---------------------------------------------------------------------------

app.post('/api/admin/import', async (c) => {
  const body = (await c.req.json()) as {
    models?: ModelConfig[];
    systemPrompts?: SystemPrompt[];
    appSettings?: Array<{ key: string; value: string }>;
    thinkingEffortsCache?: Record<string, ThinkingEfforts>;
    conversations?: Array<
      Conversation & {
        loaded_memory_topics?: string[] | null;
        memory_extracted_at?: number | null;
      }
    >;
    messages?: Message[];
    memoryGlobal?: { content: string; updated_at?: number | null } | null;
    memoryTopics?: MemoryTopic[];
    skills?: Array<{
      id: string;
      name: string;
      description: string;
      content: string;
      disable_model_invocation?: boolean;
      source?: string;
    }>;
  };

  const origin = getRequestOrigin(c.req.raw);
  const counts = {
    models: 0,
    systemPrompts: 0,
    appSettings: 0,
    thinkingEfforts: 0,
    conversations: 0,
    messages: 0,
    memoryGlobal: false,
    memoryTopics: 0,
    skills: 0,
  };

  for (const m of body.models ?? []) {
    await saveModelConfig(c.env.DB, m, c.env.ENCRYPTION_KEY);
    counts.models++;
  }

  for (const p of body.systemPrompts ?? []) {
    await saveSystemPrompt(c.env.DB, p);
    counts.systemPrompts++;
  }

  for (const s of body.appSettings ?? []) {
    await setAppSetting(c.env.DB, s.key, s.value, c.env.ENCRYPTION_KEY);
    counts.appSettings++;
  }

  if (body.thinkingEffortsCache) {
    for (const [modelKey, efforts] of Object.entries(body.thinkingEffortsCache)) {
      await saveThinkingEffortsCache(c.env.DB, modelKey, efforts);
      counts.thinkingEfforts++;
    }
  }

  for (const conv of body.conversations ?? []) {
    await createConversation(c.env.DB, conv);
    if (Array.isArray(conv.loaded_memory_topics) && conv.loaded_memory_topics.length > 0) {
      await setConversationLoadedMemoryTopics(c.env.DB, conv.id, conv.loaded_memory_topics);
    }
    if (typeof conv.memory_extracted_at === 'number') {
      await setConversationMemoryExtractedAt(c.env.DB, conv.id, conv.memory_extracted_at);
    }
    counts.conversations++;
  }

  for (const msg of body.messages ?? []) {
    const offloaded = await offloadInlineAttachmentsToR2({
      db: c.env.DB,
      bucket: c.env.ATTACHMENTS,
      origin,
      authSecret: c.env.AUTH_TOKEN!,
      content: msg.content,
      conversationId: msg.conversation_id,
      messageId: null,
    });
    await saveMessage(c.env.DB, { ...msg, content: offloaded.content });
    await linkAttachmentsToMessage(c.env.DB, offloaded.createdIds, msg.conversation_id, msg.id);
    counts.messages++;
  }

  if (body.memoryGlobal && body.memoryGlobal.content.trim()) {
    await saveGlobalMemory(c.env.DB, body.memoryGlobal.content, body.memoryGlobal.updated_at ?? Date.now());
    counts.memoryGlobal = true;
  }

  for (const topic of body.memoryTopics ?? []) {
    const shortTerm = Array.isArray(topic.short_term) ? topic.short_term : [];
    await upsertMemoryTopicDb(c.env.DB, {
      ...topic,
      tier: topic.tier === 'short_term' ? 'short_term' : 'long_term',
      reinforce_count: Math.max(0, Number(topic.reinforce_count) || 0),
      short_term: shortTerm,
      short_term_count: shortTerm.length,
    });
    counts.memoryTopics++;
  }

  for (const skill of body.skills ?? []) {
    await saveSkillDb(c.env.DB, {
      id: skill.id,
      name: skill.name,
      description: skill.description,
      content: skill.content,
      disable_model_invocation: Boolean(skill.disable_model_invocation),
      source: skill.source ?? 'local',
    });
    counts.skills++;
  }

  return c.json({ ok: true, imported: counts });
});

// ---------------------------------------------------------------------------
// Worker 默认导出（fetch + scheduled Cron Trigger）
// ---------------------------------------------------------------------------

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Response | Promise<Response> {
    return app.fetch(request, env, ctx);
  },

  scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext): void {
    console.log(
      JSON.stringify({
        message: 'cron trigger fired',
        cron: controller.cron,
        scheduledTime: controller.scheduledTime,
      }),
    );
    ctx.waitUntil(
      runMemoryMaintenanceTask(env.DB, env.ENCRYPTION_KEY, { force: false }).catch((err) => {
        console.error(
          JSON.stringify({
            message: 'cron memory maintenance failed',
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }),
    );
  },
} satisfies ExportedHandler<Env>;
