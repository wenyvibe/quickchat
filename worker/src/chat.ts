// =============================================================================
// Quick-Chat Worker — 对话编排层（Tool Calling 循环 + 服务端托管 Turn）
// =============================================================================
// 提供两种编排模式：
//   1. runChatLoop：底层流式工具循环（与桌面端 electron/chat.ts 完全兼容）
//   2. runServerManagedTurn：ChatGPT 风格的一站式服务端回合（落库用户消息 →
//      图片描述 / Skill 展开 → 注入记忆与工具循环 → 持久化助手回复 → 后台生成标题
//      与记忆提取），供未来移动端 UI 与轻量客户端零状态接入。
// =============================================================================

import {
  appendCitationList,
  buildSkillCatalogPrompt,
  chatCompletion,
  describeImage,
  extractFallbackThinkingSummary,
  generateConversationTitle,
  generateFallbackConversationTitle,
  generateThinkingSummary,
  isPlaceholderConversationTitle,
  LOAD_MEMORY_TOOL,
  READ_URL_TOOL,
  ReasoningEffortError,
  USE_SKILL_TOOL,
  WEB_SEARCH_TOOL,
  type AiModelConfig,
  type ChatContentPart,
  type ChatMessage,
  type TokenUsage,
  type ToolCall,
  type ToolDefinition,
  type UrlCitation,
} from './ai.js';
import {
  ATTACHMENT_SCHEME,
  normalizeSignedUrlsToAttachmentRefs,
  offloadInlineAttachmentsToR2,
  resolveImageUrlForLlm,
} from './attachments.js';
import {
  createConversation,
  deleteAttachmentRecord,
  deleteConversation,
  deleteMessage,
  getAppSettingRaw,
  getConversation,
  getMessages,
  getModelConfigRawById,
  getModelConfigsRaw,
  linkAttachmentsToMessage,
  listSkillsDb,
  readSkillDb,
  saveMessage,
  updateConversation,
  updateMessage,
} from './db.js';
import {
  buildMemorySystemPrompt,
  createChatMemoryContext,
  notifyConversationMessageStarted,
  notifyConversationTurnCompleted,
  type ChatMemoryContext,
} from './memory.js';
import {
  fetchUrl,
  formatSearchResults,
  formatUrlContent,
  normalizeTavilySearchResponse,
  searchWeb,
} from './tools.js';
import type { Conversation, Message, SkillMeta } from './types.js';
import { bumpSyncRevisionSafe, hasMessageTombstone } from './sync.js';

/**
 * 上游模型流式输出的空闲超时：连续这么久没有收到任何分片（思考 / 正文 / 工具事件）
 * 即判定为卡死并以错误结束本回合，避免服务端托管回合无限挂起。
 * 客户端另有更短的 60s 空闲超时（先于服务端触发，负责撤回与回填输入框）。
 */
export const UPSTREAM_IDLE_TIMEOUT_MS = 120_000;

export type ChatStreamEvent =
  | { type: 'reasoning'; delta: string; accumulated: string }
  | { type: 'text'; delta: string; accumulated: string }
  | { type: 'tool_start'; names: string[] }
  | { type: 'round_reset' };

export type ChatLoopErrorCode = 'aborted' | 'reasoning_effort' | 'error';

export interface ChatLoopOutcome {
  ok: boolean;
  content: string;
  reasoningContent: string;
  usage: TokenUsage | null;
  citations: UrlCitation[];
  finishReason: string | null;
  errorCode?: ChatLoopErrorCode;
  errorMessage?: string;
}

export type ChatLoopEmit = (event: ChatStreamEvent) => void;

export interface ChatLoopEnv {
  db: D1Database;
  bucket: R2Bucket;
  encryptionKey?: string;
  tavilyApiKeyFallback?: string;
}

const IMAGE_ANY_REGEX = /!\[[^\]]*\]\(([^)\s]+)\)/g;
const ATTACHMENTS_COMMENT_REGEX = /<!--\s*attachments:(\[[\s\S]*?\])\s*-->/;
const IMAGE_DESC_COMMENT_REGEX = /<!--\s*image-descriptions:(\[[\s\S]*?\])\s*-->/;

async function hydrateMessagesImagesFromR2(
  db: D1Database,
  bucket: R2Bucket,
  messages: ChatMessage[],
): Promise<ChatMessage[]> {
  const out: ChatMessage[] = [];
  for (const msg of messages) {
    if (!Array.isArray(msg.content)) {
      out.push(msg);
      continue;
    }
    const nextParts: ChatContentPart[] = [];
    for (const part of msg.content) {
      if (part.type === 'image_url') {
        const resolvedUrl = await resolveImageUrlForLlm(db, bucket, part.image_url.url);
        nextParts.push({ type: 'image_url', image_url: { url: resolvedUrl } });
      } else {
        nextParts.push(part);
      }
    }
    out.push({ ...msg, content: nextParts });
  }
  return out;
}

