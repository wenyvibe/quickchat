// =============================================================================
// Quick-Chat — 数据访问客户端（本地 SQLite / Cloudflare D1 透明路由）
// =============================================================================
// - 本地模式：转发到 Electron 主进程 db:* 语义桥命令（electron/db-service.ts）
// - 云端模式：转发到 Cloudflare Workers REST API（D1 + R2）
// - Mermaid SVG 渲染缓存始终保留在客户端本地，不写入云端 D1
// =============================================================================

import { invoke, isElectron } from '@/services/bridge';
import { getClientItem, setClientItem } from '@/services/clientStorage';
import { cloudFetch, isCloudModeEnabled } from '@/services/cloud';
import type {
  Conversation,
  ConversationSummary,
  Message,
  ModelConfig,
  SystemPrompt,
  ThinkingEfforts,
  UUID,
  EpochMillis,
} from '@/types/types';

// ---------------------------------------------------------------------------
// 初始化
// ---------------------------------------------------------------------------

export async function initDatabase(): Promise<void> {
  const cloudMode = isCloudModeEnabled();
  if (isElectron()) {
    await invoke('db:init', { startMemoryScheduler: !cloudMode });
  }
  if (cloudMode) {
    const signal = typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function'
      ? AbortSignal.timeout(10_000)
      : undefined;
    await cloudFetch('/api/auth/verify', signal ? { signal } : {});
  }
}

// ---------------------------------------------------------------------------
// 多端同步版本号（仅云端模式；本地 SQLite 模式没有跨端数据，返回 null）
// ---------------------------------------------------------------------------

export async function getSyncState(): Promise<{
  revisions: { conversations: string; models: string };
  serverTime: number;
} | null> {
  if (!isCloudModeEnabled()) return null;
  return cloudFetch('/api/sync/state');
}

export async function runDatabaseMaintenance(): Promise<void> {
  if (isCloudModeEnabled() || !isElectron()) return;
  await invoke('db:maintenance');
}

// ---------------------------------------------------------------------------
// 系统提示词预设 (System Prompt Preset)
// ---------------------------------------------------------------------------

export const getSystemPrompts = () =>
  isCloudModeEnabled()
    ? cloudFetch<SystemPrompt[]>('/api/system-prompts')
    : invoke<SystemPrompt[]>('db:get_system_prompts');

export const saveSystemPrompt = (prompt: SystemPrompt) =>
  isCloudModeEnabled()
    ? cloudFetch<void>('/api/system-prompts', { method: 'POST', body: JSON.stringify(prompt) })
    : invoke<void>('db:save_system_prompt', { prompt });

export const deleteSystemPrompt = (id: UUID) =>
  isCloudModeEnabled()
    ? cloudFetch<void>(`/api/system-prompts/${encodeURIComponent(id)}`, { method: 'DELETE' })
    : invoke<void>('db:delete_system_prompt', { id });

// ---------------------------------------------------------------------------
// 模型配置 (Model Config)
// ---------------------------------------------------------------------------

export const getModelConfigs = () =>
  isCloudModeEnabled()
    ? cloudFetch<ModelConfig[]>('/api/models')
    : invoke<ModelConfig[]>('db:get_model_configs');

export const saveModelConfig = (config: ModelConfig) =>
  isCloudModeEnabled()
    ? cloudFetch<void>('/api/models', { method: 'POST', body: JSON.stringify(config) })
    : invoke<void>('db:save_model_config', { config });

