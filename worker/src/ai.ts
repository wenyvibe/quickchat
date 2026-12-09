// =============================================================================
// Quick-Chat Worker — AI 管线（Workers 原生 Web Fetch + ReadableStream）
// =============================================================================
// 与桌面端 electron/ai.ts 保持相同的协议兼容度（reasoning_content / reasoning、
// OpenRouter annotations、Gemini thought_signature、混合正文+tool_calls）。
// =============================================================================

import type { ThinkingEfforts } from './types.js';

export interface AiModelConfig {
  id?: string;
  provider: string;
  model_id: string;
  api_key: string;
  api_endpoint: string | null;
  temperature: number;
  max_tokens: number | null;
  top_p: number;
  supports_vision?: boolean;
}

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

export interface StreamChunk {
  delta: string;
  accumulated: string;
  citations?: UrlCitation[];
  usage?: TokenUsage;
}

export type FunctionToolDefinition = {
  type: 'function';
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
};

export type ToolDefinition = FunctionToolDefinition;

export interface ToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
  extra_content?: Record<string, unknown>;
}

export type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | ChatContentPart[];
  reasoning_content?: string;
  tool_call_id?: string;
  tool_calls?: ToolCall[];
  name?: string;
}

export interface ChatCompletionParams {
  model: AiModelConfig;
  messages: ChatMessage[];
  tools?: ToolDefinition[];
  thinkingLevel?: string | null;
  signal?: AbortSignal;
  maxTokens?: number | null;
  onReasoningDelta?: (delta: string, accumulated: string) => void;
}

export type ChatCompletionResult =
  | {
      type: 'text';
      stream: AsyncGenerator<StreamChunk, void, unknown>;
      reasoningContent: string;
      usage: TokenUsage | null;
      citations?: UrlCitation[];
      lateToolCalls?: ToolCall[];
      finishReason?: string | null;
    }
  | {
      type: 'tool_calls';
      toolCalls: ToolCall[];
      assistantMessage: string;
      reasoningContent: string;
      usage: TokenUsage | null;
    };

const TITLE_MAX_DISPLAY_WIDTH = 20; // 等效 10 个汉字宽度（CJK/全角计 2，ASCII 半角计 1）
const PLACEHOLDER_TITLES = new Set(['', 'new chat', 'untitled', '新对话']);
const MAX_CONNECT_ATTEMPTS = 3;

export const READ_URL_TOOL: ToolDefinition = {
  type: 'function',
  function: {
    name: 'read_url',
    description:
      'Fetch and read the text content of a web page. Use this when the user shares a URL, asks to read or summarize a page, or when answering requires the actual content of a specific web page.',
    parameters: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          description: 'The full http/https URL of the page to read',
        },
      },
      required: ['url'],
    },
  },
};

export const WEB_SEARCH_TOOL: ToolDefinition = {
  type: 'function',
  function: {
    name: 'web_search',
    description:
      'Search the web for current, real-time information. Use this when the user asks about recent events, news, weather, stock prices, sports results, or any information that may have changed after your knowledge cutoff.',
    parameters: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'The search query in Chinese or English',
        },
      },
      required: ['query'],
    },
  },
};

export const USE_SKILL_TOOL: ToolDefinition = {
  type: 'function',
  function: {
    name: 'use_skill',
    description:
      "Load the full instructions of an available skill by name. Call this only when the user's request clearly matches a skill's described purpose from the available skills list, then follow the returned instructions.",
    parameters: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'The exact skill name from the available skills list',
        },
      },
      required: ['name'],
    },
  },
};

export const LOAD_MEMORY_TOOL: ToolDefinition = {
  type: 'function',
  function: {
    name: 'load_memory',
    description:
      "Load full details of one or more topic memories by topic ID from the Available Memory Topics list. Call this ONLY when the user's current message directly relates to those listed topics; never load unrelated topics to force cross-topic analogies.",
    parameters: {
      type: 'object',
      properties: {
        topics: {
          type: 'array',
          items: { type: 'string' },
          description: 'One or more exact topic IDs from the Available Memory Topics list',
        },
      },
      required: ['topics'],
    },
  },
};

export function buildSkillCatalogPrompt(
  skills: Array<{ id: string; name: string; description: string }>,
): string {
  const lines = skills.map((s) => `- ${s.id}: ${s.description || s.name}`);
  return [
    '## Available Skills',
    '',
    "When the user's request clearly matches one of the skills below, call the use_skill tool to load its full instructions and follow them.",
    'Invoke only when there is a clear match; do not invoke for unrelated requests; do not repeatedly load the same Skill within a single response.',
    '',
    ...lines,
  ].join('\n');
}

export class ReasoningEffortError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReasoningEffortError';
  }
}