async function resolveTavilyKey(env: ChatLoopEnv): Promise<string> {
  const fromDb = await getAppSettingRaw(env.db, 'tavily_api_key', env.encryptionKey);
  if (fromDb && fromDb.trim().length > 0) return fromDb.trim();
  if (env.tavilyApiKeyFallback && env.tavilyApiKeyFallback.trim().length > 0) {
    return env.tavilyApiKeyFallback.trim();
  }
  throw new Error('Tavily API Key 未配置，请在 设置 → 通用 → 联网搜索 中填写 Tavily API Key');
}

function formatToolCallsForProcess(calls: ToolCall[]): string {
  const lines: string[] = [];
  for (const call of calls) {
    let args: Record<string, unknown> = {};
    try {
      const parsed = JSON.parse(call.function.arguments || '{}');
      if (parsed && typeof parsed === 'object') {
        args = parsed as Record<string, unknown>;
      }
    } catch {
      // 忽略非法 JSON 参数
    }

    if (call.function.name === 'web_search') {
      const query = String(args.query || '').trim();
      lines.push(query ? `> **搜索网页**：${query}` : '> **搜索网页**');
    } else if (call.function.name === 'read_url') {
      const url = String(args.url || '').trim();
      lines.push(url ? `> **读取网页**：${url}` : '> **读取网页**');
    } else if (call.function.name === 'use_skill') {
      const name = String(args.name || '').trim();
      lines.push(name ? `> **加载技能**：${name}` : '> **加载技能**');
    } else if (call.function.name === 'load_memory') {
      const rawTopics = Array.isArray(args.topics)
        ? args.topics
        : typeof args.topic === 'string'
          ? [args.topic]
          : typeof args.topics === 'string'
            ? [args.topics]
            : [];
      const topics = rawTopics.map((item) => String(item ?? '').trim()).filter(Boolean);
      lines.push(topics.length > 0 ? `> **检索记忆**：${topics.join('、')}` : '> **检索记忆**');
    } else {
      lines.push(`> **调用工具**：${call.function.name}`);
    }
  }
  return lines.join('\n');
}

function joinProcessSections(base: string, addition: string): string {
  const left = base.trimEnd();
  const right = addition.trim();
  if (!left) return right;
  if (!right) return left;
  return `${left}\n\n${right}`;
}

async function executeToolCall(
  call: ToolCall,
  autoSkills: SkillMeta[],
  loopEnv: ChatLoopEnv,
  memoryContext?: ChatMemoryContext | null,
): Promise<string> {
  if (call.function.name === 'read_url') {
    try {
      const args = JSON.parse(call.function.arguments || '{}') as { url?: unknown };
      const url = String(args.url || '').trim();
      if (!url) return '读取网页失败: 未提供有效的 url 参数';
      const page = await fetchUrl(url);
      return formatUrlContent(page);
    } catch (e) {
      return `读取网页失败: ${e instanceof Error ? e.message : String(e)}`;
    }
  }

  if (call.function.name === 'web_search') {
    try {
      const args = JSON.parse(call.function.arguments || '{}') as { query?: unknown };
      const query = String(args.query || '').trim();
      if (!query) return '搜索失败: 未提供有效的 query 参数';
      const apiKey = await resolveTavilyKey(loopEnv);
      const data = (await searchWeb(query, apiKey)) as { error?: string };
      if (data?.error) return `搜索失败: ${data.error}`;
      return formatSearchResults(query, normalizeTavilySearchResponse(data));
    } catch (e) {
      return `搜索失败: ${e instanceof Error ? e.message : String(e)}`;
    }
  }

  if (call.function.name === 'use_skill') {
    try {
      const args = JSON.parse(call.function.arguments || '{}') as { name?: unknown };
      const requested = String(args.name || '').trim();
      const skill = autoSkills.find((s) => s.id === requested || s.name === requested);
      if (skill) {
        const skillMarkdown = await readSkillDb(loopEnv.db, skill.id);
        if (skillMarkdown !== null) {
          return `# Skill: ${skill.name}\n\n${skillMarkdown}\n\n---\n以上是 Skill「${skill.name}」的完整指引，请遵循它回应用户的请求。`;
        }
      }
      return `Skill "${requested}" 不存在或未允许自主调用。可调用的 Skill: ${autoSkills.map((s) => s.id).join(', ') || '(无)'}`;
    } catch (e) {
      return `加载 Skill 失败: ${e instanceof Error ? e.message : String(e)}`;
    }
  }

  if (call.function.name === 'load_memory') {
    if (!memoryContext?.enabled) {
      return '记忆功能未启用。';
    }
    try {
      const args = JSON.parse(call.function.arguments || '{}') as { topics?: unknown; topic?: unknown };
      const rawTopics = Array.isArray(args.topics)
        ? args.topics
        : typeof args.topic === 'string'
          ? [args.topic]
          : typeof args.topics === 'string'
            ? [args.topics]
            : [];
      const requested = rawTopics.map((item) => String(item ?? '').trim()).filter(Boolean);
      if (requested.length === 0) {
        return '加载记忆失败: 未提供有效的 topics 参数';
      }
      const { loaded, missing } = await memoryContext.loadTopics(requested);
      const parts: string[] = [];
      for (const topic of loaded) {
        parts.push(`# Memory Topic: ${topic.name} (${topic.id})\n\n${topic.content}`);
      }
      if (missing.length > 0) {
        parts.push(`未找到以下主题记忆: ${missing.join(', ')}`);
      }
      if (parts.length === 0) {
        return '未加载到任何主题记忆。';
      }
      return `${parts.join('\n\n---\n\n')}\n\n---\n以上是相关主题的用户记忆，仅在直接有助于当前问题时自然参考，不要生硬引用或偏离当前对话。`;
    } catch (e) {
      return `加载记忆失败: ${e instanceof Error ? e.message : String(e)}`;
    }
  }

  return `未知工具: ${call.function.name}`;
}