export const updateModelConfig = (id: UUID, updates: Partial<Omit<ModelConfig, 'id' | 'created_at'>>) =>
  isCloudModeEnabled()
    ? cloudFetch<void>(`/api/models/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(updates) })
    : invoke<void>('db:update_model_config', { id, updates });

export const deleteModelConfig = (id: UUID) =>
  isCloudModeEnabled()
    ? cloudFetch<void>(`/api/models/${encodeURIComponent(id)}`, { method: 'DELETE' })
    : invoke<void>('db:delete_model_config', { id });

// ---------------------------------------------------------------------------
// 应用设置 (App Settings)
// ---------------------------------------------------------------------------

export const getAppSetting = async (key: string): Promise<string | null> => {
  if (isCloudModeEnabled()) {
    const res = await cloudFetch<{ key: string; value: string | null }>(
      `/api/settings/${encodeURIComponent(key)}`,
    );
    return res.value ?? null;
  }
  return invoke<string | null>('db:get_app_setting', { key });
};

export const setAppSetting = (key: string, value: string) =>
  isCloudModeEnabled()
    ? cloudFetch<void>(`/api/settings/${encodeURIComponent(key)}`, {
        method: 'PUT',
        body: JSON.stringify({ value }),
      })
    : invoke<void>('db:set_app_setting', { key, value });

// ---------------------------------------------------------------------------
// 思考强度缓存（OpenRouter 模型档位元数据）
// ---------------------------------------------------------------------------

export const getThinkingEffortsCache = () =>
  isCloudModeEnabled()
    ? cloudFetch<Record<string, ThinkingEfforts>>('/api/thinking-efforts')
    : invoke<Record<string, ThinkingEfforts>>('db:get_thinking_efforts_cache');

export const saveThinkingEffortsCache = (modelKey: string, efforts: ThinkingEfforts) =>
  isCloudModeEnabled()
    ? cloudFetch<void>('/api/thinking-efforts', {
        method: 'PUT',
        body: JSON.stringify({ modelKey, efforts }),
      })
    : invoke<void>('db:save_thinking_efforts_cache', { modelKey, efforts });

// ---------------------------------------------------------------------------
// 会话 (Conversation)
// ---------------------------------------------------------------------------

export const createConversation = (conv: Conversation) =>
  isCloudModeEnabled()
    ? cloudFetch<void>('/api/conversations', { method: 'POST', body: JSON.stringify(conv) })
    : invoke<void>('db:create_conversation', { conv });

export const getConversation = async (id: UUID): Promise<Conversation | null> => {
  if (isCloudModeEnabled()) {
    try {
      return await cloudFetch<Conversation | null>(`/api/conversations/${encodeURIComponent(id)}`);
    } catch (e) {
      if (String(e).includes('(404)')) return null;
      throw e;
    }
  }
  return invoke<Conversation | null>('db:get_conversation', { id });
};

export const updateConversation = (
  id: UUID,
  updates: Partial<
    Pick<
      Conversation,
      'title' | 'model_id' | 'system_prompt' | 'pinned' | 'thinking_level' | 'last_viewed_message_id' | 'updated_at'
    >
  >,
) =>
  isCloudModeEnabled()
    ? cloudFetch<void>(`/api/conversations/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(updates),
      })
    : invoke<void>('db:update_conversation', { id, updates });

export const deleteConversation = (id: UUID) =>
  isCloudModeEnabled()
    ? cloudFetch<void>(`/api/conversations/${encodeURIComponent(id)}`, { method: 'DELETE' })
    : invoke<void>('db:delete_conversation', { id });

export const getConversations = (limit = 100, offset = 0) =>
  isCloudModeEnabled()
    ? cloudFetch<ConversationSummary[]>(
        `/api/conversations?limit=${encodeURIComponent(limit)}&offset=${encodeURIComponent(offset)}`,
      )
    : invoke<ConversationSummary[]>('db:get_conversations', { limit, offset });

export const searchConversations = (query: string, limit = 100, offset = 0) =>
  isCloudModeEnabled()
    ? cloudFetch<ConversationSummary[]>(
        `/api/conversations/search?q=${encodeURIComponent(query)}&limit=${encodeURIComponent(limit)}&offset=${encodeURIComponent(offset)}`,
      )
    : invoke<ConversationSummary[]>('db:search_conversations', { query, limit, offset });

// ---------------------------------------------------------------------------
// 消息 (Message)
// ---------------------------------------------------------------------------

export const saveMessage = (msg: Message) =>
  isCloudModeEnabled()
    ? cloudFetch<void>(`/api/conversations/${encodeURIComponent(msg.conversation_id)}/messages`, {
        method: 'POST',
        body: JSON.stringify(msg),
      })
    : invoke<void>('db:save_message', { msg });

export const updateMessage = (
  id: UUID,
  updates: Partial<
    Pick<
      Message,
      | 'content'
      | 'reasoning_content'
      | 'thinking_ms'
      | 'thinking_summary'
      | 'status'
      | 'token_count'
      | 'input_tokens'
      | 'output_tokens'
      | 'updated_at'
    >
  >,
) =>
  isCloudModeEnabled()
    ? cloudFetch<void>(`/api/messages/${encodeURIComponent(id)}`, {
        method: 'PATCH',
        body: JSON.stringify(updates),
      })
    : invoke<void>('db:update_message', { id, updates });

export const getMessages = (
  conversationId: UUID,
  limit = 200,
  beforeTimestamp: EpochMillis | null = null,
) => {
  if (isCloudModeEnabled()) {
    const params = new URLSearchParams({ limit: String(limit) });
    if (beforeTimestamp !== null) params.set('before', String(beforeTimestamp));
    return cloudFetch<Message[]>(
      `/api/conversations/${encodeURIComponent(conversationId)}/messages?${params.toString()}`,
    );
  }
  return invoke<Message[]>('db:get_messages', { conversationId, limit, beforeTimestamp });
};

export const deleteMessage = (id: UUID) =>
  isCloudModeEnabled()
    ? cloudFetch<void>(`/api/messages/${encodeURIComponent(id)}`, { method: 'DELETE' })
    : invoke<void>('db:delete_message', { id });

