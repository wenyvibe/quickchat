// =============================================================================
// AI Service
// =============================================================================
// SSE, tool_calls, title generation, image description, thinking level fetch
// chat loop in chat.ts
// =============================================================================

import { openSseStream } from './sse-transport.js';

// ---------------------------------------------------------------------------
// TYPES
// ---------------------------------------------------------------------------

export interface AiModelConfig {
  provider: string;
  model_id: string;
  api_key: string;
  api_endpoint: string | null;
  temperature: number;
  max_tokens: number | null;
  top_p: number;
}

export interface ThinkingEfforts {
  efforts: string[];
  defaultEffort: string | null;
}

// ---------------------------------------------------------------------------
// Constant
// ---------------------------------------------------------------------------

const TITLE_MAX_DISPLAY_WIDTH = 20; // 等效 10 个汉字宽度（CJK/全角计 2，ASCII 半角计 1）
const PLACEHOLDER_TITLES = new Set(['', 'new chat', 'untitled', '新对话']);


// ---------------------------------------------------------------------------
// TYPES
// ---------------------------------------------------------------------------

export interface StreamChunk {
  delta: string;
  accumulated: string;
  citations?: UrlCitation[];
  usage?: {
    prompt_tokens: number;
    completion_tokens: number;
    total_tokens: number;
  };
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
    arguments: string; // JSON string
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

export type ChatCompletionResult =
  | { type: 'text'; stream: AsyncGenerator<StreamChunk, void, unknown>; reasoningContent: string; usage: TokenUsage | null; citations?: UrlCitation[]; lateToolCalls?: ToolCall[]; finishReason?: string | null }
  | { type: 'tool_calls'; toolCalls: ToolCall[]; assistantMessage: string; reasoningContent: string; usage: TokenUsage | null };

// ---------------------------------------------------------------------------
// Built-in tools
// ---------------------------------------------------------------------------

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
      'Load the full instructions of an available skill by name. Call this only when the user\'s request clearly matches a skill\'s described purpose from the available skills list, then follow the returned instructions.',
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
      'Load full details of one or more topic memories by topic ID from the Available Memory Topics list. Call this ONLY when the user\'s current message directly relates to those listed topics; never load unrelated topics to force cross-topic analogies.',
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

export function buildSkillCatalogPrompt(skills: Array<{ id: string; name: string; description: string }>): string {
  const lines = skills.map(s => `- ${s.id}: ${s.description || s.name}`);
  return [
    '## Available Skills',
    '',
    'When the user\'s request clearly matches one of the skills below, call the use_skill tool to load its full instructions and follow them.',
    'Invoke only when there is a clear match; do not invoke for unrelated requests; do not repeatedly load the same Skill within a single response.',
    '',
    ...lines,
  ].join('\n');
}

// ---------------------------------------------------------------------------
// Tool function
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Thinking level
// ---------------------------------------------------------------------------

export class ReasoningEffortError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ReasoningEffortError';
  }
}

export function isOpenRouterModel(model: Pick<AiModelConfig, 'api_endpoint'>): boolean {
  return (model.api_endpoint ?? '').includes('openrouter.ai');
}

export function thinkingEffortsKey(model: Pick<AiModelConfig, 'provider' | 'model_id'>): string {
  return `${model.provider}:${model.model_id}`;
}