async function runToolCalls(
  calls: ToolCall[],
  chatHistory: ChatMessage[],
  autoSkills: SkillMeta[],
  loopEnv: ChatLoopEnv,
  emit: ChatLoopEmit,
  memoryContext?: ChatMemoryContext | null,
): Promise<void> {
  emit({ type: 'tool_start', names: calls.map((tc) => tc.function.name) });
  for (const call of calls) {
    const toolResult = await executeToolCall(call, autoSkills, loopEnv, memoryContext);
    chatHistory.push({
      role: 'tool',
      content: toolResult,
      tool_call_id: call.id,
    });
  }
}

function isAbortError(e: unknown): boolean {
  const err = e as { name?: string; message?: string } | null;
  return err?.name === 'AbortError' || String(err?.message ?? '').toLowerCase().includes('abort');
}

export async function runChatLoop(
  params: {
    model: AiModelConfig;
    messages: ChatMessage[];
    thinkingLevel?: string | null;
    signal?: AbortSignal;
    memoryContext?: ChatMemoryContext | null;
    loopEnv: ChatLoopEnv;
    /** 上游空闲超时（毫秒），默认 UPSTREAM_IDLE_TIMEOUT_MS；<= 0 关闭 */
    idleTimeoutMs?: number;
  },
  rawEmit: ChatLoopEmit,
): Promise<ChatLoopOutcome> {
  const { model, thinkingLevel, signal, memoryContext, loopEnv } = params;
  const idleTimeoutMs = params.idleTimeoutMs ?? UPSTREAM_IDLE_TIMEOUT_MS;

  // 空闲看门狗：外部中断与空闲超时合并为同一个 signal 传给上游请求
  const loopController = new AbortController();
  const loopSignal = loopController.signal;
  let idleTimedOut = false;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  const pauseIdle = () => {
    if (idleTimer !== null) {
      clearTimeout(idleTimer);
      idleTimer = null;
    }
  };
  const armIdle = () => {
    pauseIdle();
    if (!(idleTimeoutMs > 0)) return;
    idleTimer = setTimeout(() => {
      idleTimer = null;
      idleTimedOut = true;
      loopController.abort(new DOMException('upstream idle timeout', 'AbortError'));
    }, idleTimeoutMs);
  };
  const forwardAbort = () => loopController.abort(signal?.reason);
  if (signal?.aborted) {
    loopController.abort(signal.reason);
  } else {
    signal?.addEventListener('abort', forwardAbort, { once: true });
  }
  const emit: ChatLoopEmit = (event) => {
    armIdle();
    rawEmit(event);
  };

  let autoSkills: SkillMeta[] = [];
  try {
    autoSkills = (await listSkillsDb(loopEnv.db)).filter((s) => !s.disable_model_invocation);
  } catch (e) {
    console.error(
      JSON.stringify({ message: 'load skills failed', error: e instanceof Error ? e.message : String(e) }),
    );
  }

  let memoryPrompt: string | null = null;
  let hasLoadableMemoryTopics = false;
  if (memoryContext?.enabled) {
    try {
      const snapshot = await memoryContext.getSnapshot();
      memoryPrompt = buildMemorySystemPrompt(snapshot);
      hasLoadableMemoryTopics = snapshot.unloadedTopics.length > 0;
    } catch (e) {
      console.error(
        JSON.stringify({ message: 'load memory snapshot failed', error: e instanceof Error ? e.message : String(e) }),
      );
    }
  }

  const chatHistory = await hydrateMessagesImagesFromR2(loopEnv.db, loopEnv.bucket, [...params.messages]);
  const dynamicSystemMessages: ChatMessage[] = [];
  if (memoryPrompt) {
    dynamicSystemMessages.push({ role: 'system', content: memoryPrompt });
  }
  if (autoSkills.length > 0) {
    dynamicSystemMessages.push({ role: 'system', content: buildSkillCatalogPrompt(autoSkills) });
  }
  if (dynamicSystemMessages.length > 0) {
    const insertAt = chatHistory.length > 0 && chatHistory[0].role === 'system' ? 1 : 0;
    chatHistory.splice(insertAt, 0, ...dynamicSystemMessages);
  }

  const tools: ToolDefinition[] = [READ_URL_TOOL, WEB_SEARCH_TOOL];
  if (autoSkills.length > 0) tools.push(USE_SKILL_TOOL);
  if (hasLoadableMemoryTopics) tools.push(LOAD_MEMORY_TOOL);

  let accumulated = '';
  let processBase = '';
  let currentRoundReasoning = '';
  let accumulatedReasoning = '';
  let lastUsage: TokenUsage | null = null;

  const commitRoundReasoning = (fallbackReasoning = '') => {
    const roundReasoning = currentRoundReasoning || fallbackReasoning;
    if (roundReasoning.trim()) {
      processBase = joinProcessSections(processBase, roundReasoning);
      accumulatedReasoning = processBase;
    }
    currentRoundReasoning = '';
  };

  const appendHiddenProcess = (block: string) => {
    const trimmed = block.trim();
    if (!trimmed) return;
    processBase = joinProcessSections(processBase, trimmed);
    accumulatedReasoning = processBase;
    emit({ type: 'reasoning', delta: `\n\n${trimmed}`, accumulated: accumulatedReasoning });
  };

  const completion = (maxTokens?: number | null) =>
    chatCompletion({
      model,
      messages: chatHistory,
      tools,
      thinkingLevel,
      signal: loopSignal,
      maxTokens,
      onReasoningDelta: (delta, acc) => {
        currentRoundReasoning = acc;
        accumulatedReasoning = joinProcessSections(processBase, currentRoundReasoning);
        emit({ type: 'reasoning', delta, accumulated: accumulatedReasoning });
      },
    });

  const baseOutcome = () => ({
    content: accumulated,
    reasoningContent: accumulatedReasoning,
    usage: lastUsage,
    citations: [] as UrlCitation[],
    finishReason: null as string | null,
  });

  // 工具执行期间（联网搜索 / 读网页）暂停空闲计时，执行完再重新计时
  const runToolCallsWithoutIdle = async (...args: Parameters<typeof runToolCalls>) => {
    pauseIdle();
    try {
      await runToolCalls(...args);
    } finally {
      armIdle();
    }
  };

  armIdle();
  try {
    let result = await completion();
    let generationAttempt = 0;

    while (true) {
      generationAttempt++;

      while (true) {
        if (result.type === 'tool_calls') {
          commitRoundReasoning(result.reasoningContent);
          if (result.assistantMessage?.trim()) {
            appendHiddenProcess(result.assistantMessage);
          }
          appendHiddenProcess(formatToolCallsForProcess(result.toolCalls));

          chatHistory.push({
            role: 'assistant',
            content: result.assistantMessage || '',
            tool_calls: result.toolCalls,
            reasoning_content: result.reasoningContent,
          });
          await runToolCallsWithoutIdle(result.toolCalls, chatHistory, autoSkills, loopEnv, emit, memoryContext);
          emit({ type: 'round_reset' });
          result = await completion();
          continue;
        }

        let roundText = '';
        for await (const chunk of result.stream) {
          armIdle();
          roundText += chunk.delta;
          accumulated = roundText;
          if (chunk.delta) {
            emit({ type: 'text', delta: chunk.delta, accumulated });
          }
          if (chunk.usage) {
            lastUsage = chunk.usage;
          }
        }

        if (result.lateToolCalls && result.lateToolCalls.length > 0) {
          commitRoundReasoning(result.reasoningContent);
          if (roundText.trim()) {
            appendHiddenProcess(roundText);
          }
          appendHiddenProcess(formatToolCallsForProcess(result.lateToolCalls));

          accumulated = '';
          emit({ type: 'text', delta: '', accumulated: '' });

          chatHistory.push({
            role: 'assistant',
            content: roundText,
            tool_calls: result.lateToolCalls,
            reasoning_content: result.reasoningContent,
          });
          await runToolCallsWithoutIdle(result.lateToolCalls, chatHistory, autoSkills, loopEnv, emit, memoryContext);
          emit({ type: 'round_reset' });
          result = await completion();
          continue;
        }

        commitRoundReasoning(result.reasoningContent);
        break;
      }

      if (accumulated.trim() || generationAttempt > 1) break;
      accumulated = '';
      result = await completion(result.type === 'text' && result.finishReason === 'length' ? null : undefined);
    }

    const finishReason = result.type === 'text' ? (result.finishReason ?? null) : null;
    const citations = result.type === 'text' ? (result.citations ?? []) : [];
    const usage = lastUsage ?? result.usage;

    if (!accumulated.trim()) {
      const reasoning = accumulatedReasoning || (result.type === 'text' ? result.reasoningContent : '');
      const completionTokens = usage?.completion_tokens ?? null;
      let hint: string;
      if (finishReason === 'length') {
        hint =
          '输出被长度截断（思考阶段耗尽了输出上限，不设上限补发后仍为空），多为模型自身的最大输出限制，请重试或换用输出上限更高的模型。';
      } else if (reasoning.trim()) {
        hint = `模型只输出了思考内容（${reasoning.length} 字符）而未生成正文，多为上游瞬时故障，请重试。`;
      } else if (completionTokens === 0) {
        hint = '上游返回了空回复（completion_tokens=0），多为瞬时故障，请重试。';
      } else {
        hint = `模型未返回任何正文（finish_reason=${finishReason ?? '未知'}，completion_tokens=${completionTokens ?? '未知'}）。`;
      }
      return {
        ...baseOutcome(),
        ok: false,
        reasoningContent: reasoning,
        usage,
        finishReason,
        errorCode: 'error',
        errorMessage: `模型 ${model.model_id} 返回了空内容：${hint}`,
      };
    }

    return {
      ok: true,
      content: appendCitationList(accumulated, citations),
      reasoningContent: accumulatedReasoning || (result.type === 'text' ? result.reasoningContent : ''),
      usage,
      citations,
      finishReason,
    };
  } catch (e) {
    if (idleTimedOut && !signal?.aborted) {
      return {
        ...baseOutcome(),
        ok: false,
        errorCode: 'error',
        errorMessage: `模型 ${model.model_id} 超过 ${Math.round(idleTimeoutMs / 1000)} 秒没有任何输出，已超时终止，请重试。`,
      };
    }
    if (isAbortError(e) || signal?.aborted) {
      return { ...baseOutcome(), ok: false, errorCode: 'aborted', errorMessage: 'aborted' };
    }
    if (e instanceof ReasoningEffortError) {
      return { ...baseOutcome(), ok: false, errorCode: 'reasoning_effort', errorMessage: e.message };
    }
    return {
      ...baseOutcome(),
      ok: false,
      errorCode: 'error',
      errorMessage: e instanceof Error ? e.message : String(e),
    };
  } finally {
    pauseIdle();
    signal?.removeEventListener('abort', forwardAbort);
  }
}