function getApiEndpoint(model: AiModelConfig): string {
  if (model.api_endpoint) return model.api_endpoint;
  throw new Error('自定义 OpenAI 兼容 API 必须填写 API Endpoint');
}

function buildHeaders(model: AiModelConfig): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${model.api_key}`,
  };
}

export function dedupeCitations(citations?: UrlCitation[]): UrlCitation[] {
  if (!citations?.length) return [];
  const seen = new Set<string>();
  const unique: UrlCitation[] = [];
  for (const citation of citations) {
    const url = citation.url.trim();
    if (!url || seen.has(url)) continue;
    seen.add(url);
    unique.push({ ...citation, url });
  }
  return unique;
}

export function appendCitationList(content: string, citations?: UrlCitation[]): string {
  const unique = dedupeCitations(citations);
  if (unique.length === 0) return content;

  const sources = unique.map((citation, index) => {
    const label = citation.title?.trim() || citation.url;
    return `${index + 1}. [${label}](${citation.url})`;
  });

  return `${content.trimEnd()}\n\n来源：\n${sources.join('\n')}`;
}

export function isPlaceholderConversationTitle(title: string | null | undefined): boolean {
  return PLACEHOLDER_TITLES.has((title ?? '').trim().toLowerCase());
}

function stripThinkingTags(raw: string): string {
  return raw
    .replace(/<(think|thought|reasoning)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(think|thought|reasoning)\b[^>]*>[\s\S]*$/gi, '')
    .trim();
}

function extractCompletionText(data: unknown): string {
  const root = data as {
    choices?: Array<{
      message?: { content?: unknown };
      text?: unknown;
    }>;
  } | null;
  const choice = root?.choices?.[0];
  const messageContent = choice?.message?.content;
  if (typeof messageContent === 'string') {
    return stripThinkingTags(messageContent);
  }
  if (Array.isArray(messageContent)) {
    const joined = messageContent
      .filter((part): part is { type?: unknown; text: string } => {
        if (!part || typeof part !== 'object') return false;
        const obj = part as { type?: unknown; text?: unknown };
        const isTextType = obj.type === 'text' || obj.type === 'output_text' || obj.type === undefined;
        return isTextType && typeof obj.text === 'string';
      })
      .map((part) => part.text)
      .join('\n');
    return stripThinkingTags(joined);
  }
  if (typeof choice?.text === 'string') {
    return stripThinkingTags(choice.text);
  }
  return '';
}

function truncateTitleByWidth(text: string, maxUnits = TITLE_MAX_DISPLAY_WIDTH): string {
  const chars = Array.from(text);
  let width = 0;
  let cutIndex = chars.length;

  for (let i = 0; i < chars.length; i++) {
    const code = chars[i].codePointAt(0) ?? 0;
    const w = code <= 0x7f ? 1 : 2;
    if (width + w > maxUnits) {
      cutIndex = i;
      break;
    }
    width += w;
  }

  let out = chars.slice(0, cutIndex).join('');
  if (
    cutIndex < chars.length &&
    /[A-Za-z0-9]/.test(chars[cutIndex - 1] ?? '') &&
    /[A-Za-z0-9]/.test(chars[cutIndex] ?? '')
  ) {
    const lastSpace = out.lastIndexOf(' ');
    if (lastSpace > 0) {
      out = out.slice(0, lastSpace);
    }
  }

  return out.replace(/[。.!！?？,，、;；:：\s-]+$/g, '').trim();
}

export function cleanTitleText(title: string): string | null {
  const firstLine = stripThinkingTags(title)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) return null;

  const cleaned = firstLine
    .replace(/^#{1,6}\s*/, '')
    .replace(/^[-*•]\s+/, '')
    .replace(/^\*\*([\s\S]*)\*\*$/, '$1')
    .replace(/^`([\s\S]*)`$/, '$1')
    .replace(/^(?:对话)?(?:标题|题目)\s*[:：]\s*/i, '')
    .replace(/^["'“‘「『《【(（*`]+|["'”’」』》】)）*`]+$/g, '')
    .replace(/\s+/g, ' ')
    .replace(/[。.!！?？,，、;；:：\s]+$/g, '')
    .trim();

  if (!cleaned || isPlaceholderConversationTitle(cleaned)) return null;
  const truncated = truncateTitleByWidth(cleaned);
  if (!truncated || isPlaceholderConversationTitle(truncated)) return null;
  return truncated;
}

function stripTitleNoise(content: string): string {
  return content
    .replace(/<!--\s*(?:attachments|image-descriptions|skill-context):[\s\S]*?-->/g, ' ')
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

function sanitizeMessageForTitlePrompt(content: string): string {
  return content
    .replace(/<!--\s*(?:attachments|image-descriptions|skill-context):[\s\S]*?-->/g, ' ')
    .replace(/!\[[^\]]*\]\(data:image\/[^)]+\)/g, '[图片]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 500);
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

  const topicPrefix = cleaned.match(/^(.{4,18})[：:]/u)?.[1];
  const firstSentence = cleaned.split(/[。！？!?]/)[0] || cleaned;
  return cleanTitleText(topicPrefix || firstSentence);
}