export const searchMessages = (
  query: string,
  conversationId: UUID | null = null,
  limit = 50,
  offset = 0,
) => {
  if (isCloudModeEnabled()) {
    const params = new URLSearchParams({
      q: query,
      limit: String(limit),
      offset: String(offset),
    });
    if (conversationId) params.set('conversationId', conversationId);
    return cloudFetch<Array<{ message: Message; conversation_title: string; snippet: string; rank: number }>>(
      `/api/messages/search?${params.toString()}`,
    );
  }
  return invoke<Array<{ message: Message; conversation_title: string; snippet: string; rank: number }>>(
    'db:search_messages',
    { query, conversationId, limit, offset },
  );
};

// ---------------------------------------------------------------------------
// Mermaid SVG 缓存：纯客户端渲染缓存，始终留在本地（不写云端 D1）
// ---------------------------------------------------------------------------

const webMermaidCache = new Map<string, string>();

export const getMermaidSvgCache = async (cacheKey: string): Promise<string | null> => {
  if (isElectron()) {
    try {
      return await invoke<string | null>('db:get_mermaid_svg', { cacheKey });
    } catch {
      return webMermaidCache.get(cacheKey) ?? null;
    }
  }
  return webMermaidCache.get(cacheKey) ?? null;
};

export const setMermaidSvgCache = async (cacheKey: string, svg: string): Promise<void> => {
  if (isElectron()) {
    try {
      await invoke<void>('db:set_mermaid_svg', { cacheKey, svg });
      return;
    } catch {
      // fallback in-memory
    }
  }
  webMermaidCache.set(cacheKey, svg);
  if (webMermaidCache.size > 200) {
    const oldest = webMermaidCache.keys().next().value;
    if (oldest) webMermaidCache.delete(oldest);
  }
};

// ---------------------------------------------------------------------------
// 数据迁移：localStorage → SQLite（仅本地模式执行）
// ---------------------------------------------------------------------------

export async function migrateFromLocalStorage(): Promise<boolean> {
  if (isCloudModeEnabled()) return false;

  const hasMigrated = getClientItem('quick_chat_db_migrated');
  if (hasMigrated) return false;

  let convs: any[] = [];
  let msgs: any[] = [];
  let models: any[] = [];
  try {
    convs = JSON.parse(localStorage.getItem('quick_chat_conversations') || '[]');
    msgs = JSON.parse(localStorage.getItem('quick_chat_messages') || '[]');
    models = JSON.parse(localStorage.getItem('quick_chat_models') || '[]');
  } catch {
    setClientItem('quick_chat_db_migrated', 'true');
    return false;
  }

  if (models.length === 0 && convs.length === 0 && msgs.length === 0) {
    setClientItem('quick_chat_db_migrated', 'true');
    return false;
  }

  for (const m of models) {
    try {
      const legacyEndpoint =
        m.provider === 'google_gemini'
          ? 'https://generativelanguage.googleapis.com/v1beta/openai/'
          : m.provider === 'openrouter'
            ? 'https://openrouter.ai/api/v1/'
            : null;
      await saveModelConfig({
        id: m.id,
        provider: 'openai_compatible',
        model_id: m.model_id,
        display_name: m.display_name,
        api_key: m.api_key,
        api_endpoint: m.api_endpoint ?? legacyEndpoint,
        temperature: m.temperature ?? 0.6,
        max_tokens: m.max_tokens ?? null,
        top_p: m.top_p ?? 1.0,
        thinking_level: m.thinking_level ?? null,
        supports_vision: Boolean(m.supports_vision),
        is_default: Boolean(m.is_default),
        created_at: m.created_at ?? Date.now(),
        updated_at: m.updated_at ?? Date.now(),
      });
    } catch (e) {
      console.warn('模型配置迁移失败:', m.id, e);
    }
  }

  const convDetails = JSON.parse(localStorage.getItem('quick_chat_conv_details') || '{}');
  for (const c of convs) {
    try {
      const details = convDetails[c.id] || {};
      const now = c.created_at || Date.now();
      const existing = await getConversation(c.id);
      if (existing) continue;
      await createConversation({
        id: c.id,
        title: c.title || 'New Chat',
        model_id: details.model_id || '',
        system_prompt: details.system_prompt ?? null,
        thinking_level: null,
        last_viewed_message_id: null,
        created_at: now,
        updated_at: c.last_message_at ?? now,
      });
    } catch (e) {
      console.warn('会话迁移失败:', c.id, e);
    }
  }

  for (const m of msgs) {
    try {
      await saveMessage({
        id: m.id,
        conversation_id: m.conversation_id,
        role: m.role,
        content: m.content,
        reasoning_content: m.reasoning_content ?? null,
        thinking_ms: m.thinking_ms ?? null,
        status: m.status || 'completed',
        token_count: m.token_count ?? null,
        input_tokens: m.input_tokens ?? null,
        output_tokens: m.output_tokens ?? null,
        model_id: m.model_id ?? null,
        created_at: m.created_at,
        updated_at: m.updated_at ?? m.created_at,
      });
    } catch (e) {
      console.warn('消息迁移失败:', m.id, e);
    }
  }

  setClientItem('quick_chat_db_migrated', 'true');
  return true;
}
