// =============================================================================
// Quick-Chat — 记忆服务编排层（Electron 主进程）
// =============================================================================
// 衔接 electron/memory.ts（文件与算法）、electron/ai.ts（记忆模型调用）与
// electron/db-service.ts（配置、同会话复用状态、增量水位）：
//   - 统一记忆模型解析（独立配置 memory_model_id，未配置时跟随默认模型）
//   - 串行后台队列（防并发写冲突）
//   - 延迟触发：仅当用户在另一个新/不同对话开始发送消息时，异步提取上一个对话
//   - 定时巡检：启动延迟检查 + 每 24 小时检查一次 1/3/6 个月压缩与删除
// =============================================================================

import { completeMemoryPrompt, type AiModelConfig } from './ai.js';
import * as dbs from './db-service.js';
import * as memory from './memory.js';

// ---------------------------------------------------------------------------
// app_settings 键名
// ---------------------------------------------------------------------------

export const MEMORY_ENABLED_SETTING = 'memory_enabled';
export const MEMORY_MODEL_ID_SETTING = 'memory_model_id';
export const MEMORY_LAST_ACTIVE_CONV_SETTING = 'memory_last_active_conversation_id';
export const MEMORY_LAST_MAINTENANCE_AT_SETTING = 'memory_last_maintenance_at';

const MAINTENANCE_INTERVAL_MS = 24 * 60 * 60 * 1000;
const MAINTENANCE_POLL_MS = 6 * 60 * 60 * 1000;
const MAINTENANCE_STARTUP_DELAY_MS = 5_000;
const TOUCH_DEBOUNCE_MS = 60_000;

export interface MemorySettingsState {
  enabled: boolean;
  modelId: string | null;
  lastMaintenanceAt: number | null;
}

export interface ChatMemoryContext {
  enabled: boolean;
  getSnapshot: () => Promise<{
    globalContent: string;
    loadedTopics: Array<{
      id: string;
      name: string;
      content: string;
      shortTerm?: memory.ShortTermMemoryItem[];
    }>;
    unloadedTopics: Array<{ id: string; name: string; description: string }>;
    recentDiscussions: memory.RecentMemorySignal[];
  }>;
  loadTopics: (requestedIds: string[]) => Promise<{
    loaded: Array<{ id: string; name: string; content: string }>;
    missing: string[];
  }>;
}

// ---------------------------------------------------------------------------
// 配置与模型解析
// ---------------------------------------------------------------------------

export function isMemoryEnabled(): boolean {
  const raw = dbs.getAppSetting(MEMORY_ENABLED_SETTING);
  if (raw === null) return true;
  return raw !== 'false' && raw !== '0';
}

export function setMemoryEnabled(enabled: boolean): void {
  dbs.setAppSetting(MEMORY_ENABLED_SETTING, enabled ? 'true' : 'false');
}

export function getMemoryModelId(): string | null {
  return dbs.getAppSetting(MEMORY_MODEL_ID_SETTING);
}

export function setMemoryModelId(modelId: string | null): void {
  dbs.setAppSetting(MEMORY_MODEL_ID_SETTING, modelId?.trim() ?? '');
}

