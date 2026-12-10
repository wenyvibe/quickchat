import type {
  CloudAttachmentResult,
  CloudConfig,
  CloudConnectionStatus,
  Conversation,
  ConversationSummary,
  MemoryMaintenanceReport,
  MemoryOverview,
  MemorySettingsState,
  MemoryTopic,
  Message,
  ModelConfig,
  SkillMeta,
  SystemPrompt,
  ThinkingEfforts,
  UUID,
} from '../types';
import { normalizeBaseUrl } from './storage';

let activeConfig: CloudConfig = { baseUrl: '', authToken: '' };

export function setActiveCloudConfig(config: CloudConfig): void {
  activeConfig = {
    baseUrl: normalizeBaseUrl(config.baseUrl),
    authToken: config.authToken.trim(),
  };
}

export function getActiveCloudConfig(): CloudConfig {
  return activeConfig;
}

export function isCloudConfigured(): boolean {
  return activeConfig.baseUrl.length > 0 && activeConfig.authToken.length > 0;
}

async function parseErrorText(res: Response): Promise<string> {
  try {
    const text = await res.text();
    if (!text) return `HTTP ${res.status}`;
    try {
      const json = JSON.parse(text) as { error?: string; message?: string };
      return json.error || json.message || text;
    } catch {
      return text;
    }
  } catch {
    return `HTTP ${res.status}`;
  }
}

export async function apiFetch<T>(
  path: string,
  init: RequestInit & { baseUrlOverride?: string; authTokenOverride?: string } = {},
): Promise<T> {
  const baseUrl = normalizeBaseUrl(init.baseUrlOverride ?? activeConfig.baseUrl);
  const authToken = (init.authTokenOverride ?? activeConfig.authToken).trim();
  if (!baseUrl) {
    throw new Error('未配置 Worker 地址');
  }

  const headers: Record<string, string> = {};
  if (init.headers) {
    Object.assign(headers, init.headers as Record<string, string>);
  }
  if (authToken && !headers.Authorization) {
    headers.Authorization = `Bearer ${authToken}`;
  }
  if (typeof init.body === 'string' && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  const { baseUrlOverride: _b, authTokenOverride: _t, ...fetchInit } = init;
  const res = await fetch(`${baseUrl}${path}`, {
    ...fetchInit,
    headers,
  });

  if (!res.ok) {
    const detail = await parseErrorText(res);
    throw new Error(`${detail} (${res.status})`);
  }

  if (res.status === 204) return undefined as T;
  const contentType = res.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) {
    return (await res.json()) as T;
  }
  return (await res.text()) as unknown as T;
}