// ---------------------------------------------------------------------------
// SSE 传输层（纯 Web Fetch + ReadableStream）
// ---------------------------------------------------------------------------

function sleepWithAbort(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException('Aborted', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

async function fetchWithConnectRetry(
  url: string,
  headers: Record<string, string>,
  body: string,
  signal?: AbortSignal,
): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    signal?.throwIfAborted();
    try {
      return await fetch(url, { method: 'POST', headers, body, signal });
    } catch (error) {
      signal?.throwIfAborted();
      if ((error as Error)?.name === 'AbortError') throw error;
      if (attempt >= MAX_CONNECT_ATTEMPTS) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`连接 AI 服务失败（已尝试 ${attempt} 次）：${message}`, { cause: error });
      }
      await sleepWithAbort(250 * 2 ** (attempt - 1), signal);
    }
  }
}

async function* readBodyTextChunks(
  stream: ReadableStream<Uint8Array> | null,
): AsyncGenerator<string, void, unknown> {
  if (!stream) return;
  const reader = stream.getReader();
  const decoder = new TextDecoder('utf-8');
  let finished = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        finished = true;
        break;
      }
      const text = decoder.decode(value, { stream: true });
      if (text) yield text;
    }
    const tail = decoder.decode();
    if (tail) yield tail;
  } finally {
    if (!finished) {
      try {
        await reader.cancel();
      } catch {
        // 忽略 cancel 失败
      }
    }
    reader.releaseLock();
  }
}

interface AccumulatedToolCall {
  id?: string;
  type?: string;
  function?: {
    name?: string;
    arguments?: string;
  };
  extra_content?: Record<string, unknown>;
}

interface SSEAccumulator {
  text: string;
  reasoningContent: string;
  toolCalls: Map<number, AccumulatedToolCall>;
  finishReason: string | null;
  usage: TokenUsage | null;
  citations: UrlCitation[];
  onReasoningDelta?: (delta: string, accumulated: string) => void;
}

interface SSEReaderState {
  iterator: AsyncGenerator<string, void, unknown>;
  buffer: string;
  done: boolean;
}

function createAccumulator(onReasoningDelta?: (delta: string, accumulated: string) => void): SSEAccumulator {
  return {
    text: '',
    reasoningContent: '',
    toolCalls: new Map(),
    finishReason: null,
    usage: null,
    citations: [],
    onReasoningDelta,
  };
}

async function closeReaderState(state: SSEReaderState): Promise<void> {
  try {
    await state.iterator.return(undefined as unknown as void);
  } catch {
    // ignore
  }
}

function parseUsage(usage: Record<string, unknown>): TokenUsage {
  const prompt = Number(usage.prompt_tokens ?? usage.input_tokens ?? 0);
  const completion = Number(usage.completion_tokens ?? usage.output_tokens ?? 0);
  const total = Number(usage.total_tokens ?? prompt + completion);
  return {
    prompt_tokens: Number.isFinite(prompt) ? prompt : 0,
    completion_tokens: Number.isFinite(completion) ? completion : 0,
    total_tokens: Number.isFinite(total) ? total : 0,
  };
}

function normalizeUrlCitation(annotation: unknown): UrlCitation | null {
  if (!annotation || typeof annotation !== 'object') return null;
  const obj = annotation as Record<string, unknown>;
  const source =
    obj.url_citation && typeof obj.url_citation === 'object'
      ? (obj.url_citation as Record<string, unknown>)
      : obj;
  const url = typeof source.url === 'string' ? source.url : '';
  if (!url) return null;

  return {
    url,
    ...(typeof source.title === 'string' ? { title: source.title } : {}),
    ...(typeof source.content === 'string' ? { content: source.content } : {}),
    ...(typeof source.start_index === 'number' ? { start_index: source.start_index } : {}),
    ...(typeof source.end_index === 'number' ? { end_index: source.end_index } : {}),
    ...(typeof source.startIndex === 'number' ? { start_index: source.startIndex } : {}),
    ...(typeof source.endIndex === 'number' ? { end_index: source.endIndex } : {}),
  };
}

function mergeCitationAnnotations(acc: SSEAccumulator, annotations: unknown): void {
  if (!Array.isArray(annotations)) return;
  const next = annotations
    .filter((annotation) => {
      if (!annotation || typeof annotation !== 'object') return false;
      const type = (annotation as { type?: unknown }).type;
      return type === undefined || type === 'url_citation';
    })
    .map(normalizeUrlCitation)
    .filter((citation): citation is UrlCitation => citation !== null);

  if (next.length > 0) {
    acc.citations = dedupeCitations([...acc.citations, ...next]);
  }
}