// ---------------------------------------------------------------------------
// 服务端托管完整回合（ChatGPT 风格：供移动端与轻量客户端一步发起对话）
// ---------------------------------------------------------------------------

export interface ServerManagedTurnInput {
  conversationId: string;
  content: string;
  modelId?: string;
  thinkingLevel?: string | null;
  systemPrompt?: string | null;
  userMessageId?: string;
  assistantMessageId?: string;
  visionModelId?: string | null;
  extraSystemPrompt?: string | null;
}

export type ServerTurnSseEvent =
  | { type: 'meta'; conversationId: string; userMessageId: string; assistantMessageId: string; modelId: string }
  | ChatStreamEvent
  | { type: 'title'; title: string }
  | { type: 'thinking_summary'; summary: string }
  | { type: 'done'; outcome: ChatLoopOutcome; message: Message }
  | { type: 'error'; errorMessage: string };

function buildHistoryFromStoredMessages(
  conversation: Conversation,
  storedMessages: Message[],
  supportsVision: boolean,
  extraSystemPrompt?: string | null,
): ChatMessage[] {
  const history: ChatMessage[] = [];
  if (extraSystemPrompt?.trim()) {
    history.push({ role: 'system', content: extraSystemPrompt.trim() });
  }
  if (conversation.system_prompt?.trim()) {
    history.push({ role: 'system', content: conversation.system_prompt.trim() });
  }

  for (const msg of storedMessages) {
    let text = msg.content;
    const imgDescriptions: Array<{ url: string; description: string }> = [];
    const descMatch = text.match(IMAGE_DESC_COMMENT_REGEX);
    if (descMatch) {
      try {
        const parsed = JSON.parse(descMatch[1]);
        if (Array.isArray(parsed)) imgDescriptions.push(...parsed);
      } catch {
        // ignore
      }
      text = text.replace(IMAGE_DESC_COMMENT_REGEX, '').trimEnd();
    }

    const attMatch = text.match(ATTACHMENTS_COMMENT_REGEX);
    const textAttachments: Array<{ name: string; textContent: string }> = [];
    if (attMatch) {
      try {
        const parsed = JSON.parse(attMatch[1]);
        if (Array.isArray(parsed)) {
          for (const a of parsed) {
            if (a && typeof a.textContent === 'string') {
              textAttachments.push({ name: String(a.name ?? 'file'), textContent: a.textContent });
            }
          }
        }
      } catch {
        // ignore
      }
      text = text.replace(ATTACHMENTS_COMMENT_REGEX, '').trimEnd();
    }

    if (textAttachments.length > 0) {
      const blocks = textAttachments.map((att) => `File: ${att.name}\n\`\`\`\n${att.textContent}\n\`\`\``);
      text = text ? `${text}\n\n${blocks.join('\n\n')}` : blocks.join('\n\n');
    }

    if (!text.trim() && msg.role !== 'assistant') continue;

    let content: string | ChatContentPart[] = text;
    if (msg.role === 'user') {
      IMAGE_ANY_REGEX.lastIndex = 0;
      const matches = Array.from(text.matchAll(IMAGE_ANY_REGEX)).filter((m) => {
        const url = m[1];
        return url.startsWith('data:image/') || url.startsWith(ATTACHMENT_SCHEME) || url.includes('/api/attachments/');
      });
      if (matches.length > 0) {
        const imageUrls = matches.map((m) => m[1]);
        const textOnly = text.replace(IMAGE_ANY_REGEX, '').replace(/\n{3,}/g, '\n\n').trim();
        if (supportsVision) {
          const parts: ChatContentPart[] = [];
          if (textOnly) parts.push({ type: 'text', text: textOnly });
          for (const url of imageUrls) {
            parts.push({ type: 'image_url', image_url: { url } });
          }
          content = parts;
        } else if (imgDescriptions.length > 0) {
          const descSuffix = imgDescriptions
            .map((d) => `[图片描述: ${d.url.slice(0, 60)}...] ${d.description}`)
            .join('\n\n');
          content = textOnly ? `${textOnly}\n\n${descSuffix}` : descSuffix;
        }
      }
    }

    const chatMsg: ChatMessage = { role: msg.role, content };
    if (msg.role === 'assistant' && msg.reasoning_content != null) {
      chatMsg.reasoning_content = msg.reasoning_content;
    }
    history.push(chatMsg);
  }

  return history;
}