export async function testCloudConnection(
  baseUrlInput: string,
  authTokenInput: string,
): Promise<CloudConnectionStatus> {
  const baseUrl = normalizeBaseUrl(baseUrlInput);
  const authToken = authTokenInput.trim();
  const started = Date.now();

  if (!baseUrl) {
    return { ok: false, latencyMs: 0, d1: false, r2: false, authOk: false, error: '请填写 Worker 地址' };
  }

  try {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    if (!healthRes.ok) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        d1: false,
        r2: false,
        authOk: false,
        error: `健康检查失败 (${healthRes.status})`,
      };
    }
    const health = (await healthRes.json()) as {
      d1?: boolean;
      r2?: boolean;
      version?: string;
    };

    if (!authToken) {
      return {
        ok: false,
        latencyMs: Date.now() - started,
        d1: Boolean(health.d1),
        r2: Boolean(health.r2),
        authOk: false,
        version: health.version,
        error: '请填写访问令牌',
      };
    }

    const verifyRes = await fetch(`${baseUrl}/api/auth/verify`, {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    const latencyMs = Date.now() - started;

    if (!verifyRes.ok) {
      const detail = await parseErrorText(verifyRes);
      return {
        ok: false,
        latencyMs,
        d1: Boolean(health.d1),
        r2: Boolean(health.r2),
        authOk: false,
        version: health.version,
        error: detail,
      };
    }

    return {
      ok: Boolean(health.d1) && Boolean(health.r2),
      latencyMs,
      d1: Boolean(health.d1),
      r2: Boolean(health.r2),
      authOk: true,
      version: health.version,
      ...(health.d1 ? {} : { error: 'D1 数据库未就绪' }),
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: Date.now() - started,
      d1: false,
      r2: false,
      authOk: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export interface RunTurnPayload {
  content: string;
  modelId?: string;
  thinkingLevel?: string | null;
  systemPrompt?: string | null;
  userMessageId?: string;
  assistantMessageId?: string;
  visionModelId?: string | null;
}

export type RunTurnSseEvent =
  | { type: 'meta'; conversationId: string; userMessageId: string; assistantMessageId: string; modelId: string }
  | { type: 'reasoning'; delta: string; accumulated: string }
  | { type: 'text'; delta: string; accumulated: string }
  | { type: 'tool_start'; names: string[] }
  | { type: 'round_reset' }
  | { type: 'title'; title: string }
  | { type: 'thinking_summary'; summary: string }
  | {
      type: 'done';
      outcome: { ok: boolean; errorCode?: string; errorMessage?: string; content: string; reasoningContent: string };
      message: Message;
    }
  | { type: 'error'; errorMessage: string };

export interface StreamHandle {
  abort: () => void;
  promise: Promise<void>;
}

/**
 * Streams POST /api/conversations/:id/runs over incremental XMLHttpRequest onprogress,
 * which delivers real-time SSE events smoothly on Android Hermes without response buffering.
 */
export function streamConversationRun(
  conversationId: UUID,
  payload: RunTurnPayload,
  onEvent: (event: RunTurnSseEvent) => void,
): StreamHandle {
  const xhr = new XMLHttpRequest();
  let aborted = false;

  const promise = new Promise<void>((resolve, reject) => {
    if (!activeConfig.baseUrl) {
      reject(new Error('未配置 Worker 地址'));
      return;
    }

    let seenLength = 0;
    let lineBuffer = '';
    let currentEvent = 'message';
    let dataLines: string[] = [];

    const flushBlock = () => {
      if (dataLines.length === 0) {
        currentEvent = 'message';
        return;
      }
      const raw = dataLines.join('\n').trim();
      const evtName = currentEvent;
      currentEvent = 'message';
      dataLines = [];
      if (!raw || raw === '[DONE]') return;
      try {
        const parsed = JSON.parse(raw) as RunTurnSseEvent;
        if (parsed && typeof parsed === 'object' && 'type' in parsed) {
          onEvent(parsed);
        } else {
          onEvent({ type: evtName, ...(parsed as Record<string, unknown>) } as RunTurnSseEvent);
        }
      } catch {
        // Ignore malformed partial JSON lines
      }
    };

    const consumeChunk = (chunk: string) => {
      lineBuffer += chunk;
      while (true) {
        const nl = lineBuffer.indexOf('\n');
        if (nl < 0) break;
        const line = lineBuffer.slice(0, nl).replace(/\r$/, '');
        lineBuffer = lineBuffer.slice(nl + 1);

        if (line === '') {
          flushBlock();
          continue;
        }
        if (line.startsWith('event:')) {
          currentEvent = line.slice(6).trim() || 'message';
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trimStart());
        }
      }
    };

    xhr.open('POST', `${activeConfig.baseUrl}/api/conversations/${encodeURIComponent(conversationId)}/runs`, true);
    xhr.setRequestHeader('Content-Type', 'application/json');
    xhr.setRequestHeader('Accept', 'text/event-stream');
    if (activeConfig.authToken) {
      xhr.setRequestHeader('Authorization', `Bearer ${activeConfig.authToken}`);
    }

    xhr.onprogress = () => {
      if (aborted) return;
      const text = xhr.responseText ?? '';
      if (text.length > seenLength) {
        const delta = text.slice(seenLength);
        seenLength = text.length;
        consumeChunk(delta);
      }
    };

    xhr.onload = () => {
      if (aborted) {
        resolve();
        return;
      }
      if (xhr.status < 200 || xhr.status >= 300) {
        let msg = `请求失败 (${xhr.status})`;
        try {
          const parsed = JSON.parse(xhr.responseText || '{}') as { error?: string };
          if (parsed.error) msg = parsed.error;
        } catch {
          if (xhr.responseText) msg = xhr.responseText;
        }
        reject(new Error(msg));
        return;
      }

      const text = xhr.responseText ?? '';
      if (text.length > seenLength) {
        consumeChunk(text.slice(seenLength));
      }
      if (lineBuffer.trim()) {
        consumeChunk('\n');
      }
      flushBlock();
      resolve();
    };

    xhr.onerror = () => {
      if (aborted) {
        resolve();
      } else {
        reject(new Error('网络连接中断'));
      }
    };

    xhr.onabort = () => {
      aborted = true;
      resolve();
    };

    xhr.send(JSON.stringify(payload));
  });

  return {
    abort: () => {
      aborted = true;
      xhr.abort();
    },
    promise,
  };
}

// -----------------------------------------------------------------------------
// Conversations & Messages
// -----------------------------------------------------------------------------

export interface SyncState {
  revisions: { conversations: string; models: string };
  serverTime: number;
}

/** 多端同步：读取轻量数据版本号（变化时再按需拉取会话 / 消息 / 模型） */
export const fetchSyncState = () => apiFetch<SyncState>('/api/sync/state');

export const fetchConversations = (limit = 100, offset = 0) =>
  apiFetch<ConversationSummary[]>(`/api/conversations?limit=${limit}&offset=${offset}`);

export const searchConversationsApi = (query: string, limit = 100, offset = 0) =>
  apiFetch<ConversationSummary[]>(
    `/api/conversations/search?q=${encodeURIComponent(query)}&limit=${limit}&offset=${offset}`,
  );

export const fetchConversation = (id: UUID) =>
  apiFetch<Conversation | null>(`/api/conversations/${encodeURIComponent(id)}`);

export const createConversationApi = (conv: Partial<Conversation>) =>
  apiFetch<Conversation>('/api/conversations', {
    method: 'POST',
    body: JSON.stringify(conv),
  });

export const updateConversationApi = (id: UUID, updates: Partial<Conversation>) =>
  apiFetch<Conversation>(`/api/conversations/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(updates),
  });

export const deleteConversationApi = (id: UUID) =>
  apiFetch<{ ok: boolean }>(`/api/conversations/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });

export const fetchMessages = (conversationId: UUID, limit = 120, before?: number | null) => {
  const qs = before != null ? `limit=${limit}&before=${before}` : `limit=${limit}`;
  return apiFetch<Message[]>(`/api/conversations/${encodeURIComponent(conversationId)}/messages?${qs}`);
};

export const deleteMessageApi = (id: UUID) =>
  apiFetch<{ ok: boolean }>(`/api/messages/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });

// -----------------------------------------------------------------------------
// Attachments (R2)
// -----------------------------------------------------------------------------

export const uploadAttachmentApi = (params: {
  id?: string;
  name: string;
  type: string;
  data: string;
  conversationId?: string | null;
  textContent?: string | null;
}) =>
  apiFetch<CloudAttachmentResult>('/api/attachments', {
    method: 'POST',
    body: JSON.stringify(params),
  });

// -----------------------------------------------------------------------------
// Models, System Prompts, App Settings & Thinking Efforts
// -----------------------------------------------------------------------------

export const fetchModels = () => apiFetch<ModelConfig[]>('/api/models');

export const saveModelApi = (model: ModelConfig) =>
  apiFetch<ModelConfig>('/api/models', {
    method: 'POST',
    body: JSON.stringify(model),
  });

export const updateModelApi = (id: UUID, updates: Partial<ModelConfig>) =>
  apiFetch<{ ok: boolean }>(`/api/models/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(updates),
  });