function collectCitationsFromParsed(acc: SSEAccumulator, parsed: Record<string, unknown>): void {
  const choices = Array.isArray(parsed.choices) ? parsed.choices : [];
  const choice = choices[0] as Record<string, unknown> | undefined;
  const delta = choice?.delta as Record<string, unknown> | undefined;
  const message = choice?.message as Record<string, unknown> | undefined;
  mergeCitationAnnotations(acc, delta?.annotations);
  mergeCitationAnnotations(acc, message?.annotations);
  mergeCitationAnnotations(acc, choice?.annotations);
  mergeCitationAnnotations(acc, parsed.annotations);
}

function mergeDelta(acc: SSEAccumulator, delta: Record<string, unknown>): void {
  if (typeof delta.content === 'string') {
    acc.text += delta.content;
  }

  if (typeof delta.reasoning_content === 'string') {
    acc.reasoningContent += delta.reasoning_content;
    acc.onReasoningDelta?.(delta.reasoning_content, acc.reasoningContent);
  } else if (typeof delta.reasoning === 'string') {
    acc.reasoningContent += delta.reasoning;
    acc.onReasoningDelta?.(delta.reasoning, acc.reasoningContent);
  }

  if (Array.isArray(delta.tool_calls)) {
    for (const rawTc of delta.tool_calls) {
      if (!rawTc || typeof rawTc !== 'object') continue;
      const tc = rawTc as Record<string, unknown>;
      const idx = typeof tc.index === 'number' ? tc.index : 0;
      if (!acc.toolCalls.has(idx)) {
        acc.toolCalls.set(idx, {
          id: typeof tc.id === 'string' ? tc.id : undefined,
          type: typeof tc.type === 'string' ? tc.type : undefined,
          function: {},
        });
      }
      const existing = acc.toolCalls.get(idx)!;
      if (typeof tc.id === 'string' && tc.id) existing.id = tc.id;
      if (typeof tc.type === 'string' && tc.type) existing.type = tc.type;
      if (tc.extra_content && typeof tc.extra_content === 'object') {
        existing.extra_content = tc.extra_content as Record<string, unknown>;
      }
      if (tc.function && typeof tc.function === 'object') {
        const fn = tc.function as Record<string, unknown>;
        if (!existing.function) existing.function = {};
        if (typeof fn.name === 'string' && fn.name) existing.function.name = fn.name;
        if (typeof fn.arguments === 'string' && fn.arguments) {
          existing.function.arguments = (existing.function.arguments || '') + fn.arguments;
        }
      }
    }
  }
}

function applyParsedEvent(acc: SSEAccumulator, parsed: Record<string, unknown>): void {
  if (parsed.error) {
    const err = parsed.error;
    if (typeof err === 'string') {
      throw new Error(`API 流式响应错误: ${err}`);
    }
    const errObj = err as Record<string, unknown>;
    const code = errObj.code != null ? ` (${String(errObj.code)})` : '';
    const message =
      typeof errObj.message === 'string' && errObj.message ? errObj.message : JSON.stringify(err);
    throw new Error(`API 流式响应错误${code}: ${message}`);
  }
  collectCitationsFromParsed(acc, parsed);
  const choices = Array.isArray(parsed.choices) ? parsed.choices : [];
  const choice = choices[0] as Record<string, unknown> | undefined;
  const delta = choice?.delta as Record<string, unknown> | undefined;
  if (typeof choice?.finish_reason === 'string' && choice.finish_reason) {
    acc.finishReason = choice.finish_reason;
  }
  if (delta) mergeDelta(acc, delta);
  if (parsed.usage && typeof parsed.usage === 'object') {
    acc.usage = parseUsage(parsed.usage as Record<string, unknown>);
  }
}

function sseDataOf(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('data:')) return null;
  return trimmed.slice(5).trimStart();
}

async function readNextSSEData(state: SSEReaderState): Promise<string | null> {
  while (true) {
    const newlineIndex = state.buffer.indexOf('\n');
    if (newlineIndex >= 0) {
      const line = state.buffer.slice(0, newlineIndex);
      state.buffer = state.buffer.slice(newlineIndex + 1);
      const data = sseDataOf(line);
      if (data === null) continue;
      return data === '[DONE]' ? null : data;
    }

    if (state.done) {
      const trimmed = state.buffer.trim();
      state.buffer = '';
      const data = sseDataOf(trimmed);
      if (data === null) return null;
      return data === '[DONE]' ? null : data;
    }

    const next = await state.iterator.next();
    if (next.done) {
      state.done = true;
    } else {
      state.buffer += next.value;
    }
  }
}

