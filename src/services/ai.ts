// =============================================================================
// Quick-Chat — AI Service 前端客户端（本地 Electron / 云端 Cloudflare Workers 透明路由）
// =============================================================================

import { invoke, onEvent } from '@/services/bridge';
import { cloudFetch, cloudStreamSse, isCloudModeEnabled } from '@/services/cloud';
import type { ModelConfig, ThinkingEfforts } from '@/types/types';

export interface TokenUsage {
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
}

export interface UrlCitation {
  url: string;
  title?: string;
  content?: string;
  start_index?: number;
  end_index?: number;
}

export type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | ChatContentPart[];
  reasoning_content?: string;
  tool_call_id?: string;
  name?: string;
}

export type ChatErrorCode = 'aborted' | 'reasoning_effort' | 'error';

export interface ChatOutcome {
  ok: boolean;
  content: string;
  reasoningContent: string;
  usage: TokenUsage | null;
  citations: UrlCitation[];
  finishReason: string | null;
  errorCode?: ChatErrorCode;
  errorMessage?: string;
}

export interface ChatStreamHandlers {
  onReasoning?: (delta: string, accumulated: string) => void;
  onText?: (delta: string, accumulated: string) => void;
  onToolStart?: (names: string[]) => void;
  onRoundReset?: () => void;
}

type StreamPayload = {
  requestId?: string;
  type?: string;
  delta?: string;
  accumulated?: string;
  names?: string[];
};

const streamHandlers = new Map<string, ChatStreamHandlers>();
const cloudAbortControllers = new Map<string, AbortController>();
let streamSubscribed = false;

function ensureStreamSubscription(): void {
  if (streamSubscribed) return;
  streamSubscribed = true;
  onEvent('ai:stream', (payload) => {
    const p = payload as StreamPayload;
    if (!p || typeof p.requestId !== 'string') return;
    const handlers = streamHandlers.get(p.requestId);
    if (!handlers) return;
    switch (p.type) {
      case 'reasoning':
        handlers.onReasoning?.(p.delta ?? '', p.accumulated ?? '');
        break;
      case 'text':
        handlers.onText?.(p.delta ?? '', p.accumulated ?? '');
        break;
      case 'tool_start':
        handlers.onToolStart?.(Array.isArray(p.names) ? p.names : []);
        break;
      case 'round_reset':
        handlers.onRoundReset?.();
        break;
    }
  });
}

async function runCloudChat(
  requestId: string,
  params: {
    model: ModelConfig;
    messages: ChatMessage[];
    thinkingLevel?: string | null;
    conversationId?: string | null;
  },
  handlers: ChatStreamHandlers,
): Promise<ChatOutcome> {
  const controller = new AbortController();
  cloudAbortControllers.set(requestId, controller);

  let accumulatedText = '';
  let accumulatedReasoning = '';
  let finalOutcome: ChatOutcome | null = null;

  try {
    await cloudStreamSse(
      '/api/ai/chat',
      {
        modelId: params.model.id,
        model: {
          id: params.model.id,
          provider: params.model.provider,
          model_id: params.model.model_id,
          api_endpoint: params.model.api_endpoint,
          temperature: params.model.temperature,
          max_tokens: params.model.max_tokens,
          top_p: params.model.top_p,
          supports_vision: params.model.supports_vision,
        },
        messages: params.messages,
        thinkingLevel: params.thinkingLevel ?? null,
        conversationId: params.conversationId ?? null,
      },
      {
        signal: controller.signal,
        onEvent: (event, data) => {
          const payload = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
          switch (event) {
            case 'reasoning': {
              const delta = String(payload.delta ?? '');
              const acc = String(payload.accumulated ?? '');
              accumulatedReasoning = acc;
              handlers.onReasoning?.(delta, acc);
              break;
            }
            case 'text': {
              const delta = String(payload.delta ?? '');
              const acc = String(payload.accumulated ?? '');
              accumulatedText = acc;
              handlers.onText?.(delta, acc);
              break;
            }
            case 'tool_start': {
              handlers.onToolStart?.(Array.isArray(payload.names) ? (payload.names as string[]) : []);
              break;
            }
            case 'round_reset': {
              handlers.onRoundReset?.();
              break;
            }
            case 'done': {
              finalOutcome = payload as unknown as ChatOutcome;
              break;
            }
          }
        },
      },
    );

    if (finalOutcome) return finalOutcome;
    return {
      ok: Boolean(accumulatedText.trim()),
      content: accumulatedText,
      reasoningContent: accumulatedReasoning,
      usage: null,
      citations: [],
      finishReason: null,
      ...(accumulatedText.trim()
        ? {}
        : { errorCode: 'error' as const, errorMessage: '云端流式连接提前结束，未收到最终结果' }),
    };
  } catch (e) {
    if (controller.signal.aborted || (e as Error)?.name === 'AbortError') {
      return {
        ok: false,
        content: accumulatedText,
        reasoningContent: accumulatedReasoning,
        usage: null,
        citations: [],
        finishReason: null,
        errorCode: 'aborted',
        errorMessage: 'aborted',
      };
    }
    return {
      ok: false,
      content: accumulatedText,
      reasoningContent: accumulatedReasoning,
      usage: null,
      citations: [],
      finishReason: null,
      errorCode: 'error',
      errorMessage: e instanceof Error ? e.message : String(e),
    };
  } finally {
    cloudAbortControllers.delete(requestId);
  }
}