export const deleteModelApi = (id: UUID) =>
  apiFetch<{ ok: boolean }>(`/api/models/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });

export const fetchSystemPrompts = () => apiFetch<SystemPrompt[]>('/api/system-prompts');

export const saveSystemPromptApi = (prompt: SystemPrompt) =>
  apiFetch<SystemPrompt>('/api/system-prompts', {
    method: 'POST',
    body: JSON.stringify(prompt),
  });

export const deleteSystemPromptApi = (id: UUID) =>
  apiFetch<{ ok: boolean }>(`/api/system-prompts/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });

export const fetchAppSetting = async (key: string): Promise<string | null> => {
  const res = await apiFetch<{ key: string; value: string | null }>(
    `/api/settings/${encodeURIComponent(key)}`,
  );
  return res.value ?? null;
};

export const saveAppSetting = (key: string, value: string) =>
  apiFetch<{ ok: boolean }>(`/api/settings/${encodeURIComponent(key)}`, {
    method: 'PUT',
    body: JSON.stringify({ value }),
  });

export const fetchThinkingEffortsCache = () =>
  apiFetch<Record<string, ThinkingEfforts>>('/api/thinking-efforts');

export const saveThinkingEffortsCache = (modelKey: string, efforts: ThinkingEfforts) =>
  apiFetch<{ ok: boolean }>('/api/thinking-efforts', {
    method: 'PUT',
    body: JSON.stringify({ modelKey, efforts }),
  });