export function getLastMaintenanceAt(): number | null {
  const raw = dbs.getAppSetting(MEMORY_LAST_MAINTENANCE_AT_SETTING);
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function getMemorySettings(): MemorySettingsState {
  return {
    enabled: isMemoryEnabled(),
    modelId: getMemoryModelId(),
    lastMaintenanceAt: getLastMaintenanceAt(),
  };
}

/**
 * 解析记忆模型：优先使用用户单独指定的记忆模型，未配置或已删除时回退到默认模型。
 */
export function resolveMemoryModel(): AiModelConfig | null {
  const models = dbs.getModelConfigs();
  if (models.length === 0) return null;

  const configuredId = getMemoryModelId();
  const matched = configuredId
    ? models.find((m) => m.id === configuredId && m.api_key.trim().length > 0)
    : null;
  if (matched) return matched;

  const defaultModel = models.find((m) => m.is_default && m.api_key.trim().length > 0);
  if (defaultModel) return defaultModel;

  return models.find((m) => m.api_key.trim().length > 0) ?? null;
}

function createMemoryLlmCaller(model: AiModelConfig): memory.MemoryLlmCaller {
  return (messages) => completeMemoryPrompt(messages, model);
}

// ---------------------------------------------------------------------------
// 串行队列（所有写记忆文件/压缩/提取后台任务串行执行，避免竞态）
// ---------------------------------------------------------------------------

let memoryJobTail: Promise<unknown> = Promise.resolve();

export function enqueueMemoryJob<T>(job: () => Promise<T>): Promise<T> {
  const next = memoryJobTail.then(job, job);
  memoryJobTail = next.catch(() => {});
  return next;
}

// 追踪正在流式回复中的会话，避免切去新会话时对尚未生成完毕的上一会话提前推进水位
const streamingConversationIds = new Set<string>();

export function markConversationStreaming(conversationId: string): void {
  streamingConversationIds.add(conversationId);
}

export function unmarkConversationStreaming(conversationId: string): void {
  streamingConversationIds.delete(conversationId);
}

// ---------------------------------------------------------------------------
// 对话期：构建记忆上下文（全局记忆 + 同会话复用 + 按需加载）
// ---------------------------------------------------------------------------

export function createChatMemoryContext(
  conversationId: string | null,
  onUpdated?: () => void,
): ChatMemoryContext {
  const enabled = isMemoryEnabled();
  if (!enabled) {
    return {
      enabled: false,
      getSnapshot: async () => ({
        globalContent: '',
        loadedTopics: [],
        unloadedTopics: [],
        recentDiscussions: [],
      }),
      loadTopics: async () => ({ loaded: [], missing: [] }),
    };
  }

  return {
    enabled: true,
    getSnapshot: async () => {
      const [globalMem, allTopics] = await Promise.all([
        memory.readGlobalMemory(),
        memory.readAllMemoryTopics(),
      ]);

      const state = conversationId ? dbs.getConversationMemoryState(conversationId) : null;
      const persistedIds = new Set(state?.loaded_memory_topics ?? []);

      const loadedTopics: Array<{
        id: string;
        name: string;
        content: string;
        shortTerm?: memory.ShortTermMemoryItem[];
      }> = [];
      const loadedIds = new Set<string>();
      const unloadedTopics: Array<{ id: string; name: string; description: string }> = [];
      const idsToRefresh: string[] = [];
      const now = Date.now();

      for (const topic of allTopics) {
        const activeShort = memory.pruneExpiredShortTermItems(topic.short_term, now).active;
        if (persistedIds.has(topic.id)) {
          if (topic.content.trim().length > 0 || activeShort.length > 0) {
            loadedTopics.push({
              id: topic.id,
              name: topic.name,
              content: topic.content,
              shortTerm: activeShort,
            });
            loadedIds.add(topic.id);
            if (now - topic.last_used_at >= TOUCH_DEBOUNCE_MS || topic.compression_stage > 0) {
              idsToRefresh.push(topic.id);
            }
          }
        } else if (topic.tier === 'long_term') {
          unloadedTopics.push({ id: topic.id, name: topic.name, description: topic.description });
        }
      }

      const recentDiscussions = memory.collectRecentMemorySignals(allTopics, {
        now,
        excludeTopicIds: loadedIds,
      });

      // 同会话复用若跨较长时间重开旧对话，后台静默刷新 last_used_at，不阻塞发送
      if (idsToRefresh.length > 0) {
        void enqueueMemoryJob(async () => {
          await memory.touchMemoryTopicsUsed(idsToRefresh, now);
          onUpdated?.();
        }).catch((e) => console.warn('[memory] 刷新复用主题时间戳失败:', e));
      }

      return {
        globalContent: globalMem.content,
        loadedTopics,
        unloadedTopics,
        recentDiscussions,
      };
    },
    loadTopics: async (requestedIds: string[]) => {
      const now = Date.now();
      const result = await enqueueMemoryJob(() => memory.touchMemoryTopicsUsed(requestedIds, now));
      if (result.loaded.length > 0) {
        if (conversationId) {
          const state = dbs.getConversationMemoryState(conversationId);
          const merged = [
            ...(state?.loaded_memory_topics ?? []),
            ...result.loaded.map((t) => t.id),
          ];
          dbs.setConversationLoadedMemoryTopics(conversationId, merged);
        }
        onUpdated?.();
      }
      return {
        loaded: result.loaded.map((t) => ({
          id: t.id,
          name: t.name,
          content: memory.formatTopicContentForPrompt(t, now),
        })),
        missing: result.missing,
      };
    },
  };
}

export function promoteShortTermMemoryItem(
  topicId: string,
  itemId: string,
): Promise<memory.MemoryTopic | null> {
  return enqueueMemoryJob(() => {
    const model = resolveMemoryModel();
    const caller = model ? createMemoryLlmCaller(model) : null;
    return memory.promoteShortTermItem(topicId, itemId, caller);
  });
}

export function deleteShortTermMemoryItem(
  topicId: string,
  itemId: string,
): Promise<memory.MemoryTopic | null> {
  return enqueueMemoryJob(() => memory.deleteShortTermItem(topicId, itemId));
}

// ---------------------------------------------------------------------------
// 后台延迟提取（仅当用户在一个新/不同对话开始发送消息时处理上一个对话）
// ---------------------------------------------------------------------------

async function runConversationExtraction(
  conversationId: string,
  onUpdated?: () => void,
): Promise<memory.MemoryExtractionReport | null> {
  if (!isMemoryEnabled()) return null;
  if (streamingConversationIds.has(conversationId)) return null;

  const state = dbs.getConversationMemoryState(conversationId);
  if (!state) return null;

  const newMessages = dbs.getCompletedMessagesAfter(conversationId, state.memory_extracted_at);
  if (newMessages.length === 0) return null;

  const model = resolveMemoryModel();
  if (!model) {
    console.warn('[memory] 未配置可用的记忆模型，跳过后台记忆提取');
    return null;
  }

  const report = await memory.extractMemoryFromConversationAt(
    memory.memoryRoot(),
    newMessages.map((m) => ({ role: m.role, content: m.content })),
    createMemoryLlmCaller(model),
    { conversationId },
  );

  const latestCreatedAt = newMessages[newMessages.length - 1].created_at;
  dbs.setConversationMemoryExtractedAt(conversationId, latestCreatedAt);

  if (
    report.global_updated ||
    report.topics_updated.length > 0 ||
    report.topics_created.length > 0 ||
    report.short_term_updated.length > 0 ||
    report.promoted.length > 0
  ) {
    console.log(
      `[memory] 已从对话 ${conversationId} 提取记忆: global=${report.global_updated}, updated=[${report.topics_updated.join(',')}], created=[${report.topics_created.join(',')}], shortTerm=[${report.short_term_updated.join(',')}], promoted=${report.promoted.length}`,
    );
    onUpdated?.();
  }
  return report;
}

/**
 * 用户在 conversationId 发出新消息时调用：
 * 若存在另一个先前活跃的会话 prevId，则后台异步提取 prevId，不阻塞当前对话。
 */
export function notifyConversationMessageStarted(
  conversationId: string,
  onUpdated?: () => void,
): void {
  if (!conversationId) return;

  const prevId = dbs.getAppSetting(MEMORY_LAST_ACTIVE_CONV_SETTING);
  dbs.setAppSetting(MEMORY_LAST_ACTIVE_CONV_SETTING, conversationId);

  if (!isMemoryEnabled()) return;
  if (!prevId || prevId === conversationId) return;

  void enqueueMemoryJob(() => runConversationExtraction(prevId, onUpdated)).catch((e) => {
    console.warn(`[memory] 后台提取对话 ${prevId} 记忆失败:`, e);
  });
}

/**
 * 某会话的一轮回复保存完成后调用：
 * 若用户在该会话生成期间已切到另一个会话开始新对话（last_active !== conversationId），
 * 此时再补做一次该会话的后台提取，避免漏掉最后一轮尚未完成的回复。
 */
export function notifyConversationTurnCompleted(
  conversationId: string,
  onUpdated?: () => void,
): void {
  if (!conversationId || !isMemoryEnabled()) return;
  const lastActiveId = dbs.getAppSetting(MEMORY_LAST_ACTIVE_CONV_SETTING);
  if (!lastActiveId || lastActiveId === conversationId) return;

  void enqueueMemoryJob(() => runConversationExtraction(conversationId, onUpdated)).catch((e) => {
    console.warn(`[memory] 补提取对话 ${conversationId} 记忆失败:`, e);
  });
}

// ---------------------------------------------------------------------------
// 生命周期维护（1 个月轻度压缩 / 3 个月深度压缩 / 6 个月直接删除）
// ---------------------------------------------------------------------------

export async function runMemoryMaintenanceTask(
  options: { force?: boolean; onUpdated?: () => void } = {},
): Promise<memory.MemoryMaintenanceReport | null> {
  const { force = false, onUpdated } = options;
  if (!force && !isMemoryEnabled()) return null;

  const now = Date.now();
  if (!force) {
    const lastAt = getLastMaintenanceAt();
    if (lastAt !== null && now - lastAt < MAINTENANCE_INTERVAL_MS) {
      return null;
    }
  }

  return enqueueMemoryJob(async () => {
    const model = resolveMemoryModel();
    const caller = model ? createMemoryLlmCaller(model) : null;
    const report = await memory.runMemoryMaintenanceAt(memory.memoryRoot(), caller, { now: Date.now() });

    // 无失败项时推进巡检时间戳；若压缩因网络/模型失败，保留下次巡检重试机会
    if (report.failed.length === 0) {
      dbs.setAppSetting(MEMORY_LAST_MAINTENANCE_AT_SETTING, String(report.checked_at));
    }

    if (
      report.compressed_stage1.length > 0 ||
      report.compressed_stage2.length > 0 ||
      report.deleted.length > 0 ||
      report.pruned_short_term > 0
    ) {
      console.log(
        `[memory] 生命周期维护完成: stage1=[${report.compressed_stage1.join(',')}], stage2=[${report.compressed_stage2.join(',')}], deleted=[${report.deleted.join(',')}], prunedShortTerm=${report.pruned_short_term}`,
      );
      onUpdated?.();
    }
    return report;
  });
}

export function startMemoryMaintenanceScheduler(onUpdated?: () => void): () => void {
  const runSafe = () => {
    void runMemoryMaintenanceTask({ force: false, onUpdated }).catch((e) => {
      console.warn('[memory] 定时生命周期维护失败:', e);
    });
  };

  const startupTimer = setTimeout(runSafe, MAINTENANCE_STARTUP_DELAY_MS);
  const pollTimer = setInterval(runSafe, MAINTENANCE_POLL_MS);

  return () => {
    clearTimeout(startupTimer);
    clearInterval(pollTimer);
  };
}