export async function runChat(
  requestId: string,
  params: {
    model: ModelConfig;
    messages: ChatMessage[];
    thinkingLevel?: string | null;
    conversationId?: string | null;
  },
  handlers: ChatStreamHandlers,
): Promise<ChatOutcome> {
  if (isCloudModeEnabled()) {
    return runCloudChat(requestId, params, handlers);
  }
  ensureStreamSubscription();
  streamHandlers.set(requestId, handlers);
  try {
    return await invoke<ChatOutcome>('ai:chat', { requestId, ...params });
  } finally {
    streamHandlers.delete(requestId);
  }
}

export const abortChat = async (requestId: string): Promise<void> => {
  const cloudController = cloudAbortControllers.get(requestId);
  if (cloudController) {
    cloudController.abort();
    return;
  }
  if (!isCloudModeEnabled()) {
    await invoke<void>('ai:abort', { requestId });
  }
};

export const generateConversationTitle = async (
  messages: { role: string; content: string }[],
  titleModel: ModelConfig,
): Promise<string | null> => {
  if (isCloudModeEnabled()) {
    const res = await cloudFetch<{ title: string | null }>('/api/ai/title', {
      method: 'POST',
      body: JSON.stringify({ messages, modelId: titleModel.id }),
    });
    return res.title ?? null;
  }
  return invoke<string | null>('ai:generate_title', { messages, model: titleModel });
};

export const generateThinkingSummary = async (
  reasoning: string,
  summaryModel: ModelConfig,
): Promise<string | null> => {
  if (!reasoning.trim()) return null;
  if (isCloudModeEnabled()) {
    const res = await cloudFetch<{ summary: string | null }>('/api/ai/thinking-summary', {
      method: 'POST',
      body: JSON.stringify({ reasoning, modelId: summaryModel.id }),
    });
    return res.summary ?? null;
  }
  return invoke<string | null>('ai:generate_thinking_summary', { reasoning, model: summaryModel });
};

export const describeImage = async (
  imageDataUrl: string,
  visionModel: ModelConfig,
): Promise<string | null> => {
  if (isCloudModeEnabled()) {
    const res = await cloudFetch<{ description: string | null }>('/api/ai/describe-image', {
      method: 'POST',
      body: JSON.stringify({ imageDataUrl, modelId: visionModel.id }),
    });
    return res.description ?? null;
  }
  return invoke<string | null>('ai:describe_image', { imageDataUrl, model: visionModel });
};

export const fetchModelThinkingEfforts = async (
  model: ModelConfig,
): Promise<ThinkingEfforts | null> => {
  if (isCloudModeEnabled()) {
    const res = await cloudFetch<{ efforts: ThinkingEfforts | null }>('/api/ai/thinking-efforts', {
      method: 'POST',
      body: JSON.stringify({ modelId: model.id }),
    });
    return res.efforts ?? null;
  }
  return invoke<ThinkingEfforts | null>('ai:thinking_efforts', { model });
};

// ---------------------------------------------------------------------------
// 前端 UI 纯函数
// ---------------------------------------------------------------------------

export function isOpenRouterModel(model: Pick<ModelConfig, 'api_endpoint'>): boolean {
  return (model.api_endpoint ?? '').includes('openrouter.ai');
}

export function thinkingEffortsKey(model: Pick<ModelConfig, 'provider' | 'model_id'>): string {
  return `${model.provider}:${model.model_id}`;
}

const TITLE_MAX_LENGTH = 20;
const PLACEHOLDER_TITLES = new Set(['', 'new chat', 'untitled', '新对话']);

export function isPlaceholderConversationTitle(title: string | null | undefined): boolean {
  return PLACEHOLDER_TITLES.has((title ?? '').trim().toLowerCase());
}

function cleanTitleText(title: string): string | null {
  const cleaned = title
    .replace(/^(?:标题|题目)\s*[:：]\s*/i, '')
    .replace(/^["'“‘「『《]+|["'”’」』》]+$/g, '')
    .replace(/\s+/g, ' ')
    .replace(/[。.!！?？,，、;；:：\s]+$/g, '')
    .trim();

  if (!cleaned || isPlaceholderConversationTitle(cleaned)) return null;
  return Array.from(cleaned).slice(0, TITLE_MAX_LENGTH).join('') || null;
}

function stripTitleNoise(content: string): string {
  return content
    .replace(/<!--\s*(?:attachments|image-descriptions):[\s\S]*?-->/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]+\)/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/^#{1,6}\s*/gm, '')
    .replace(/^[\s>*-]+/gm, '')
    .replace(/[*_~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function generateFallbackConversationTitle(
  messages: { role: string; content: string }[],
): string | null {
  const source =
    messages.find((m) => m.role === 'user' && stripTitleNoise(m.content)) ??
    messages.find((m) => stripTitleNoise(m.content));
  if (!source) return null;

  const cleaned = stripTitleNoise(source.content);
  if (!cleaned) return null;

  const topicPrefix = cleaned.match(/^(.{6,18})[：:]/u)?.[1];
  const firstSentence = cleaned.split(/[。！？!?]/)[0] || cleaned;

  return cleanTitleText(topicPrefix || firstSentence);
}