export const fetchRemoteThinkingEfforts = async (modelId: UUID): Promise<ThinkingEfforts | null> => {
  const res = await apiFetch<{ efforts: ThinkingEfforts | null }>('/api/ai/thinking-efforts', {
    method: 'POST',
    body: JSON.stringify({ modelId }),
  });
  return res.efforts ?? null;
};

// -----------------------------------------------------------------------------
// Long-term Memory
// -----------------------------------------------------------------------------

export const fetchMemoryOverview = () => apiFetch<MemoryOverview>('/api/memory/overview');

export const fetchMemoryTopic = (id: string) =>
  apiFetch<MemoryTopic | null>(`/api/memory/topics/${encodeURIComponent(id)}`);

export const saveGlobalMemoryApi = (content: string) =>
  apiFetch('/api/memory/global', {
    method: 'PUT',
    body: JSON.stringify({ content }),
  });

export const saveMemoryTopicApi = (topic: {
  id?: string;
  name: string;
  description: string;
  content: string;
}) =>
  apiFetch<MemoryTopic>('/api/memory/topics', {
    method: 'PUT',
    body: JSON.stringify(topic),
  });

export const deleteMemoryTopicApi = (id: string) =>
  apiFetch<{ deleted: boolean }>(`/api/memory/topics/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });

export const promoteShortTermItemApi = (topicId: string, itemId: string) =>
  apiFetch<MemoryTopic | null>(
    `/api/memory/topics/${encodeURIComponent(topicId)}/short-term/${encodeURIComponent(itemId)}/promote`,
    { method: 'POST' },
  );

export const deleteShortTermItemApi = (topicId: string, itemId: string) =>
  apiFetch<{ topic: MemoryTopic | null; deleted: boolean }>(
    `/api/memory/topics/${encodeURIComponent(topicId)}/short-term/${encodeURIComponent(itemId)}`,
    { method: 'DELETE' },
  );

export const fetchMemorySettings = () => apiFetch<MemorySettingsState>('/api/memory/settings');

export const patchMemorySettings = (updates: { enabled?: boolean; modelId?: string | null }) =>
  apiFetch<MemorySettingsState>('/api/memory/settings', {
    method: 'PATCH',
    body: JSON.stringify(updates),
  });

export const runMemoryMaintenanceApi = () =>
  apiFetch<MemoryMaintenanceReport>('/api/memory/maintenance', {
    method: 'POST',
  });

// -----------------------------------------------------------------------------
// Skills
// -----------------------------------------------------------------------------

export const fetchSkills = () => apiFetch<SkillMeta[]>('/api/skills');

export const fetchSkillContent = async (id: string): Promise<string> => {
  const res = await apiFetch<{ id: string; content: string }>(`/api/skills/${encodeURIComponent(id)}`);
  return res.content;
};

export const saveSkillApi = (payload: {
  id?: string;
  name: string;
  description: string;
  content: string;
  disableModelInvocation: boolean;
}) =>
  apiFetch<SkillMeta>('/api/skills', {
    method: 'POST',
    body: JSON.stringify(payload),
  });

export const deleteSkillApi = (id: string) =>
  apiFetch<{ ok: boolean }>(`/api/skills/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