async function readNextParsedEvent(state: SSEReaderState): Promise<Record<string, unknown> | null> {
  while (true) {
    const data = await readNextSSEData(state);
    if (data === null) return null;
    try {
      const parsed = JSON.parse(data);
      if (parsed && typeof parsed === 'object') {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // 忽略异常片段
    }
  }
}

async function consumeRemainingParsedStream(state: SSEReaderState, acc: SSEAccumulator): Promise<void> {
  while (true) {
    const parsed = await readNextParsedEvent(state);
    if (parsed === null) return;
    applyParsedEvent(acc, parsed);
  }
}

function hasToolCallDelta(parsed: Record<string, unknown>): boolean {
  const choices = Array.isArray(parsed.choices) ? parsed.choices : [];
  const choice = choices[0] as Record<string, unknown> | undefined;
  const delta = choice?.delta as Record<string, unknown> | undefined;
  return Array.isArray(delta?.tool_calls) && delta.tool_calls.length > 0;
}

function textDeltaFromParsed(parsed: Record<string, unknown>): string | null {
  const choices = Array.isArray(parsed.choices) ? parsed.choices : [];
  const choice = choices[0] as Record<string, unknown> | undefined;
  const delta = choice?.delta as Record<string, unknown> | undefined;
  return typeof delta?.content === 'string' ? delta.content : null;
}

function accumulatorToToolCalls(acc: SSEAccumulator): ToolCall[] {
  const calls: ToolCall[] = [];
  const indices = Array.from(acc.toolCalls.keys()).sort((a, b) => a - b);
  for (const idx of indices) {
    const tc = acc.toolCalls.get(idx)!;
    const fn = tc.function ?? {};
    calls.push({
      id: tc.id || `call_${idx}`,
      type: 'function',
      function: {
        name: fn.name || '',
        arguments: fn.arguments || '',
      },
      ...(tc.extra_content ? { extra_content: tc.extra_content } : {}),
    });
  }
  return calls;
}

function buildRequestBody(
  model: AiModelConfig,
  messages: ChatMessage[],
  tools?: ToolDefinition[],
  thinkingLevel?: string | null,
  maxTokens?: number | null,
): Record<string, unknown> {
  const thinkingEnabled = thinkingLevel != null;
  const resolvedMaxTokens = maxTokens === null ? null : maxTokens ?? model.max_tokens;
  const body: Record<string, unknown> = {
    model: model.model_id,
    messages,
    stream: true,
    temperature: thinkingEnabled ? 1.0 : model.temperature,
    top_p: thinkingEnabled ? 1.0 : model.top_p,
    stream_options: { include_usage: true },
  };
  if (resolvedMaxTokens !== null && resolvedMaxTokens !== undefined) {
    body.max_tokens = resolvedMaxTokens;
  }
  if (thinkingEnabled) {
    body.reasoning_effort = thinkingLevel.toLowerCase();
  }
  if (tools && tools.length > 0) {
    body.tools = tools;
    body.tool_choice = 'auto';
  }
  return body;
}

async function* continueTextStream(
  state: SSEReaderState,
  acc: SSEAccumulator,
  result: Extract<ChatCompletionResult, { type: 'text' }>,
  firstDelta: string | null,
): AsyncGenerator<StreamChunk, void, unknown> {
  try {
    if (firstDelta !== null) {
      yield { delta: firstDelta, accumulated: acc.text };
    }

    let mixedToolCalls = false;
    while (true) {
      const parsed = await readNextParsedEvent(state);
      if (parsed === null) return;

      if (hasToolCallDelta(parsed)) {
        mixedToolCalls = true;
      }

      applyParsedEvent(acc, parsed);
      result.reasoningContent = acc.reasoningContent;
      result.usage = acc.usage;
      result.citations = acc.citations;
      result.finishReason = acc.finishReason;

      if (mixedToolCalls) continue;

      const delta = textDeltaFromParsed(parsed);
      if (delta !== null) {
        yield { delta, accumulated: acc.text };
      }
      if (parsed.usage) {
        const chunk: StreamChunk = { delta: '', accumulated: acc.text, usage: acc.usage ?? undefined };
        if (acc.citations.length > 0) {
          chunk.citations = acc.citations;
        }
        yield chunk;
      }
    }
  } finally {
    result.reasoningContent = acc.reasoningContent;
    result.usage = acc.usage;
    result.citations = acc.citations;
    result.finishReason = acc.finishReason;
    if (acc.toolCalls.size > 0) {
      result.lateToolCalls = accumulatorToToolCalls(acc);
    }
    await closeReaderState(state);
  }
}

export async function chatCompletion(params: ChatCompletionParams): Promise<ChatCompletionResult> {
  const { model, messages, tools, thinkingLevel, signal, maxTokens, onReasoningDelta } = params;
  const endpoint = getApiEndpoint(model);
  const url = `${endpoint.replace(/\/$/, '')}/chat/completions`;
  const headers = buildHeaders(model);
  const body = buildRequestBody(model, messages, tools, thinkingLevel, maxTokens);

  const response = await fetchWithConnectRetry(url, headers, JSON.stringify(body), signal);
  if (!response.ok) {
    let errorText = '';
    try {
      errorText = await response.text();
      const errorJson = JSON.parse(errorText) as { error?: { message?: string } };
      errorText = errorJson.error?.message || JSON.stringify(errorJson);
    } catch {
      // 保留原始文本
    }
    const detail = errorText || response.statusText;
    if (response.status === 400 && /reasoning|effort/i.test(detail)) {
      throw new ReasoningEffortError(`模型 ${model.model_id} 不支持当前思考强度: ${detail}`);
    }
    throw new Error(`API 请求失败 (${response.status}): ${detail}`);
  }

  const state: SSEReaderState = {
    iterator: readBodyTextChunks(response.body),
    buffer: '',
    done: false,
  };
  const acc = createAccumulator(onReasoningDelta);

  try {
    while (true) {
      const parsed = await readNextParsedEvent(state);
      if (parsed === null) {
        await closeReaderState(state);
        return {
          type: 'text',
          stream: (async function* () {
            if (acc.usage) {
              yield { delta: '', accumulated: acc.text, usage: acc.usage };
            }
          })(),
          reasoningContent: acc.reasoningContent,
          usage: acc.usage,
          citations: acc.citations,
          finishReason: acc.finishReason,
        };
      }

      applyParsedEvent(acc, parsed);

      if (hasToolCallDelta(parsed) || acc.finishReason === 'tool_calls' || acc.toolCalls.size > 0) {
        await consumeRemainingParsedStream(state, acc);
        await closeReaderState(state);
        const toolCalls = accumulatorToToolCalls(acc);
        if (toolCalls.length > 0) {
          return {
            type: 'tool_calls',
            toolCalls,
            assistantMessage: acc.text,
            reasoningContent: acc.reasoningContent,
            usage: acc.usage,
          };
        }
      }

      const firstDelta = textDeltaFromParsed(parsed);
      if (firstDelta) {
        const result: Extract<ChatCompletionResult, { type: 'text' }> = {
          type: 'text',
          stream: undefined as unknown as AsyncGenerator<StreamChunk, void, unknown>,
          reasoningContent: acc.reasoningContent,
          usage: acc.usage,
          citations: acc.citations,
        };
        result.stream = continueTextStream(state, acc, result, firstDelta);
        return result;
      }
    }
  } catch (error) {
    await closeReaderState(state);
    throw error;
  }
}

export async function fetchModelThinkingEfforts(model: AiModelConfig): Promise<ThinkingEfforts | null> {
  const endpoint = getApiEndpoint(model).replace(/\/$/, '');
  const response = await fetch(`${endpoint}/models`, {
    headers: model.api_key ? { Authorization: `Bearer ${model.api_key}` } : undefined,
  });
  if (!response.ok) {
    throw new Error(`获取模型列表失败 (${response.status}): ${response.statusText}`);
  }
  const json = (await response.json()) as { data?: Array<Record<string, unknown>> };
  const entry = Array.isArray(json?.data) ? json.data.find((m) => m?.id === model.model_id) : null;
  if (!entry) return null;

  const reasoning = entry.reasoning as { supported_efforts?: unknown; default_effort?: unknown } | undefined;
  const efforts = Array.isArray(reasoning?.supported_efforts)
    ? reasoning.supported_efforts.filter((e): e is string => typeof e === 'string' && e.length > 0)
    : [];
  return {
    efforts,
    defaultEffort: typeof reasoning?.default_effort === 'string' ? reasoning.default_effort : null,
  };
}

export async function generateConversationTitle(
  messages: { role: string; content: string }[],
  titleModel: AiModelConfig,
): Promise<string | null> {
  const endpoint = getApiEndpoint(titleModel);
  const url = `${endpoint.replace(/\/$/, '')}/chat/completions`;
  const headers = buildHeaders(titleModel);

  const promptMessages: ChatMessage[] = [
    {
      role: 'system',
      content:
        '你是一个对话标题生成助手。请根据对话内容生成一个简洁的中文标题，严格控制在 10 个汉字以内。只输出标题本身，不要加引号、书名号或句末标点，不要输出任何解释。',
    },
    ...messages
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .slice(-6)
      .map((m) => ({
        role: m.role as 'user' | 'assistant',
        content: sanitizeMessageForTitlePrompt(m.content),
      })),
    {
      role: 'user',
      content: '请为以上对话生成一个简洁的中文标题（10 个汉字以内）：',
    },
  ];

  // 不传过小的 max_tokens 与严格温度参数，避免思考模型在推理阶段耗尽预算或 400 拒绝采样参数。
  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: titleModel.model_id,
      messages: promptMessages,
      stream: false,
    }),
  });

  if (!response.ok) {
    const err = await response.text().catch(() => response.statusText);
    throw new Error(`API 请求失败 (${response.status}): ${err}`);
  }

  const data = await response.json();
  return cleanTitleText(extractCompletionText(data));
}