// TODO: adjust to deepseek and openrouter api
export async function fetchModelThinkingEfforts(model: AiModelConfig): Promise<ThinkingEfforts | null> {
  const response = await fetch(model.api_endpoint + '/models');
  if (!response.ok) {
    throw new Error(`获取模型列表失败 (${response.status}): ${response.statusText}`);
  }

  const json = await response.json() as any;
  const entry = Array.isArray(json?.data) ? json.data.find((m: any) => m?.id === model.model_id) : null;
  if (!entry) return null;

  const reasoning = entry.reasoning;
  const efforts = Array.isArray(reasoning?.supported_efforts)
    ? reasoning.supported_efforts.filter((e: unknown): e is string => typeof e === 'string' && e.length > 0)
    : [];
  return {
    efforts,
    defaultEffort: typeof reasoning?.default_effort === 'string' ? reasoning.default_effort : null,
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

function extractCompletionText(data: any): string {
  const choice = data?.choices?.[0];
  const messageContent = choice?.message?.content;
  if (typeof messageContent === 'string') {
    return stripThinkingTags(messageContent);
  }
  if (Array.isArray(messageContent)) {
    const joined = messageContent
      .filter(
        (part: any) =>
          part &&
          typeof part === 'object' &&
          (part.type === 'text' || part.type === 'output_text' || part.type === undefined) &&
          typeof part.text === 'string',
      )
      .map((part: any) => part.text)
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
  messages: { role: string; content: string }[]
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

function buildRequestBody(
  model: AiModelConfig,
  messages: ChatMessage[],
  tools?: ToolDefinition[],
  thinkingLevel?: string | null,
  maxTokens?: number | null
): unknown {
  const thinkingEnabled = thinkingLevel != null;
  const body: Record<string, unknown> = {
    model: model.model_id,
    messages,
    stream: true,
    temperature: thinkingEnabled ? 1.0 : model.temperature,
    max_tokens: (maxTokens === null ? null : maxTokens ?? model.max_tokens) ?? undefined,
    top_p: thinkingEnabled ? 1.0 : model.top_p,
    stream_options: { include_usage: true },
  };

  if (thinkingEnabled) {
    body.reasoning_effort = thinkingLevel.toLowerCase();
  }

  if (tools && tools.length > 0) {
    body.tools = tools;
    body.tool_choice = 'auto';
  }

  return body;
}

// ---------------------------------------------------------------------------
// SSE
// ---------------------------------------------------------------------------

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
  /** 思考增量透传回调：挂到累加器上，所有读流路径（首个分片前的等待循环、
   *  continueTextStream、tool_calls 的收尾消费）都经 mergeDelta 统一触发 */
  onReasoningDelta?: (delta: string, accumulated: string) => void;
}

function createAccumulator(onReasoningDelta?: (delta: string, accumulated: string) => void): SSEAccumulator {
  return { text: '', reasoningContent: '', toolCalls: new Map(), finishReason: null, usage: null, citations: [], onReasoningDelta };
}

interface SSEReaderState {
  /** 传输层文本分片迭代器（统一走 fetch 流，见 sse-transport.ts）。
   *  分片已是完整 UTF-8 文本（多字节跨块边界在传输层处理），可能含不完整行。 */
  iterator: AsyncGenerator<string, void, unknown>;
  buffer: string;
  done: boolean;
}

function createReaderState(chunks: AsyncGenerator<string, void, unknown>): SSEReaderState {
  return {
    iterator: chunks,
    buffer: '',
    done: false,
  };
}

/** 关闭传输层迭代器（触发其 finally：取消下载 / 释放 fetch reader） */
async function closeReaderState(state: SSEReaderState): Promise<void> {
  try {
    await state.iterator.return(undefined as unknown as void);
  } catch {
    // 传输层已关闭时 return() 可能拒绝，忽略
  }
}

function parseUsage(usage: any): TokenUsage {
  return {
    prompt_tokens: usage.prompt_tokens ?? usage.input_tokens ?? 0,
    completion_tokens: usage.completion_tokens ?? usage.output_tokens ?? 0,
    total_tokens: usage.total_tokens ?? 0,
  };
}

function normalizeUrlCitation(annotation: any): UrlCitation | null {
  if (!annotation || typeof annotation !== 'object') return null;
  const source = annotation.url_citation && typeof annotation.url_citation === 'object'
    ? annotation.url_citation
    : annotation;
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

function collectCitationsFromParsed(acc: SSEAccumulator, parsed: any): void {
  const choice = parsed.choices?.[0];
  mergeCitationAnnotations(acc, choice?.delta?.annotations);
  mergeCitationAnnotations(acc, choice?.message?.annotations);
  mergeCitationAnnotations(acc, choice?.annotations);
  mergeCitationAnnotations(acc, parsed.annotations);
}

function mergeDelta(acc: SSEAccumulator, delta: any): void {
  if (typeof delta.content === 'string') {
    acc.text += delta.content;
  }

  if (typeof delta.reasoning_content === 'string') {
    acc.reasoningContent += delta.reasoning_content;
    acc.onReasoningDelta?.(delta.reasoning_content, acc.reasoningContent);
  } else if (typeof delta.reasoning === 'string') {
    // 部分服务端归一化的思考分片使用 delta.reasoning 字段
    acc.reasoningContent += delta.reasoning;
    acc.onReasoningDelta?.(delta.reasoning, acc.reasoningContent);
  }

  if (delta.tool_calls && Array.isArray(delta.tool_calls)) {
    for (const tc of delta.tool_calls) {
      const idx = tc.index ?? 0;
      if (!acc.toolCalls.has(idx)) {
        acc.toolCalls.set(idx, { id: tc.id, type: tc.type, function: {} });
      }
      const existing = acc.toolCalls.get(idx)!;
      if (tc.id) existing.id = tc.id;
      if (tc.type) existing.type = tc.type;
      if (tc.extra_content && typeof tc.extra_content === 'object') {
        existing.extra_content = tc.extra_content;
      }
      if (tc.function) {
        if (!existing.function) existing.function = {};
        if (tc.function.name) existing.function.name = tc.function.name;
        if (tc.function.arguments) {
          existing.function.arguments = (existing.function.arguments || '') + tc.function.arguments;
        }
      }
    }
  }
}

function applyParsedEvent(acc: SSEAccumulator, parsed: any): void {
  // 部分服务端（如 OpenRouter）会在流内下发错误事件（如上游 500）；若静默忽略，
  // 用户只会看到误导性的"模型返回了空内容"而不是真实原因
  if (parsed && typeof parsed === 'object' && parsed.error) {
    const err = parsed.error;
    if (typeof err === 'string') {
      throw new Error(`API 流式响应错误: ${err}`);
    }
    const code = err?.code != null ? ` (${err.code})` : '';
    const message = typeof err?.message === 'string' && err.message ? err.message : JSON.stringify(err);
    throw new Error(`API 流式响应错误${code}: ${message}`);
  }
  collectCitationsFromParsed(acc, parsed);
  const delta = parsed.choices?.[0]?.delta;
  const finishReason = parsed.choices?.[0]?.finish_reason;
  if (finishReason) acc.finishReason = finishReason;
  if (delta) mergeDelta(acc, delta);
  if (parsed.usage) {
    acc.usage = parseUsage(parsed.usage);
  }
}

// SSE 规范允许 "data:" 与载荷之间没有空格；只认 "data: " 会静默丢弃整行事件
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

async function readNextParsedEvent(state: SSEReaderState): Promise<any | null> {
  while (true) {
    const data = await readNextSSEData(state);
    if (data === null) return null;
    try {
      return JSON.parse(data);
    } catch {
      // ignore malformed SSE payloads and continue reading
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

function hasToolCallDelta(parsed: any): boolean {
  const toolCalls = parsed.choices?.[0]?.delta?.tool_calls;
  return Array.isArray(toolCalls) && toolCalls.length > 0;
}

function textDeltaFromParsed(parsed: any): string | null {
  const delta = parsed.choices?.[0]?.delta?.content;
  return typeof delta === 'string' ? delta : null;
}

function accumulatorToToolCalls(acc: SSEAccumulator): ToolCall[] {
  const calls: ToolCall[] = [];
  const indices = Array.from(acc.toolCalls.keys()).sort((a, b) => a - b);
  for (const idx of indices) {
    const tc = acc.toolCalls.get(idx)!;
    const fn = tc.function ?? {};
    calls.push({
      id: tc.id || `call_${idx}`,
      type: (tc.type as 'function') || 'function',
      function: {
        name: fn.name || '',
        arguments: fn.arguments || '',
      },
      ...(tc.extra_content ? { extra_content: tc.extra_content } : {}),
    });
  }
  return calls;
}

// ---------------------------------------------------------------------------
// 对外暴露的文本流式生成器（用于第二轮无 tool 的回复）
// ---------------------------------------------------------------------------

async function* continueTextStream(
  state: SSEReaderState,
  acc: SSEAccumulator,
  result: Extract<ChatCompletionResult, { type: 'text' }>,
  firstDelta: string | null
): AsyncGenerator<StreamChunk, void, unknown> {
  try {
    if (firstDelta !== null) {
      yield { delta: firstDelta, accumulated: acc.text };
    }

    // 混合响应：正文开始后又出现 tool_calls（GLM 等思考模型先输出一段前言再调工具，
    // OpenAI 规范允许 content 与 tool_calls 并存）。此时停止产出文本增量，
    // 继续累积事件；流结束后经 result.lateToolCalls 交给调用方续跑工具循环。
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

// ---------------------------------------------------------------------------
// 主入口：带 tool calling 的对话
// ---------------------------------------------------------------------------

export async function chatCompletion(params: ChatCompletionParams): Promise<ChatCompletionResult> {
  const { model, messages, tools, thinkingLevel, signal, maxTokens, onReasoningDelta } = params;

  const endpoint = getApiEndpoint(model);
  const url = `${endpoint.replace(/\/$/, '')}/chat/completions`;
  const headers = buildHeaders(model);
  const body = buildRequestBody(model, messages, tools, thinkingLevel, maxTokens);

  const stream = await openSseStream(url, headers, JSON.stringify(body), signal);

  if (!stream.ok) {
    let errorText = '';
    try {
      errorText = await stream.readAllText();
      const errorJson = JSON.parse(errorText);
      errorText = errorJson.error?.message || JSON.stringify(errorJson);
    } catch {
      // 非法 JSON：readAllText 已给出原始文本，保持 errorText 不变
    }
    const detail = errorText || stream.statusText;
    // 服务端拒绝不支持的思考档位时返回 400，错误信息会点名 reasoning/effort；
    // 单独识别出来，调用方据此提示用户重新选择
    if (stream.status === 400 && /reasoning|effort/i.test(detail)) {
      throw new ReasoningEffortError(`模型 ${model.model_id} 不支持当前思考强度: ${detail}`);
    }
    throw new Error(`API 请求失败 (${stream.status}): ${detail}`);
  }

  const state = createReaderState(stream.chunks());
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
      // 只有非空正文分片才提交文本分支：思考模型的 reasoning 总是先于 content /
      // tool_calls 到达，若凭 reasoning 就提交，随后的 tool_calls 会被 continueTextStream
      // 当成"文本后又触发工具"的混合响应；而搜索引用的引用分片 content
      // 为空字符串，若据其提交，随后的 tool_calls 会全部挂进 lateToolCalls 被调用方丢弃，
      // 最终误报"返回了空内容"。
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

// ---------------------------------------------------------------------------
// Title generation
// ---------------------------------------------------------------------------

export async function generateConversationTitle(
  messages: { role: string; content: string }[],
  titleModel: AiModelConfig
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

  // 不传过小的 max_tokens 与严格温度参数：思考模型（DeepSeek-R1/Gemini 3/GLM/o3 等）
  // 会先输出内部推理，小 max_tokens 会把预算耗尽在思考阶段导致 content 为空，
  // 低 temperature 或 temperature+top_p 组合也会被部分推理模型直接 400 拒绝。
  const body = {
    model: titleModel.model_id,
    messages: promptMessages,
    stream: false,
  };

  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    let errorText = '';
    try {
      const errorJson = await response.json() as any;
      errorText = errorJson.error?.message || JSON.stringify(errorJson);
    } catch {
      errorText = await response.text();
    }
    throw new Error(`API 请求失败 (${response.status}): ${errorText || response.statusText}`);
  }

  const data = await response.json() as any;
  return cleanTitleText(extractCompletionText(data));
}

// ---------------------------------------------------------------------------
// Thinking summary generation（思考内容一行描述 + 本地兜底）
// ---------------------------------------------------------------------------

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
    const boldHeading = line.match(/^(?:(?:\d+[.、)\s]+|[一二三四五六七八九十]+[、.．]\s*))?\*\*([^*\n]{2,32})\*\*[：:]?$/);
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
      .replace(/^(?:好的[，,。]?\s*|嗯[，,。]?\s*|首先[，,]?\s*|让我(?:们)?(?:先)?|我需要(?:先)?|用户(?:想|希望|要求|问(?:的是)?|询问|需要)|这个问题|先(?:来)?看看|接下来)/, '')
      .replace(/^(?:okay,?\s*|let'?s\s+|let\s+me\s+|i\s+need\s+to\s+|first,?\s*|the\s+user\s+(?:is\s+asking|wants|asks)\s+(?:about\s+|to\s+)?)/i, '')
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
  summaryModel: AiModelConfig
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

  const promptMessages: ChatMessage[] = [
    {
      role: 'system',
      content:
        '你是一个思考过程概括助手。请根据给定的思考与工具调用记录，提炼出一句极简的中文短语描述（6到16个字，例如「方案分析和成本概览」「检索最新文档并对比实现」「排查报错原因与修复路径」）。只输出这一行概括短语，不要加引号、书名号、句号或任何前缀解释。',
    },
    {
      role: 'user',
      content: `请用一句极简短语概括以下思考与检索过程：\n\n${snippet}`,
    },
  ];

  const body = {
    model: summaryModel.model_id,
    messages: promptMessages,
    stream: false,
  };

  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    let errorText = '';
    try {
      const errorJson = await response.json() as any;
      errorText = errorJson.error?.message || JSON.stringify(errorJson);
    } catch {
      errorText = await response.text();
    }
    throw new Error(`API 请求失败 (${response.status}): ${errorText || response.statusText}`);
  }

  const data = await response.json() as any;
  return cleanThinkingSummary(extractCompletionText(data));
}

// ---------------------------------------------------------------------------
// Image description
// ---------------------------------------------------------------------------

export async function describeImage(
  imageDataUrl: string,
  visionModel: AiModelConfig
): Promise<string | null> {
  const endpoint = getApiEndpoint(visionModel);
  const url = `${endpoint.replace(/\/$/, '')}/chat/completions`;
  const headers = buildHeaders(visionModel);

  const messages: ChatMessage[] = [
    {
      role: 'user',
      content: [
        { type: 'text', text: '请详细描述这张图片的内容。包括图片中的文字、场景、人物、物体等关键信息。用中文回复。' },
        { type: 'image_url', image_url: { url: imageDataUrl } },
      ],
    },
  ];

  const body = {
    model: visionModel.model_id,
    messages,
    stream: false,
    temperature: 0.3,
    max_tokens: 10240,
  };

  const response = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    let errorText = '';
    try {
      const errorJson = await response.json() as any;
      errorText = errorJson.error?.message || JSON.stringify(errorJson);
    } catch {
      errorText = await response.text();
    }
    throw new Error(`图片描述 API 请求失败 (${response.status}): ${errorText || response.statusText}`);
  }

  const data = await response.json() as any;
  return extractCompletionText(data) || null;
}

// ---------------------------------------------------------------------------
// Memory background completion（提取 / 合并 / 压缩）
// ---------------------------------------------------------------------------

export async function completeMemoryPrompt(
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>,
  memoryModel: AiModelConfig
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
    let errorText = '';
    try {
      const errorJson = await response.json() as any;
      errorText = errorJson.error?.message || JSON.stringify(errorJson);
    } catch {
      errorText = await response.text();
    }
    throw new Error(`记忆模型请求失败 (${response.status}): ${errorText || response.statusText}`);
  }

  const data = await response.json() as any;
  return extractCompletionText(data);
}