export async function runServerManagedTurn(params: {
  input: ServerManagedTurnInput;
  loopEnv: ChatLoopEnv;
  origin: string;
  authSecret: string;
  ctx: Pick<ExecutionContext, 'waitUntil'>;
  emit: (event: ServerTurnSseEvent) => void;
}): Promise<void> {
  const { input, loopEnv, origin, authSecret, ctx, emit } = params;
  const now = Date.now();

  let conversation = await getConversation(loopEnv.db, input.conversationId);
  let createdConversationInRun = false;
  const allModels = await getModelConfigsRaw(loopEnv.db, loopEnv.encryptionKey);
  const selectedModel =
    (input.modelId ? await getModelConfigRawById(loopEnv.db, input.modelId, loopEnv.encryptionKey) : null) ||
    (conversation?.model_id
      ? await getModelConfigRawById(loopEnv.db, conversation.model_id, loopEnv.encryptionKey)
      : null) ||
    allModels.find((m) => m.is_default && m.api_key) ||
    allModels.find((m) => m.api_key) ||
    null;

  if (!selectedModel || !selectedModel.api_key) {
    throw new Error('未找到可用的 AI 模型或 API Key');
  }

  // 省略字段时继承原档位。显式 null 表示用户选择了模型默认值，即使 PATCH 还没落库也应立即生效。
  const thinkingLevel = input.thinkingLevel !== undefined
    ? input.thinkingLevel
    : conversation ? conversation.thinking_level : selectedModel.thinking_level;

  if (!conversation) {
    conversation = {
      id: input.conversationId,
      title: 'New Chat',
      model_id: selectedModel.id,
      system_prompt: input.systemPrompt ?? null,
      thinking_level: thinkingLevel,
      last_viewed_message_id: null,
      created_at: now,
      updated_at: now,
      pinned: 0,
    };
    await createConversation(loopEnv.db, conversation);
    createdConversationInRun = true;
  }

  const userMsgId = input.userMessageId?.trim() || crypto.randomUUID();
  const assistantMsgId = input.assistantMessageId?.trim() || crypto.randomUUID();

  // ── 客户端撤回检测：客户端超时 / 失败撤回时会 DELETE 这两条消息并留下墓碑。
  // 回合在落库前后与写最终结果前检查墓碑，命中则清理已写入的数据并放弃本回合，
  // 保证被撤回的消息不会被仍在后台运行的回合写回。 ──
  const isRetractedByClient = () =>
    hasMessageTombstone(loopEnv.db, [userMsgId, assistantMsgId]).catch(() => false);
  let pendingAttachmentIds: string[] = [];
  const abandonRetractedTurn = async () => {
    const r2Keys: string[] = [];
    for (const id of [assistantMsgId, userMsgId]) {
      try {
        r2Keys.push(...(await deleteMessage(loopEnv.db, id)));
      } catch {
        // 消息可能尚未落库
      }
    }
    for (const attachmentId of pendingAttachmentIds) {
      try {
        const record = await deleteAttachmentRecord(loopEnv.db, attachmentId);
        if (record?.r2_key) r2Keys.push(record.r2_key);
      } catch {
        // 忽略
      }
    }
    if (createdConversationInRun) {
      try {
        const remaining = await getMessages(loopEnv.db, conversation!.id, 1, null);
        if (remaining.length === 0) {
          r2Keys.push(...(await deleteConversation(loopEnv.db, conversation!.id)));
        }
      } catch {
        // 忽略
      }
    }
    if (r2Keys.length > 0) {
      await Promise.allSettled(r2Keys.map((key) => loopEnv.bucket.delete(key)));
    }
    await bumpSyncRevisionSafe(loopEnv.db, ['conversations']);
    emit({ type: 'error', errorMessage: '本轮消息已被客户端撤回，服务端已放弃该回合' });
  };

  // 将可能内嵌的 base64 转存 R2，并归一化签名链接为稳定的 qc-attachment:// 引用
  const normalizedUserContent = normalizeSignedUrlsToAttachmentRefs(input.content);
  const offloadedUser = await offloadInlineAttachmentsToR2({
    db: loopEnv.db,
    bucket: loopEnv.bucket,
    origin,
    authSecret,
    content: normalizedUserContent,
    conversationId: conversation.id,
    messageId: null,
  });
  let storedUserContent = offloadedUser.content;

  // 展开 /skill 斜杠命令
  const slashMatch = storedUserContent.match(/^\/([a-zA-Z0-9_-]+)(?:\s+[\s\S]*)?$/);
  if (slashMatch) {
    const cmd = slashMatch[1].toLowerCase();
    const skills = await listSkillsDb(loopEnv.db);
    const matched = skills.find((s) => s.id.toLowerCase() === cmd || s.name.toLowerCase() === cmd);
    if (matched) {
      const skillMd = await readSkillDb(loopEnv.db, matched.id);
      if (skillMd) {
        storedUserContent = `${storedUserContent}\n\n<!-- skill-context:${matched.id}\n${skillMd}\n-->`;
      }
    }
  }

  // 非视觉模型时自动用视觉模型描述图片
  if (!selectedModel.supports_vision) {
    IMAGE_ANY_REGEX.lastIndex = 0;
    const imgMatches = Array.from(storedUserContent.matchAll(IMAGE_ANY_REGEX)).filter((m) => {
      const url = m[1];
      return url.startsWith('data:image/') || url.startsWith(ATTACHMENT_SCHEME);
    });
    if (imgMatches.length > 0) {
      const visionModel =
        (input.visionModelId
          ? allModels.find((m) => m.id === input.visionModelId && m.supports_vision && m.api_key)
          : null) || allModels.find((m) => m.supports_vision && m.api_key);
      if (visionModel) {
        const descriptions: Array<{ url: string; description: string }> = [];
        for (const match of imgMatches) {
          try {
            const resolvedDataUrl = await resolveImageUrlForLlm(loopEnv.db, loopEnv.bucket, match[1]);
            const desc = await describeImage(resolvedDataUrl, visionModel);
            if (desc) descriptions.push({ url: match[1], description: desc });
          } catch {
            // 单张图片解析失败不阻断发送
          }
        }
        if (descriptions.length > 0) {
          storedUserContent += `\n\n<!-- image-descriptions:${JSON.stringify(descriptions)} -->`;
        }
      }
    }
  }

  const userMsg: Message = {
    id: userMsgId,
    conversation_id: conversation.id,
    role: 'user',
    content: storedUserContent,
    status: 'completed',
    token_count: null,
    input_tokens: null,
    output_tokens: null,
    model_id: null,
    created_at: now,
    updated_at: now,
  };

  const assistantMsg: Message = {
    id: assistantMsgId,
    conversation_id: conversation.id,
    role: 'assistant',
    content: '',
    reasoning_content: null,
    thinking_ms: null,
    status: 'streaming',
    token_count: null,
    input_tokens: null,
    output_tokens: null,
    model_id: selectedModel.id,
    created_at: now + 1,
    updated_at: now + 1,
  };

  pendingAttachmentIds = offloadedUser.createdIds;
  if (await isRetractedByClient()) {
    await abandonRetractedTurn();
    return;
  }

  const historyBefore = await getMessages(loopEnv.db, conversation.id, 120, null);
  await saveMessage(loopEnv.db, userMsg);
  await linkAttachmentsToMessage(loopEnv.db, offloadedUser.createdIds, conversation.id, userMsgId);
  await saveMessage(loopEnv.db, assistantMsg);
  // 落库与撤回并发：落库后再确认一次，避免撤回发生在检查与写入之间
  if (await isRetractedByClient()) {
    await abandonRetractedTurn();
    return;
  }
  // 用户消息与助手占位已落库：通知其他端（轮询 /api/sync/state）立即可见
  await bumpSyncRevisionSafe(loopEnv.db, ['conversations']);

  emit({
    type: 'meta',
    conversationId: conversation.id,
    userMessageId: userMsgId,
    assistantMessageId: assistantMsgId,
    modelId: selectedModel.id,
  });

  await notifyConversationMessageStarted(loopEnv.db, loopEnv.encryptionKey, conversation.id, ctx);
  const memoryContext = await createChatMemoryContext(loopEnv.db, conversation.id, ctx);

  const chatMessages = buildHistoryFromStoredMessages(
    conversation,
    [...historyBefore, userMsg],
    selectedModel.supports_vision,
    input.extraSystemPrompt,
  );

  let reasoningStartAt: number | null = null;
  let thinkingMs: number | null = null;

  const outcome = await runChatLoop(
    {
      model: selectedModel,
      messages: chatMessages,
      thinkingLevel,
      memoryContext,
      loopEnv,
    },
    (event) => {
      if ((event.type === 'reasoning' && event.delta) || event.type === 'tool_start') {
        if (reasoningStartAt === null) reasoningStartAt = Date.now();
      }
      if (event.type === 'round_reset') {
        thinkingMs = null;
      }
      if (event.type === 'text' && event.delta && thinkingMs === null && reasoningStartAt !== null) {
        thinkingMs = Date.now() - reasoningStartAt;
      }
      emit(event);
    },
  );

  const resolvedThinkingMs =
    thinkingMs ?? (reasoningStartAt !== null ? Date.now() - reasoningStartAt : null);

  const finalStatus: Message['status'] = outcome.ok
    ? 'completed'
    : outcome.errorCode === 'aborted'
      ? 'completed'
      : 'error';

  const finalReasoning = outcome.reasoningContent || null;
  const fallbackSummary = finalReasoning ? extractFallbackThinkingSummary(finalReasoning) : null;

  // 回合进行中被客户端撤回：不写最终结果、不生成标题与记忆
  if (await isRetractedByClient()) {
    await abandonRetractedTurn();
    return;
  }

  const finalUpdatedAt = Date.now();
  await updateMessage(loopEnv.db, assistantMsgId, {
    content: outcome.content,
    reasoning_content: finalReasoning,
    thinking_ms: resolvedThinkingMs,
    thinking_summary: fallbackSummary,
    status: finalStatus,
    token_count: outcome.usage?.total_tokens ?? null,
    input_tokens: outcome.usage?.prompt_tokens ?? null,
    output_tokens: outcome.usage?.completion_tokens ?? null,
    updated_at: finalUpdatedAt,
  });
  await bumpSyncRevisionSafe(loopEnv.db, ['conversations']);

  const finalMessage: Message = {
    ...assistantMsg,
    content: outcome.content,
    reasoning_content: finalReasoning,
    thinking_ms: resolvedThinkingMs,
    thinking_summary: fallbackSummary,
    status: finalStatus,
    token_count: outcome.usage?.total_tokens ?? null,
    input_tokens: outcome.usage?.prompt_tokens ?? null,
    output_tokens: outcome.usage?.completion_tokens ?? null,
    updated_at: finalUpdatedAt,
  };

  emit({ type: 'done', outcome, message: finalMessage });

  if (finalStatus === 'completed') {
    await notifyConversationTurnCompleted(loopEnv.db, loopEnv.encryptionKey, conversation.id, ctx);

    const postTasks: Promise<void>[] = [];

    // 首次对话自动生成标题
    if (isPlaceholderConversationTitle(conversation.title)) {
      postTasks.push(
        (async () => {
          const titleSource = [...historyBefore, userMsg, finalMessage].map((m) => ({
            role: m.role,
            content: m.content,
          }));
          let nextTitle: string | null = null;
          try {
            nextTitle = await generateConversationTitle(titleSource, selectedModel);
          } catch {
            // 兜底标题
          }
          if (!nextTitle) {
            nextTitle = generateFallbackConversationTitle(titleSource);
          }
          if (nextTitle && nextTitle !== conversation.title) {
            await updateConversation(loopEnv.db, conversation.id, { title: nextTitle });
            await bumpSyncRevisionSafe(loopEnv.db, ['conversations']);
            emit({ type: 'title', title: nextTitle });
          }
        })(),
      );
    }

    // 后台调用模型生成简短的思考内容一行概括并持久化（失败时保留已落库的本地兜底概括）
    if (finalReasoning) {
      postTasks.push(
        (async () => {
          let nextSummary: string | null = null;
          try {
            nextSummary = await generateThinkingSummary(finalReasoning, selectedModel);
          } catch {
            // 保留本地提取兜底
          }
          if (nextSummary) {
            if (nextSummary !== fallbackSummary) {
              await updateMessage(loopEnv.db, assistantMsgId, {
                thinking_summary: nextSummary,
                updated_at: Date.now(),
              });
              await bumpSyncRevisionSafe(loopEnv.db, ['conversations']);
            }
            emit({ type: 'thinking_summary', summary: nextSummary });
          }
        })(),
      );
    }

    if (postTasks.length > 0) {
      await Promise.all(postTasks);
    }
  }
}