const THINKING_SUMMARY_MAX_LENGTH = 24;
const GENERIC_THINKING_HEADERS = new Set([
  'thinking',
  'thought',
  'thoughts',
  'thinking process',
  'reasoning',
  'analysis',
  'plan',
  'steps',
  '思考',
  '思考中',
  '正在思考',
  '正在思考中',
  '已思考',
  '思考过程',
  '分析过程',
  '推理过程',
  '步骤',
]);

const TOOL_LOG_LINE_REGEX = /^>\s*\*\*(搜索网页|读取网页|加载技能|检索记忆|调用工具)\*\*(?:[：:]\s*(.+))?$/;

export function cleanThinkingSummary(raw: string): string | null {
  const firstLine = stripThinkingTags(raw)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) return null;

  const cleaned = firstLine
    .replace(/^(?:思考过程|思考内容|思考摘要|思考总结|思考概括|总结|摘要|概括|描述|标题)\s*[:：]\s*/i, '')
    .replace(/^[-*•\d.、\s]+/, '')
    .replace(/^["'“‘「『《（(]+|["'”’」』》）)]+$/g, '')
    .replace(/\s+/g, ' ')
    .replace(/[。.!！?？,，、;；:：\s]+$/g, '')
    .trim();

  if (!cleaned || GENERIC_THINKING_HEADERS.has(cleaned.toLowerCase())) return null;
  const chars = Array.from(cleaned);
  return chars.slice(0, THINKING_SUMMARY_MAX_LENGTH).join('') || null;
}

function truncateChars(text: string, maxLen: number): string {
  const chars = Array.from(text.trim());
  if (chars.length <= maxLen) return chars.join('');
  return `${chars.slice(0, maxLen).join('')}…`;
}

export function extractFallbackThinkingSummary(reasoning: string): string | null {
  const trimmed = reasoning.trim();
  if (!trimmed) return null;

  const lines = trimmed.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const headings: string[] = [];
  const seenHeadings = new Set<string>();
  const toolEntries: Array<{ action: string; detail: string }> = [];
  const proseLines: string[] = [];

  for (const line of lines) {
    const toolMatch = line.match(TOOL_LOG_LINE_REGEX);
    if (toolMatch) {
      toolEntries.push({
        action: toolMatch[1],
        detail: (toolMatch[2] ?? '').replace(/^`|`$/g, '').trim(),
      });
      continue;
    }

    const mdHeading = line.match(/^#{1,4}\s+(.+)$/);
    const boldHeading = line.match(
      /^(?:(?:\d+[.、)\s]+|[一二三四五六七八九十]+[、.．]\s*))?\*\*([^*\n]{2,32})\*\*[：:]?$/,
    );
    const rawHeading = mdHeading?.[1] ?? boldHeading?.[1] ?? null;

    if (rawHeading) {
      const normalized = rawHeading
        .replace(/^(?:step\s*\d+[:：.\s-]+|\d+[.、)\s]+|[一二三四五六七八九十]+[、.．]\s*)/i, '')
        .replace(/[*_`]+/g, '')
        .replace(/[：:。.!！?？,，、\s]+$/g, '')
        .trim();
      const key = normalized.toLowerCase();
      if (
        normalized.length >= 2 &&
        Array.from(normalized).length <= 22 &&
        !GENERIC_THINKING_HEADERS.has(key) &&
        !seenHeadings.has(key)
      ) {
        seenHeadings.add(key);
        headings.push(normalized);
      }
      continue;
    }

    proseLines.push(line);
  }

  if (headings.length >= 2) {
    const [first, second] = headings;
    const hasCjk = /[\u3400-\u9fff]/.test(first + second);
    const sep = hasCjk ? '和' : ' & ';
    const combined = `${first}${sep}${second}`;
    if (Array.from(combined).length <= (hasCjk ? 20 : 32)) {
      return combined;
    }
    return truncateChars(first, 20);
  }

  if (headings.length === 1) {
    return truncateChars(headings[0], 20);
  }

  for (const rawLine of proseLines) {
    const plain = rawLine
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/[`*_~>#]/g, ' ')
      .replace(/^[-•\d.、)\s]+/, '')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(
        /^(?:好的[，,。]?\s*|嗯[，,。]?\s*|首先[，,]?\s*|让我(?:们)?(?:先)?|我需要(?:先)?|用户(?:想|希望|要求|问(?:的是)?|询问|需要)|这个问题|先(?:来)?看看|接下来)/,
        '',
      )
      .replace(
        /^(?:okay,?\s*|let'?s\s+|let\s+me\s+|i\s+need\s+to\s+|first,?\s*|the\s+user\s+(?:is\s+asking|wants|asks)\s+(?:about\s+|to\s+)?)/i,
        '',
      )
      .trim();

    const firstClause = (plain.split(/[。！？!?；;]/)[0] || '').trim();
    const cleaned = cleanThinkingSummary(firstClause);
    if (cleaned && Array.from(cleaned).length >= 4) {
      return truncateChars(cleaned, 20);
    }
  }

  if (toolEntries.length > 0) {
    const actions = Array.from(new Set(toolEntries.map((t) => t.action)));
    if (actions.length === 1) {
      const first = toolEntries[0];
      if (first.action === '搜索网页') {
        return first.detail ? `检索「${truncateChars(first.detail, 12)}」` : '搜索网页并整理结果';
      }
      if (first.action === '读取网页') return '读取网页内容并梳理';
      if (first.action === '加载技能') {
        return first.detail ? `加载「${truncateChars(first.detail, 12)}」技能` : '加载技能并分析';
      }
      if (first.action === '检索记忆') return '检索相关记忆并整理';
      return '调用工具并整理结果';
    }
    if (actions.includes('搜索网页') && actions.includes('读取网页')) {
      return '搜索并读取网页资料';
    }
    return `${actions.slice(0, 2).join('与')}并整理`;
  }

  return '已完成思考分析';
}

export async function generateThinkingSummary(
  reasoning: string,
  summaryModel: AiModelConfig,
): Promise<string | null> {
  const trimmed = reasoning.trim();
  if (!trimmed) return null;

  const snippet =
    trimmed.length > 3200
      ? `${trimmed.slice(0, 2000)}\n...\n${trimmed.slice(-1000)}`
      : trimmed;

  const endpoint = getApiEndpoint(summaryModel);
  const url = `${endpoint.replace(/\/$/, '')}/chat/completions`;
  const headers = buildHeaders(summaryModel);

  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: summaryModel.model_id,
      messages: [
        {
          role: 'system',
          content:
            '你是一个思考过程概括助手。请根据给定的思考与工具调用记录，提炼出一句极简的中文短语描述（6到16个字，例如「方案分析和成本概览」「检索最新文档并对比实现」「排查报错原因与修复路径」）。只输出这一行概括短语，不要加引号、书名号、句号或任何前缀解释。',
        },
        {
          role: 'user',
          content: `请用一句极简短语概括以下思考与检索过程：\n\n${snippet}`,
        },
      ],
      stream: false,
    }),
  });

  if (!response.ok) {
    const err = await response.text().catch(() => response.statusText);
    throw new Error(`API 请求失败 (${response.status}): ${err}`);
  }

  const data = await response.json();
  return cleanThinkingSummary(extractCompletionText(data));
}

export async function describeImage(
  imageDataUrl: string,
  visionModel: AiModelConfig,
): Promise<string | null> {
  const endpoint = getApiEndpoint(visionModel);
  const url = `${endpoint.replace(/\/$/, '')}/chat/completions`;
  const headers = buildHeaders(visionModel);

  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: visionModel.model_id,
      messages: [
        {
          role: 'user',
          content: [
            {
              type: 'text',
              text: '请详细描述这张图片的内容。包括图片中的文字、场景、人物、物体等关键信息。用中文回复。',
            },
            { type: 'image_url', image_url: { url: imageDataUrl } },
          ],
        },
      ],
      stream: false,
      temperature: 0.3,
      max_tokens: 4096,
    }),
  });

  if (!response.ok) {
    const err = await response.text().catch(() => response.statusText);
    throw new Error(`图片描述 API 请求失败 (${response.status}): ${err}`);
  }

  const data = await response.json();
  return extractCompletionText(data) || null;
}

export async function completeMemoryPrompt(
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
  memoryModel: AiModelConfig,
): Promise<string> {
  const endpoint = getApiEndpoint(memoryModel);
  const url = `${endpoint.replace(/\/$/, '')}/chat/completions`;
  const headers = buildHeaders(memoryModel);

  const body: Record<string, unknown> = {
    model: memoryModel.model_id,
    messages,
    stream: false,
    temperature: Math.min(memoryModel.temperature, 0.3),
    top_p: memoryModel.top_p,
  };
  if (memoryModel.max_tokens !== null && memoryModel.max_tokens > 0) {
    body.max_tokens = memoryModel.max_tokens;
  }

  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const err = await response.text().catch(() => response.statusText);
    throw new Error(`记忆模型请求失败 (${response.status}): ${err}`);
  }

  const data = await response.json();
  return extractCompletionText(data);
}
