// =============================================================================
// Quick-Chat Worker — 云端分层记忆引擎与编排服务（Cloudflare D1）
// =============================================================================
// 与桌面端 electron/memory.ts 核心分层、量化晋升与动态衰减规则完全对齐：
//   - memory_global：用户基础信息 + 回复风格偏好，始终注入，不衰减
//   - memory_topics + memory_short_term_items：
//       * 两级短期观察池（候选主题 + 主题内短期条目）→ 次数×有效深度×时间衰减评分 ≥ 3.0 升级长期
//       * 系统提示词注入 Top 5 近期活跃脉络（严格约束不强行串台/跑题）
//       * 长期主题按 reinforce_count 动态拉长 30/90/180 天压缩与删除窗口
// 适配 Cloudflare Workers 生命周期：
//   - 后台提取通过 ctx.waitUntil() 绑定到请求生命周期
//   - 定时维护通过 Workers Cron Trigger (scheduled) 自动触发
// =============================================================================

import { completeMemoryPrompt, type AiModelConfig } from './ai.js';
import {
  deleteMemoryTopicDb,
  getAppSettingRaw,
  getCompletedMessagesAfter,
  getConversationMemoryState,
  getModelConfigsRaw,
  listMemoryTopicsDb,
  readAllMemoryTopicsDb,
  readGlobalMemoryDb,
  readMemoryTopicDb,
  setAppSetting,
  setConversationLoadedMemoryTopics,
  setConversationMemoryExtractedAt,
  upsertMemoryTopicDb,
  writeGlobalMemoryDb,
} from './db.js';
import type {
  GlobalMemory,
  MemoryExtractionReport,
  MemoryMaintenanceReport,
  MemoryOverview,
  MemorySettingsState,
  MemoryTier,
  MemoryTopic,
  RecentMemorySignal,
  ShortTermMemoryItem,
  TopicDecayThresholds,
} from './types.js';

export const DAY_MS = 24 * 60 * 60 * 1000;
export const MEMORY_STAGE1_IDLE_MS = 30 * DAY_MS;
export const MEMORY_STAGE2_IDLE_MS = 90 * DAY_MS;
export const MEMORY_DELETE_IDLE_MS = 180 * DAY_MS;

export const SHORT_TERM_PROMOTION_THRESHOLD = 3.0;
export const SHORT_TERM_HALF_LIFE_MS = 14 * DAY_MS;
export const SHORT_TERM_EXPIRE_IDLE_MS = 21 * DAY_MS;
export const SHORT_TERM_MIN_ACTIVE_SCORE = 0.35;
export const MAX_SHORT_TERM_ITEMS_PER_TOPIC = 8;
export const MAX_RECENT_SIGNALS_IN_PROMPT = 5;
export const PER_TURN_EFFECTIVE_CHAR_CAP = 400;
export const MAX_DYNAMIC_DECAY_MULTIPLIER = 3.0;
export const REINFORCE_TOUCH_COOLDOWN_MS = DAY_MS;

const MAINTENANCE_INTERVAL_MS = 24 * 60 * 60 * 1000;
const TOUCH_DEBOUNCE_MS = 60_000;
const MAX_EXTRACTION_MESSAGES = 40;
const MAX_EXTRACTION_MSG_CHARS = 2000;
const MAX_EXTRACTION_TOTAL_CHARS = 16000;
const MAX_TOPICS_PER_EXTRACTION = 3;
const MAX_STORED_CONVERSATION_IDS = 8;
const MAX_CATALOG_TOPICS_IN_EXTRACTION = 40;

export const MEMORY_ENABLED_SETTING = 'memory_enabled';
export const MEMORY_MODEL_ID_SETTING = 'memory_model_id';
export const MEMORY_LAST_ACTIVE_CONV_SETTING = 'memory_last_active_conversation_id';
export const MEMORY_LAST_MAINTENANCE_AT_SETTING = 'memory_last_maintenance_at';

export interface MemoryLlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export type MemoryLlmCaller = (messages: MemoryLlmMessage[]) => Promise<string>;

export interface ConversationEngagement {
  userTurns: number;
  effectiveUserChars: number;
}

export interface ChatMemoryContext {
  enabled: boolean;
  getSnapshot: () => Promise<{
    globalContent: string;
    loadedTopics: Array<{
      id: string;
      name: string;
      content: string;
      shortTerm?: ShortTermMemoryItem[];
    }>;
    unloadedTopics: Array<{ id: string; name: string; description: string }>;
    recentDiscussions: RecentMemorySignal[];
  }>;
  loadTopics: (requestedIds: string[]) => Promise<{
    loaded: Array<{ id: string; name: string; content: string }>;
    missing: string[];
  }>;
}

const SECRET_PATTERNS: RegExp[] = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /\b(?:sk|pk|rk|tvly|ghp|gho|ghu|ghs|glpat|xox[baprs]|AIza)[A-Za-z0-9_\-]{12,}\b/g,
  /\bBearer\s+[A-Za-z0-9._\-]{20,}\b/gi,
];

export function redactSensitiveText(text: string): string {
  let result = text;
  for (const pattern of SECRET_PATTERNS) {
    result = result.replace(pattern, '[REDACTED]');
  }
  return result;
}

function roundScore(value: number): number {
  return Math.round(value * 100) / 100;
}

export function isValidTopicId(id: string): boolean {
  return (
    id.length > 0 &&
    id.length <= 64 &&
    !id.startsWith('.') &&
    Array.from(id).every((c) => /[A-Za-z0-9]/.test(c) || c === '-' || c === '_')
  );
}

export function slugifyTopicId(raw: string): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .split('')
    .map((c) => (/[a-z0-9]/.test(c) || c === '-' || c === '_' ? c : '-'))
    .join('')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '')
    .slice(0, 48);

  if (isValidTopicId(cleaned)) return cleaned;
  // 确定性短哈希（纯 Web 实现）
  let hash = 2166136261;
  const src = raw.trim() || String(Date.now());
  for (let i = 0; i < src.length; i++) {
    hash ^= src.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `topic-${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

function deriveFallbackDescription(body: string, shortTerm?: ShortTermMemoryItem[]): string {
  const firstLine = body
    .split('\n')
    .map((line) => line.replace(/^#+\s*/, '').replace(/^[-*]\s*/, '').trim())
    .find((line) => line.length > 0);
  if (firstLine) return firstLine.slice(0, 80);
  const firstShort = shortTerm?.[0];
  if (firstShort) {
    return (firstShort.summary || firstShort.title).slice(0, 80);
  }
  return '';
}

function sanitizeShortTermItem(item: ShortTermMemoryItem): ShortTermMemoryItem {
  return {
    ...item,
    title: redactSensitiveText(item.title).trim(),
    summary: redactSensitiveText(item.summary).trim(),
    score: roundScore(item.score),
    conversation_ids: Array.from(
      new Set((item.conversation_ids ?? []).map((s) => String(s ?? '').trim()).filter(Boolean)),
    ).slice(-MAX_STORED_CONVERSATION_IDS),
  };
}

// ---------------------------------------------------------------------------
// 量化评分、短期衰减与长期动态衰减算法
// ---------------------------------------------------------------------------

export const SHORT_TERM_SESSION_BASE_SCORE = 1.15;
export const MAX_SESSION_DEPTH_BONUS = 2.0;

export function computeSessionDepthBonus(userTurns: number, effectiveUserChars: number): number {
  const turns = Math.max(1, Math.floor(userTurns));
  const chars = Math.max(0, effectiveUserChars);
  const turnPart = 0.25 * Math.max(0, turns - 1);
  const charPart = 0.6 * Math.min(chars / 500, 2.0);
  return roundScore(Math.min(MAX_SESSION_DEPTH_BONUS, turnPart + charPart));
}

export function computeDecayedScore(score: number, lastSeenAt: number, now: number): number {
  if (!Number.isFinite(score) || score <= 0) return 0;
  const elapsedMs = Math.max(0, now - lastSeenAt);
  if (elapsedMs === 0) return roundScore(score);
  const decayFactor = Math.pow(0.5, elapsedMs / SHORT_TERM_HALF_LIFE_MS);
  return roundScore(score * decayFactor);
}

export function isShortTermItemExpired(item: ShortTermMemoryItem, now: number): boolean {
  const idleMs = Math.max(0, now - item.last_seen_at);
  if (idleMs >= SHORT_TERM_EXPIRE_IDLE_MS) return true;
  return computeDecayedScore(item.score, item.last_seen_at, now) < SHORT_TERM_MIN_ACTIVE_SCORE;
}

export function pruneExpiredShortTermItems(
  items: ShortTermMemoryItem[],
  now: number,
): { active: ShortTermMemoryItem[]; prunedCount: number } {
  const active: ShortTermMemoryItem[] = [];
  let prunedCount = 0;
  for (const item of items) {
    if (isShortTermItemExpired(item, now)) {
      prunedCount += 1;
    } else {
      active.push(item);
    }
  }
  return { active, prunedCount };
}

export function computeTopicDecayThresholds(reinforceCount: number): TopicDecayThresholds {
  const safeCount = Number.isFinite(reinforceCount) ? Math.max(0, Math.floor(reinforceCount)) : 0;
  const rawMultiplier = 1 + 0.45 * Math.log(1 + safeCount);
  const multiplier = Math.round(Math.min(MAX_DYNAMIC_DECAY_MULTIPLIER, rawMultiplier) * 100) / 100;
  return {
    multiplier,
    stage1IdleMs: Math.round(MEMORY_STAGE1_IDLE_MS * multiplier),
    stage2IdleMs: Math.round(MEMORY_STAGE2_IDLE_MS * multiplier),
    deleteIdleMs: Math.round(MEMORY_DELETE_IDLE_MS * multiplier),
  };
}

function capShortTermItems(items: ShortTermMemoryItem[], now: number): ShortTermMemoryItem[] {
  if (items.length <= MAX_SHORT_TERM_ITEMS_PER_TOPIC) return items;
  return [...items]
    .sort((a, b) => {
      const scoreDiff =
        computeDecayedScore(b.score, b.last_seen_at, now) -
        computeDecayedScore(a.score, a.last_seen_at, now);
      if (Math.abs(scoreDiff) > 0.001) return scoreDiff;
      return b.last_seen_at - a.last_seen_at;
    })
    .slice(0, MAX_SHORT_TERM_ITEMS_PER_TOPIC);
}

export function collectRecentMemorySignals(
  topics: MemoryTopic[],
  options: { now?: number; limit?: number; excludeTopicIds?: Iterable<string> } = {},
): RecentMemorySignal[] {
  const now = options.now ?? Date.now();
  const limit = options.limit ?? MAX_RECENT_SIGNALS_IN_PROMPT;
  const excluded = new Set(options.excludeTopicIds ?? []);
  const signals: Array<RecentMemorySignal & { liveScore: number }> = [];

  for (const topic of topics) {
    if (excluded.has(topic.id)) continue;
    for (const item of topic.short_term) {
      if (isShortTermItemExpired(item, now)) continue;
      const liveScore = computeDecayedScore(item.score, item.last_seen_at, now);
      signals.push({
        topic_id: topic.id,
        topic_name: topic.name,
        topic_tier: topic.tier,
        item_id: item.id,
        title: item.title,
        summary: item.summary,
        session_count: item.session_count,
        score: liveScore,
        last_seen_at: item.last_seen_at,
        liveScore,
      });
    }
  }

  signals.sort((a, b) => {
    if (Math.abs(b.liveScore - a.liveScore) > 0.001) return b.liveScore - a.liveScore;
    return b.last_seen_at - a.last_seen_at;
  });

  return signals.slice(0, limit).map(({ liveScore: _live, ...signal }) => signal);
}

function formatRelativeAgeLabel(timestamp: number, now: number): string {
  const diffMs = Math.max(0, now - timestamp);
  const hours = Math.floor(diffMs / (60 * 60 * 1000));
  if (hours < 24) return '今天';
  const days = Math.floor(hours / 24);
  if (days === 1) return '昨天';
  return `${days} 天前`;
}

export function formatTopicContentForPrompt(
  topic: { content: string; short_term?: ShortTermMemoryItem[] },
  now = Date.now(),
): string {
  const longTerm = topic.content.trim();
  const activeShortTerm = (topic.short_term ?? []).filter((item) => !isShortTermItemExpired(item, now));

  if (activeShortTerm.length === 0) {
    return longTerm;
  }

  const shortLines = activeShortTerm
    .slice()
    .sort((a, b) => b.last_seen_at - a.last_seen_at)
    .map((item) => {
      const age = formatRelativeAgeLabel(item.last_seen_at, now);
      const summary = item.summary.trim();
      const base = `- ${item.title}（近期提及 ${item.session_count} 次，${age}）`;
      return summary ? `${base}：${summary}` : base;
    });

  if (!longTerm) {
    return ['#### Recent Short-Term Threads', ...shortLines].join('\n');
  }

  return [
    '#### Long-Term Memory',
    longTerm,
    '',
    '#### Recent Short-Term Threads',
    ...shortLines,
  ].join('\n');
}

// ---------------------------------------------------------------------------
// 配置与 CRUD 封装
// ---------------------------------------------------------------------------

export async function isMemoryEnabled(db: D1Database): Promise<boolean> {
  const raw = await getAppSettingRaw(db, MEMORY_ENABLED_SETTING);
  if (raw === null) return true;
  return raw !== 'false' && raw !== '0';
}

export async function setMemoryEnabled(db: D1Database, enabled: boolean): Promise<void> {
  await setAppSetting(db, MEMORY_ENABLED_SETTING, enabled ? 'true' : 'false');
}

export async function getMemoryModelId(db: D1Database): Promise<string | null> {
  return getAppSettingRaw(db, MEMORY_MODEL_ID_SETTING);
}

export async function setMemoryModelId(db: D1Database, modelId: string | null): Promise<void> {
  await setAppSetting(db, MEMORY_MODEL_ID_SETTING, modelId?.trim() ?? '');
}

export async function getLastMaintenanceAt(db: D1Database): Promise<number | null> {
  const raw = await getAppSettingRaw(db, MEMORY_LAST_MAINTENANCE_AT_SETTING);
  if (!raw) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export async function getMemorySettings(db: D1Database): Promise<MemorySettingsState> {
  const [enabled, modelId, lastMaintenanceAt] = await Promise.all([
    isMemoryEnabled(db),
    getMemoryModelId(db),
    getLastMaintenanceAt(db),
  ]);
  return { enabled, modelId, lastMaintenanceAt };
}

export async function resolveMemoryModel(
  db: D1Database,
  encryptionKey?: string,
): Promise<AiModelConfig | null> {
  const models = await getModelConfigsRaw(db, encryptionKey);
  if (models.length === 0) return null;

  const configuredId = await getMemoryModelId(db);
  if (configuredId) {
    const matched = models.find((m) => m.id === configuredId && m.api_key.trim().length > 0);
    if (matched) return matched;
  }

  const defaultModel = models.find((m) => m.is_default && m.api_key.trim().length > 0);
  if (defaultModel) return defaultModel;

  return models.find((m) => m.api_key.trim().length > 0) ?? null;
}

export async function getMemoryOverview(db: D1Database): Promise<MemoryOverview> {
  const [global, topics] = await Promise.all([readGlobalMemoryDb(db), listMemoryTopicsDb(db)]);
  return {
    root: 'cloud://memory',
    global,
    topics,
  };
}

export async function saveGlobalMemory(
  db: D1Database,
  content: string,
  now = Date.now(),
): Promise<GlobalMemory> {
  const sanitized = redactSensitiveText(content).trim();
  return writeGlobalMemoryDb(db, sanitized, now);
}

export async function saveMemoryTopic(
  db: D1Database,
  input: {
    id?: string;
    name: string;
    description: string;
    content: string;
    tier?: MemoryTier;
    reinforce_count?: number;
    short_term?: ShortTermMemoryItem[];
  },
  options: { now?: number; touchLastUsed?: boolean; resetCompression?: boolean } = {},
): Promise<MemoryTopic> {
  const now = options.now ?? Date.now();
  const touchLastUsed = options.touchLastUsed ?? true;
  const resetCompression = options.resetCompression ?? true;

  const trimmedName = input.name.trim();
  const id = input.id ? input.id.trim() : slugifyTopicId(trimmedName);
  if (!isValidTopicId(id)) {
    throw new Error(`非法的记忆主题 ID: ${id}`);
  }

  const existing = await readMemoryTopicDb(db, id);
  const sanitizedContent = redactSensitiveText(input.content).trim();
  const sanitizedDescription = redactSensitiveText(input.description).trim();
  const nextShortTerm = (input.short_term ?? existing?.short_term ?? []).map(sanitizeShortTermItem);
  const resolvedTier: MemoryTier =
    input.tier ?? (sanitizedContent.length > 0 ? 'long_term' : existing?.tier ?? 'long_term');
  const resolvedReinforceCount =
    input.reinforce_count !== undefined
      ? Math.max(0, Math.floor(input.reinforce_count))
      : existing?.reinforce_count ?? 0;

  const next: MemoryTopic = {
    id,
    name: trimmedName || existing?.name || id,
    description: sanitizedDescription || deriveFallbackDescription(sanitizedContent, nextShortTerm),
    tier: resolvedTier,
    reinforce_count: resolvedReinforceCount,
    short_term_count: nextShortTerm.length,
    created_at: existing?.created_at ?? now,
    updated_at: now,
    last_used_at: touchLastUsed ? now : existing?.last_used_at ?? now,
    compression_stage: resetCompression ? 0 : existing?.compression_stage ?? 0,
    compressed_at: resetCompression ? null : existing?.compressed_at ?? null,
    path: `cloud://memory/topics/${id}.md`,
    content: sanitizedContent,
    short_term: nextShortTerm,
  };

  return upsertMemoryTopicDb(db, next);
}

export async function deleteShortTermItem(
  db: D1Database,
  topicId: string,
  itemId: string,
  options: { now?: number } = {},
): Promise<MemoryTopic | null> {
  const existing = await readMemoryTopicDb(db, topicId);
  if (!existing) return null;

  const remaining = existing.short_term.filter((item) => item.id !== itemId);
  if (remaining.length === existing.short_term.length) {
    return existing;
  }

  if (existing.tier === 'short_term' && !existing.content.trim() && remaining.length === 0) {
    await deleteMemoryTopicDb(db, topicId);
    return null;
  }

  return upsertMemoryTopicDb(db, {
    ...existing,
    updated_at: options.now ?? Date.now(),
    short_term: remaining,
    short_term_count: remaining.length,
  });
}

export async function promoteShortTermItem(
  db: D1Database,
  topicId: string,
  itemId: string,
  callLlm: MemoryLlmCaller | null,
  options: { now?: number } = {},
): Promise<MemoryTopic | null> {
  const existing = await readMemoryTopicDb(db, topicId);
  if (!existing) return null;

  const target = existing.short_term.find((item) => item.id === itemId);
  if (!target) return existing;

  const now = options.now ?? Date.now();
  const remaining = existing.short_term.filter((item) => item.id !== itemId);
  const promotedFacts = [target.summary ? `${target.title}：${target.summary}` : target.title];
  const merged = await consolidateIntoLongTerm(existing, target, promotedFacts, undefined, callLlm);

  return saveMemoryTopic(
    db,
    {
      id: existing.id,
      name: existing.name,
      description: merged.description,
      content: merged.content,
      tier: 'long_term',
      reinforce_count: existing.reinforce_count + 1,
      short_term: remaining,
    },
    { now, touchLastUsed: true, resetCompression: true },
  );
}

export async function touchMemoryTopicsUsed(
  db: D1Database,
  requestedKeys: string[],
  now = Date.now(),
): Promise<{ loaded: MemoryTopic[]; missing: string[] }> {
  const allMeta = await listMemoryTopicsDb(db);
  const loaded: MemoryTopic[] = [];
  const missing: string[] = [];
  const seenIds = new Set<string>();

  for (const rawKey of requestedKeys) {
    const key = rawKey.trim();
    if (!key) continue;
    const lower = key.toLowerCase();
    const matched = allMeta.find(
      (t) => t.id.toLowerCase() === lower || t.name.toLowerCase() === lower,
    );
    if (!matched) {
      missing.push(key);
      continue;
    }
    if (seenIds.has(matched.id)) continue;
    seenIds.add(matched.id);

    const topic = await readMemoryTopicDb(db, matched.id);
    if (!topic) {
      missing.push(key);
      continue;
    }

    const shouldReinforce =
      topic.tier === 'long_term' &&
      (now - topic.last_used_at >= REINFORCE_TOUCH_COOLDOWN_MS || topic.compression_stage > 0);

    const updated: MemoryTopic = {
      ...topic,
      last_used_at: now,
      compression_stage: 0,
      compressed_at: null,
      reinforce_count: shouldReinforce ? topic.reinforce_count + 1 : topic.reinforce_count,
    };
    await upsertMemoryTopicDb(db, updated);
    loaded.push(updated);
  }

  return { loaded, missing };
}

// ---------------------------------------------------------------------------
// 系统提示词构建
// ---------------------------------------------------------------------------

export function buildMemorySystemPrompt(params: {
  globalContent: string;
  loadedTopics: Array<{
    id: string;
    name: string;
    content: string;
    shortTerm?: ShortTermMemoryItem[];
  }>;
  unloadedTopics: Array<{ id: string; name: string; description: string }>;
  recentDiscussions?: RecentMemorySignal[];
  now?: number;
}): string | null {
  const now = params.now ?? Date.now();
  const globalText = params.globalContent.trim();
  const loaded = params.loadedTopics
    .map((topic) => ({
      id: topic.id,
      name: topic.name,
      formatted: formatTopicContentForPrompt(
        { content: topic.content, short_term: topic.shortTerm },
        now,
      ),
    }))
    .filter((t) => t.formatted.length > 0);
  const unloaded = params.unloadedTopics;
  const recent = (params.recentDiscussions ?? []).slice(0, MAX_RECENT_SIGNALS_IN_PROMPT);

  if (!globalText && loaded.length === 0 && unloaded.length === 0 && recent.length === 0) {
    return null;
  }

  const sections: string[] = [];

  if (globalText) {
    sections.push(
      [
        '## Global User Memory',
        '',
        "The following describes the user's stable background and preferred response style.",
        '- **Response style & presentation preferences** (e.g., thorough end-to-end walkthroughs connecting the whole flow, helpful diagrams/illustrations, tone, structure): apply them silently and consistently to shape *how* you answer the current question.',
        "- **Background facts**: treat them as passive context. Stay strictly centered on the current conversation's topic—never derail an answer by forcing unrelated background facts, cross-domain analogies (such as forcibly bringing up Java when the user is learning Python), or abruptly mentioning unrelated projects.",
        '- Apply memory naturally without announcing "according to my memory" unless asked. If the current conversation contradicts memory, always follow the current conversation.',
        '',
        globalText,
      ].join('\n'),
    );
  }

  if (recent.length > 0) {
    const recentLines = recent.map((sig) => {
      const age = formatRelativeAgeLabel(sig.last_seen_at, now);
      const summary = sig.summary.trim();
      const head = `- [${sig.topic_id}] ${sig.title}（近期提及 ${sig.session_count} 次，${age}）`;
      return summary ? `${head}：${summary}` : head;
    });
    const recentHeader = [
      '## Recent Discussion Signals (Top 5 Short-Term Memory)',
      '',
      'These are up to 5 topics the user has recently discussed in other sessions, shown solely for passive continuity awareness.',
      "- **Strict relevance boundary**: Do NOT bring up, reference, or weave any of these into your reply unless the user's current message directly overlaps with or explicitly continues that topic.",
      "- **Never force cross-topic links**: Do not shoehorn analogies from unrelated prior topics (e.g., comparing Python to Java unprompted) or suddenly mention the user's other ongoing projects. Keep your output 100% focused on answering the current question thoroughly.",
    ];
    if (unloaded.length > 0) {
      recentHeader.push(
        '- Only when the current message directly relates to one of these signals AND its topic ID is listed in the topic catalog below, call `load_memory` to inspect full details first.',
      );
    }
    sections.push([...recentHeader, '', ...recentLines].join('\n'));
  }

  if (loaded.length > 0) {
    const blocks = loaded.map((topic) => `### ${topic.name} (${topic.id})\n${topic.formatted}`);
    sections.push(
      [
        '## Active Topic Memory',
        '',
        "These topic memories are already loaded for the current conversation. Draw on them only where directly helpful to the user's current question—do not force unrelated details or drift away from the current discussion, and do not reload them unless needed.",
        '',
        blocks.join('\n\n'),
      ].join('\n'),
    );
  }

  if (unloaded.length > 0) {
    const catalogLines = unloaded.map((topic) => {
      const desc = topic.description.trim() || topic.name;
      return `- ${topic.id} (${topic.name}): ${desc}`;
    });
    sections.push(
      [
        '## Available Memory Topics',
        '',
        "Additional long-term topic memories are listed below. ONLY when the user's current message directly and clearly relates to one or more of these topics, call the `load_memory` tool with the matching topic ID(s) to read their details before answering. Do not load unrelated topics or pull them in for unprompted analogies.",
        '',
        ...catalogLines,
      ].join('\n'),
    );
  }

  return sections.join('\n\n');
}

export async function createChatMemoryContext(
  db: D1Database,
  conversationId: string | null,
  ctx?: Pick<ExecutionContext, 'waitUntil'>,
): Promise<ChatMemoryContext> {
  const enabled = await isMemoryEnabled(db);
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
      const [globalMem, allTopics, state] = await Promise.all([
        readGlobalMemoryDb(db),
        readAllMemoryTopicsDb(db),
        conversationId ? getConversationMemoryState(db, conversationId) : Promise.resolve(null),
      ]);

      const persistedIds = new Set(state?.loaded_memory_topics ?? []);
      const loadedTopics: Array<{
        id: string;
        name: string;
        content: string;
        shortTerm?: ShortTermMemoryItem[];
      }> = [];
      const loadedIds = new Set<string>();
      const unloadedTopics: Array<{ id: string; name: string; description: string }> = [];
      const idsToRefresh: string[] = [];
      const now = Date.now();

      for (const topic of allTopics) {
        const activeShort = pruneExpiredShortTermItems(topic.short_term, now).active;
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

      const recentDiscussions = collectRecentMemorySignals(allTopics, {
        now,
        excludeTopicIds: loadedIds,
      });

      if (idsToRefresh.length > 0) {
        const refreshPromise = touchMemoryTopicsUsed(db, idsToRefresh, now).catch((e) => {
          console.error(
            JSON.stringify({
              message: 'memory touch refresh failed',
              error: e instanceof Error ? e.message : String(e),
            }),
          );
        });
        if (ctx) {
          ctx.waitUntil(refreshPromise);
        } else {
          await refreshPromise;
        }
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
      const result = await touchMemoryTopicsUsed(db, requestedIds, now);
      if (result.loaded.length > 0 && conversationId) {
        const state = await getConversationMemoryState(db, conversationId);
        const merged = [
          ...(state?.loaded_memory_topics ?? []),
          ...result.loaded.map((t) => t.id),
        ];
        await setConversationLoadedMemoryTopics(db, conversationId, merged);
      }
      return {
        loaded: result.loaded.map((t) => ({
          id: t.id,
          name: t.name,
          content: formatTopicContentForPrompt(t, now),
        })),
        missing: result.missing,
      };
    },
  };
}

// ---------------------------------------------------------------------------
// 后台记忆提取、短期累计与达标晋升合并
// ---------------------------------------------------------------------------

export function cleanMessageForMemory(content: string): string {
  return content
    .replace(/<!--\s*skill-context:[\s\S]*?-->/g, ' ')
    .replace(/<!--\s*attachments:[\s\S]*?-->/g, ' ')
    .replace(/<!--\s*image-descriptions:[\s\S]*?-->/g, ' ')
    .replace(
      /!\[[^\]]*\]\((?:data:image\/[^)]+|qc-attachment:\/\/[^)]+|https?:\/\/[^)]+\/api\/attachments\/[^)]+)\)/g,
      '[图片]',
    )
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function measureConversationEngagement(
  messages: Array<{ role: string; content: string }>,
): ConversationEngagement {
  let userTurns = 0;
  let effectiveUserChars = 0;

  for (const msg of messages) {
    if (msg.role !== 'user') continue;
    const cleaned = cleanMessageForMemory(msg.content)
      .replace(/```[\s\S]*?```/g, ' [代码] ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned) continue;
    userTurns += 1;
    effectiveUserChars += Math.min(cleaned.length, PER_TURN_EFFECTIVE_CHAR_CAP);
  }

  return { userTurns, effectiveUserChars };
}

export function formatConversationForExtraction(
  messages: Array<{ role: string; content: string }>,
): string | null {
  const usable = messages
    .filter((m) => m.role === 'user' || m.role === 'assistant')
    .map((m) => ({
      role: m.role,
      content: cleanMessageForMemory(m.content),
    }))
    .filter((m) => m.content.length > 0);

  if (!usable.some((m) => m.role === 'user') || usable.length === 0) {
    return null;
  }

  const recent = usable.slice(-MAX_EXTRACTION_MESSAGES);
  const formattedLines: string[] = [];
  let totalChars = 0;

  for (let i = recent.length - 1; i >= 0; i--) {
    const msg = recent[i];
    const roleLabel = msg.role === 'user' ? 'User' : 'Assistant';
    const clipped =
      msg.content.length > MAX_EXTRACTION_MSG_CHARS
        ? `${msg.content.slice(0, MAX_EXTRACTION_MSG_CHARS)}…[已截断]`
        : msg.content;
    const entry = `${roleLabel}: ${clipped}`;
    if (totalChars + entry.length > MAX_EXTRACTION_TOTAL_CHARS && formattedLines.length > 0) {
      break;
    }
    formattedLines.unshift(entry);
    totalChars += entry.length;
  }

  return formattedLines.join('\n\n') || null;
}

export function parseJsonFromLlmOutput<T = Record<string, unknown>>(raw: string): T | null {
  const withoutThink = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  if (!withoutThink) return null;

  const candidates: string[] = [];
  const fenced = withoutThink.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) candidates.push(fenced[1].trim());
  candidates.push(withoutThink);

  const firstBrace = withoutThink.indexOf('{');
  const lastBrace = withoutThink.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    candidates.push(withoutThink.slice(firstBrace, lastBrace + 1));
  }

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as T;
      }
    } catch {
      // try next
    }
  }
  return null;
}

interface ExtractionTopicOp {
  action?: string;
  id?: string;
  name?: string;
  description?: string;
  content?: string;
  new_facts?: string[];
  short_term_id?: string;
  short_term_title?: string;
  summary?: string;
  focus?: 'primary' | 'secondary' | string;
  explicit_remember?: boolean;
}

interface ExtractionPlan {
  should_update?: boolean;
  global_memory?: string | null;
  topic_updates?: ExtractionTopicOp[];
}

interface MergedTopicPayload {
  description?: string;
  content?: string;
}

function buildExtractionMessages(
  transcript: string,
  globalContent: string,
  topics: MemoryTopic[],
  now: number,
): MemoryLlmMessage[] {
  const topicCatalog =
    topics.length > 0
      ? topics
          .slice(0, MAX_CATALOG_TOPICS_IN_EXTRACTION)
          .map((t) => {
            const tierLabel = t.tier === 'long_term' ? '长期' : '观察中';
            const header = `- ${t.id} (${t.name}) [${tierLabel}]: ${t.description || t.name}`;
            const activeShort = t.short_term.filter((item) => !isShortTermItemExpired(item, now));
            if (activeShort.length === 0) return header;
            const shortSummary = activeShort
              .map((item) => `[${item.id}] ${item.title}(已提${item.session_count}次)`)
              .join('; ');
            return `${header}\n  短期条目: ${shortSummary}`;
          })
          .join('\n')
      : '(暂无已有主题)';

  return [
    {
      role: 'system',
      content: [
        '你是一个分层个人记忆整理助手。请分析用户刚结束的一段对话，提取有价值的全局偏好或主题讨论记录。',
        '',
        '## 记忆分层规则',
        '1. **全局记忆（global_memory）**：严格克制！只存放长期稳定的「用户基础信息」（如身份/职业/常用系统与设备）和「回复风格偏好」（如希望详细串联完整流程、配合图示讲解、语言与排版习惯）。绝不把具体项目、具体游戏、某次学习内容塞进全局记忆。',
        '2. **主题与短期观察（topic_updates）**：系统为每个主题维护「短期观察池 → 自动量化晋升长期记忆」机制。',
        '   - **优先复用已有主题**：无论是 `[长期]` 还是 `[观察中]` 主题，只要对话属于该主题，必须填写精确的已有 `id`，禁止拆出近义重复主题。',
        '   - **低门槛记录短期观察**：只要用户围绕某个具体主题（项目、技术栈、学习方向、游戏、工具链、长期兴趣等）进行了有实质内容的讨论，都可以记录进 `topic_updates`，无需在单次对话就判断是否值得长期记住——系统会根据跨会话次数与讨论深度自动升级。',
        '   - **优先复用已有短期条目**：如果本次讨论延续了该主题下某个已有短期条目，必须填写精确的 `short_term_id`；否则创建简短小写英文 kebab-case 的 `short_term_id`、`short_term_title` 与 1~2 句 `summary`。',
        '   - **`focus`**：主要讨论对象填 `"primary"`，顺带提及填 `"secondary"`。',
        '   - **`explicit_remember`**：仅当用户明确要求“记住这个/以后都按这个来”或给出高度确定的核心既定事实/长期设定时填 `true`（立即晋升长期）；普通讨论/学习/排查填 `false`，交给系统自动累计升级。',
        '',
        '## 严禁写入的内容',
        '- 纯打招呼/寒暄、一次性查天气/汇率/简单字词翻译、偶发无上下文报错、AI 自己的臆测。',
        '- 任何敏感凭据：API Key、密码、Token、私钥、手机号、证件号、银行卡号。',
        '- 如果本轮对话没有任何值得记录的新信息，直接返回 `{"should_update": false}`。',
        '',
        '## 输出格式（必须只输出合法 JSON，不要附带任何额外解释）',
        '{',
        '  "should_update": true,',
        '  "global_memory": "若全局记忆有新增或修改，输出整理去重后的完整 Markdown 正文（分「## 用户基础信息」和「## 回复风格偏好」）；无变化则填 null",',
        '  "topic_updates": [',
        '    {',
        '      "id": "已有主题精确 id，或新建简短小写 kebab-case slug（如 quick-chat、python）",',
        '      "name": "主题显示名称",',
        '      "description": "一句话概括该主题记录的内容",',
        '      "short_term_id": "已有短期条目精确 id，或新建 kebab-case slug",',
        '      "short_term_title": "简短子话题标题（如：记忆层分级优化）",',
        '      "summary": "1~2 句精炼概括本次讨论的核心关注点或最新进展",',
        '      "new_facts": ["可选：本次明确出现的关键事实或决策要点"],',
        '      "focus": "primary",',
        '      "explicit_remember": false',
        '    }',
        '  ]',
        '}',
      ].join('\n'),
    },
    {
      role: 'user',
      content: [
        '### 当前全局记忆（global.md）',
        globalContent.trim() || '(空)',
        '',
        '### 现有主题目录与短期观察条目',
        topicCatalog,
        '',
        '### 待分析对话',
        transcript,
      ].join('\n'),
    },
  ];
}

function buildTopicMergeMessages(
  existing: { id: string; name: string; description: string; content: string },
  promotedItem: ShortTermMemoryItem,
  newFacts: string[],
  suggestedDescription?: string,
): MemoryLlmMessage[] {
  const factList =
    newFacts.length > 0
      ? newFacts
      : [promotedItem.summary ? `${promotedItem.title}：${promotedItem.summary}` : promotedItem.title];

  return [
    {
      role: 'system',
      content: [
        '你是一个个人记忆合并助手。某条短期讨论主题已通过「多次复现/深度讨论」或用户明确要求，达到升级为长期记忆的标准。',
        '请将其沉淀并合理合并到该主题的长期记忆 Markdown 中：',
        '- 保留仍然有效的历史事实与偏好。',
        '- 如果新信息更新或推翻了旧信息（如进度推进、配置变更、结论修正），用最新信息覆盖旧条目，避免自相矛盾。',
        '- 提炼为简洁、稳定、具备跨会话长期价值的 Markdown 列表，去除一次性排查流水账，不记录敏感凭据。',
        '- 只输出合法 JSON：`{"description": "更新后的一句话摘要", "content": "合并后的完整长期记忆 Markdown 正文"}`。',
      ].join('\n'),
    },
    {
      role: 'user',
      content: [
        `主题：${existing.name} (${existing.id})`,
        `当前摘要：${existing.description || '(无)'}`,
        suggestedDescription ? `建议摘要：${suggestedDescription}` : '',
        `晋升信号：子话题「${promotedItem.title}」，累计跨 ${promotedItem.session_count} 次对话、${promotedItem.turn_count} 轮有效交互（综合分 ${promotedItem.score}）`,
        '',
        '### 已有长期记忆正文',
        existing.content.trim() || '(空)',
        '',
        '### 待晋升沉淀的内容',
        ...factList.map((fact) => (fact.startsWith('-') ? fact : `- ${fact}`)),
      ]
        .filter(Boolean)
        .join('\n'),
    },
  ];
}

async function consolidateIntoLongTerm(
  existing: { id: string; name: string; description: string; content: string },
  promotedItem: ShortTermMemoryItem,
  newFacts: string[],
  suggestedDescription: string | undefined,
  callLlm: MemoryLlmCaller | null,
): Promise<{ description: string; content: string }> {
  const fallbackFacts =
    newFacts.length > 0
      ? newFacts
      : [promotedItem.summary ? `${promotedItem.title}：${promotedItem.summary}` : promotedItem.title];
  const fallbackLines = fallbackFacts
    .map((f) => f.trim())
    .filter(Boolean)
    .map((f) => (f.startsWith('-') ? f : `- ${f}`))
    .join('\n');
  const fallbackContent = existing.content.trim()
    ? `${existing.content.trim()}\n${fallbackLines}`.trim()
    : fallbackLines;
  const fallbackDescription =
    suggestedDescription?.trim() ||
    existing.description.trim() ||
    deriveFallbackDescription(fallbackContent, [promotedItem]);

  if (!callLlm) {
    return { description: fallbackDescription, content: fallbackContent };
  }

  try {
    const rawMerged = await callLlm(
      buildTopicMergeMessages(existing, promotedItem, fallbackFacts, suggestedDescription),
    );
    const merged = parseJsonFromLlmOutput<MergedTopicPayload>(rawMerged);
    const nextContent =
      merged?.content && merged.content.trim() ? merged.content.trim() : fallbackContent;
    const nextDescription =
      (merged?.description && merged.description.trim()) || fallbackDescription;
    return { description: nextDescription, content: nextContent };
  } catch {
    return { description: fallbackDescription, content: fallbackContent };
  }
}

function allocateOpEngagement(
  total: ConversationEngagement,
  opFocus: string | undefined,
  primaryCount: number,
): ConversationEngagement {
  if (opFocus === 'secondary') {
    return {
      userTurns: 1,
      effectiveUserChars: Math.min(total.effectiveUserChars, 120),
    };
  }
  const divisor = Math.max(1, primaryCount);
  return {
    userTurns: Math.max(1, Math.round(total.userTurns / divisor)),
    effectiveUserChars: Math.max(1, Math.round(total.effectiveUserChars / divisor)),
  };
}

function upsertShortTermRecord(
  existingItem: ShortTermMemoryItem | undefined,
  params: {
    id: string;
    title: string;
    summary: string;
    conversationKey: string;
    engagement: ConversationEngagement;
    now: number;
  },
): ShortTermMemoryItem {
  const { id, title, summary, conversationKey, engagement, now } = params;
  const sessionDepth = computeSessionDepthBonus(engagement.userTurns, engagement.effectiveUserChars);

  if (!existingItem) {
    const score = roundScore(SHORT_TERM_SESSION_BASE_SCORE + sessionDepth);
    return sanitizeShortTermItem({
      id,
      title,
      summary,
      session_count: 1,
      conversation_ids: [conversationKey],
      turn_count: engagement.userTurns,
      effective_chars: engagement.effectiveUserChars,
      score,
      first_seen_at: now,
      last_seen_at: now,
    });
  }

  const sameConversation = existingItem.conversation_ids.includes(conversationKey);
  const decayedPrev = computeDecayedScore(existingItem.score, existingItem.last_seen_at, now);

  if (sameConversation) {
    const prevDepth = computeSessionDepthBonus(existingItem.turn_count, existingItem.effective_chars);
    const nextTurns = existingItem.turn_count + engagement.userTurns;
    const nextChars = existingItem.effective_chars + engagement.effectiveUserChars;
    const nextDepth = computeSessionDepthBonus(nextTurns, nextChars);
    const depthDelta = Math.max(0, nextDepth - prevDepth);
    return sanitizeShortTermItem({
      ...existingItem,
      title: title || existingItem.title,
      summary: summary || existingItem.summary,
      turn_count: nextTurns,
      effective_chars: nextChars,
      score: roundScore(decayedPrev + depthDelta),
      last_seen_at: now,
    });
  }

  const nextConvIds = [...existingItem.conversation_ids, conversationKey].slice(
    -MAX_STORED_CONVERSATION_IDS,
  );
  return sanitizeShortTermItem({
    ...existingItem,
    title: title || existingItem.title,
    summary: summary || existingItem.summary,
    session_count: existingItem.session_count + 1,
    conversation_ids: nextConvIds,
    turn_count: existingItem.turn_count + engagement.userTurns,
    effective_chars: existingItem.effective_chars + engagement.effectiveUserChars,
    score: roundScore(decayedPrev + SHORT_TERM_SESSION_BASE_SCORE + sessionDepth),
    last_seen_at: now,
  });
}

export async function extractMemoryFromMessages(
  db: D1Database,
  messages: Array<{ role: string; content: string }>,
  callLlm: MemoryLlmCaller,
  options: { now?: number; conversationId?: string } = {},
): Promise<MemoryExtractionReport> {
  const report: MemoryExtractionReport = {
    global_updated: false,
    topics_updated: [],
    topics_created: [],
    short_term_updated: [],
    promoted: [],
    skipped: false,
  };

  const transcript = formatConversationForExtraction(messages);
  if (!transcript) {
    report.skipped = true;
    return report;
  }

  const now = options.now ?? Date.now();
  const conversationKey =
    options.conversationId?.trim() || `conv-${now}-${Math.random().toString(36).slice(2, 8)}`;
  const totalEngagement = measureConversationEngagement(messages);

  const [globalMem, existingTopics] = await Promise.all([
    readGlobalMemoryDb(db),
    readAllMemoryTopicsDb(db),
  ]);

  const rawPlan = await callLlm(buildExtractionMessages(transcript, globalMem.content, existingTopics, now));
  const plan = parseJsonFromLlmOutput<ExtractionPlan>(rawPlan);
  if (!plan || !plan.should_update) {
    report.skipped = true;
    return report;
  }

  if (typeof plan.global_memory === 'string' && plan.global_memory.trim().length > 0) {
    const nextGlobal = redactSensitiveText(plan.global_memory).trim();
    if (nextGlobal && nextGlobal !== globalMem.content.trim()) {
      await saveGlobalMemory(db, nextGlobal, now);
      report.global_updated = true;
    }
  }

  const ops = Array.isArray(plan.topic_updates) ? plan.topic_updates.slice(0, MAX_TOPICS_PER_EXTRACTION) : [];
  const primaryCount = ops.filter((o) => o && typeof o === 'object' && o.focus !== 'secondary').length || 1;

  for (const op of ops) {
    if (!op || typeof op !== 'object') continue;
    const rawId = typeof op.id === 'string' ? op.id.trim() : '';
    const rawName = typeof op.name === 'string' ? op.name.trim() : '';
    const rawDesc = typeof op.description === 'string' ? op.description.trim() : '';
    const rawFacts = Array.isArray(op.new_facts)
      ? op.new_facts.map((f) => String(f).trim()).filter(Boolean)
      : typeof op.content === 'string' && op.content.trim()
        ? op.content
            .split('\n')
            .map((line) => line.replace(/^[-*]\s*/, '').trim())
            .filter(Boolean)
        : [];
    const rawSummary =
      (typeof op.summary === 'string' && op.summary.trim()) ||
      (rawFacts.length > 0 ? rawFacts.join('；').slice(0, 240) : '') ||
      (typeof op.content === 'string' ? op.content.trim().slice(0, 240) : '');

    if (!rawSummary && rawFacts.length === 0) continue;

    const matchedIndex = existingTopics.findIndex(
      (t) =>
        (rawId && t.id.toLowerCase() === rawId.toLowerCase()) ||
        (rawName && t.name.toLowerCase() === rawName.toLowerCase()),
    );
    const existingTopic = matchedIndex >= 0 ? existingTopics[matchedIndex] : null;
    const isNewTopic = !existingTopic;

    const targetId = existingTopic
      ? existingTopic.id
      : rawId && isValidTopicId(rawId)
        ? rawId
        : slugifyTopicId(rawId || rawName || rawSummary);
    const targetName = rawName || existingTopic?.name || targetId;

    const rawShortTitle =
      (typeof op.short_term_title === 'string' && op.short_term_title.trim()) ||
      rawDesc ||
      rawFacts[0]?.slice(0, 40) ||
      targetName;
    const rawShortId = typeof op.short_term_id === 'string' ? op.short_term_id.trim() : '';

    const activeExistingShort = existingTopic
      ? pruneExpiredShortTermItems(existingTopic.short_term, now).active
      : [];

    const matchedShortIndex = activeExistingShort.findIndex(
      (item) =>
        (rawShortId && item.id.toLowerCase() === rawShortId.toLowerCase()) ||
        item.title.toLowerCase() === rawShortTitle.toLowerCase(),
    );
    const matchedShort = matchedShortIndex >= 0 ? activeExistingShort[matchedShortIndex] : undefined;
    const resolvedShortId = matchedShort
      ? matchedShort.id
      : rawShortId && isValidTopicId(rawShortId)
        ? rawShortId
        : slugifyTopicId(rawShortId || rawShortTitle);

    const opEngagement = allocateOpEngagement(totalEngagement, op.focus, primaryCount);
    const updatedShortItem = upsertShortTermRecord(matchedShort, {
      id: resolvedShortId,
      title: rawShortTitle,
      summary: rawSummary,
      conversationKey,
      engagement: opEngagement,
      now,
    });

    const explicitPromote = Boolean(op.explicit_remember);
    const shouldPromote = explicitPromote || updatedShortItem.score >= SHORT_TERM_PROMOTION_THRESHOLD;

    if (shouldPromote) {
      const remainingShort = activeExistingShort.filter((item) => item.id !== updatedShortItem.id);
      const baseForMerge = existingTopic ?? {
        id: targetId,
        name: targetName,
        description: rawDesc,
        content: '',
      };

      const merged = await consolidateIntoLongTerm(
        baseForMerge,
        updatedShortItem,
        rawFacts,
        rawDesc || undefined,
        callLlm,
      );

      const saved = await saveMemoryTopic(
        db,
        {
          id: targetId,
          name: targetName,
          description: merged.description,
          content: merged.content,
          tier: 'long_term',
          reinforce_count: (existingTopic?.reinforce_count ?? 0) + 1,
          short_term: remainingShort,
        },
        { now, touchLastUsed: true, resetCompression: true },
      );

      if (matchedIndex >= 0) {
        existingTopics[matchedIndex] = saved;
      } else {
        existingTopics.push(saved);
      }

      if (isNewTopic) {
        report.topics_created.push(saved.id);
      } else {
        report.topics_updated.push(saved.id);
      }
      report.promoted.push({
        topic_id: saved.id,
        item_id: updatedShortItem.id,
        topic_promoted: isNewTopic || existingTopic?.tier === 'short_term',
      });
      continue;
    }

    const nextShortList =
      matchedShortIndex >= 0
        ? activeExistingShort.map((item, idx) => (idx === matchedShortIndex ? updatedShortItem : item))
        : [...activeExistingShort, updatedShortItem];
    const cappedShortList = capShortTermItems(nextShortList, now);

    const saved = await saveMemoryTopic(
      db,
      {
        id: targetId,
        name: targetName,
        description: existingTopic?.description || rawDesc || deriveFallbackDescription('', cappedShortList),
        content: existingTopic?.content ?? '',
        tier: existingTopic?.tier ?? 'short_term',
        reinforce_count: existingTopic?.reinforce_count ?? 0,
        short_term: cappedShortList,
      },
      { now, touchLastUsed: true, resetCompression: false },
    );

    if (matchedIndex >= 0) {
      existingTopics[matchedIndex] = saved;
    } else {
      existingTopics.push(saved);
      report.topics_created.push(saved.id);
    }
    report.short_term_updated.push(saved.id);
  }

  return report;
}

export async function runConversationExtraction(
  db: D1Database,
  encryptionKey: string | undefined,
  conversationId: string,
): Promise<MemoryExtractionReport | null> {
  if (!(await isMemoryEnabled(db))) return null;

  const state = await getConversationMemoryState(db, conversationId);
  if (!state) return null;

  // 若仍有 streaming/pending 中的消息则暂不推进水位
  const activeStreaming = await db
    .prepare(
      `SELECT 1 FROM messages
       WHERE conversation_id = ? AND status IN ('pending', 'streaming')
       LIMIT 1`,
    )
    .bind(conversationId)
    .first();
  if (activeStreaming) return null;

  const newMessages = await getCompletedMessagesAfter(db, conversationId, state.memory_extracted_at);
  if (newMessages.length === 0) return null;

  const model = await resolveMemoryModel(db, encryptionKey);
  if (!model) return null;

  const report = await extractMemoryFromMessages(
    db,
    newMessages.map((m) => ({ role: m.role, content: m.content })),
    (msgs) => completeMemoryPrompt(msgs, model),
    { conversationId },
  );

  const latestCreatedAt = newMessages[newMessages.length - 1].created_at;
  await setConversationMemoryExtractedAt(db, conversationId, latestCreatedAt);

  if (
    report.global_updated ||
    report.topics_updated.length > 0 ||
    report.topics_created.length > 0 ||
    report.short_term_updated.length > 0 ||
    report.promoted.length > 0
  ) {
    console.log(
      JSON.stringify({
        message: 'memory extracted',
        conversationId,
        globalUpdated: report.global_updated,
        topicsUpdated: report.topics_updated,
        topicsCreated: report.topics_created,
        shortTermUpdated: report.short_term_updated,
        promotedCount: report.promoted.length,
      }),
    );
  }
  return report;
}

export async function notifyConversationMessageStarted(
  db: D1Database,
  encryptionKey: string | undefined,
  conversationId: string,
  ctx?: Pick<ExecutionContext, 'waitUntil'>,
): Promise<void> {
  if (!conversationId) return;
  const prevId = await getAppSettingRaw(db, MEMORY_LAST_ACTIVE_CONV_SETTING);
  await setAppSetting(db, MEMORY_LAST_ACTIVE_CONV_SETTING, conversationId);

  if (!(await isMemoryEnabled(db))) return;
  if (!prevId || prevId === conversationId) return;

  const task = runConversationExtraction(db, encryptionKey, prevId).catch((e) => {
    console.error(
      JSON.stringify({
        message: 'background memory extraction failed',
        conversationId: prevId,
        error: e instanceof Error ? e.message : String(e),
      }),
    );
  });

  if (ctx) {
    ctx.waitUntil(task);
  } else {
    await task;
  }
}

export async function notifyConversationTurnCompleted(
  db: D1Database,
  encryptionKey: string | undefined,
  conversationId: string,
  ctx?: Pick<ExecutionContext, 'waitUntil'>,
): Promise<void> {
  if (!conversationId || !(await isMemoryEnabled(db))) return;
  const lastActiveId = await getAppSettingRaw(db, MEMORY_LAST_ACTIVE_CONV_SETTING);
  if (!lastActiveId || lastActiveId === conversationId) return;

  const task = runConversationExtraction(db, encryptionKey, conversationId).catch((e) => {
    console.error(
      JSON.stringify({
        message: 'catch-up memory extraction failed',
        conversationId,
        error: e instanceof Error ? e.message : String(e),
      }),
    );
  });

  if (ctx) {
    ctx.waitUntil(task);
  } else {
    await task;
  }
}

// ---------------------------------------------------------------------------
// 生命周期维护（Cron Trigger 与手动触发共用）
// ---------------------------------------------------------------------------

function buildCompressionMessages(topic: MemoryTopic, targetStage: 1 | 2): MemoryLlmMessage[] {
  const instruction =
    targetStage === 1
      ? [
          '该主题长期记忆已达到轻度压缩闲置期，请执行【轻度压缩】：',
          '- 去除临时性细节、排查过程与冗余描述。',
          '- 保留核心事实、关键偏好、当前状态与有效结论，篇幅精简至原来的 40%~60%。',
          '- 使用简洁的 Markdown 列表格式。',
        ].join('\n')
      : [
          '该主题长期记忆已达到深度压缩闲置期，请执行【深度压缩】：',
          '- 仅提炼 2~5 条最核心、最具长期价值的摘要要点，总字数控制在 250 字以内。',
          '- 同时精炼一句简短的 description，便于后续按需检索。',
          '- 使用简洁的 Markdown 列表格式。',
        ].join('\n');

  return [
    {
      role: 'system',
      content: [
        '你是一个个人记忆压缩助手。请按要求压缩主题长期记忆，不编造新事实，不泄露敏感凭据。',
        instruction,
        '只输出合法 JSON：`{"description": "精炼后的一句话摘要", "content": "压缩后的 Markdown 正文"}`。',
      ].join('\n'),
    },
    {
      role: 'user',
      content: [
        `主题：${topic.name} (${topic.id})`,
        `当前摘要：${topic.description || '(无)'}`,
        '',
        '### 当前记忆正文',
        topic.content,
      ].join('\n'),
    },
  ];
}

export async function runMemoryMaintenanceWithCaller(
  db: D1Database,
  callLlm: MemoryLlmCaller | null,
  options: { now?: number } = {},
): Promise<MemoryMaintenanceReport> {
  const now = options.now ?? Date.now();
  const report: MemoryMaintenanceReport = {
    compressed_stage1: [],
    compressed_stage2: [],
    deleted: [],
    pruned_short_term: 0,
    failed: [],
    checked_at: now,
  };

  const topics = await readAllMemoryTopicsDb(db);
  for (const topic of topics) {
    const { active: activeShortTerm, prunedCount } = pruneExpiredShortTermItems(topic.short_term, now);
    if (prunedCount > 0) {
      report.pruned_short_term += prunedCount;
    }

    // 候选短期主题：零 LLM 成本自净
    if (topic.tier === 'short_term') {
      const idleMs = now - topic.last_used_at;
      const shouldDeleteCandidate =
        (activeShortTerm.length === 0 && !topic.content.trim()) ||
        idleMs >= SHORT_TERM_EXPIRE_IDLE_MS;

      if (shouldDeleteCandidate) {
        try {
          const deleted = await deleteMemoryTopicDb(db, topic.id);
          if (deleted) report.deleted.push(topic.id);
        } catch (e) {
          report.failed.push({ id: topic.id, error: e instanceof Error ? e.message : String(e) });
        }
      } else if (prunedCount > 0) {
        try {
          await upsertMemoryTopicDb(db, {
            ...topic,
            short_term: activeShortTerm,
            short_term_count: activeShortTerm.length,
          });
        } catch (e) {
          report.failed.push({ id: topic.id, error: e instanceof Error ? e.message : String(e) });
        }
      }
      continue;
    }

    // 长期主题：按 reinforce_count 计算动态衰减窗口
    const thresholds = computeTopicDecayThresholds(topic.reinforce_count);
    const idleMs = now - topic.last_used_at;

    if (idleMs >= thresholds.deleteIdleMs) {
      try {
        const deleted = await deleteMemoryTopicDb(db, topic.id);
        if (deleted) report.deleted.push(topic.id);
      } catch (e) {
        report.failed.push({ id: topic.id, error: e instanceof Error ? e.message : String(e) });
      }
      continue;
    }

    const targetStage: 1 | 2 | null =
      idleMs >= thresholds.stage2IdleMs && topic.compression_stage < 2
        ? 2
        : idleMs >= thresholds.stage1IdleMs && topic.compression_stage < 1
          ? 1
          : null;

    if (!targetStage) {
      if (prunedCount > 0) {
        try {
          await upsertMemoryTopicDb(db, {
            ...topic,
            short_term: activeShortTerm,
            short_term_count: activeShortTerm.length,
          });
        } catch (e) {
          report.failed.push({ id: topic.id, error: e instanceof Error ? e.message : String(e) });
        }
      }
      continue;
    }

    if (!callLlm) {
      report.failed.push({ id: topic.id, error: '未配置可用的记忆模型' });
      continue;
    }

    try {
      let nextDesc = topic.description;
      let nextContent = topic.content;

      if (topic.content.trim().length > 0) {
        const raw = await callLlm(buildCompressionMessages(topic, targetStage));
        const parsed = parseJsonFromLlmOutput<MergedTopicPayload>(raw);
        if (!parsed || typeof parsed.content !== 'string' || !parsed.content.trim()) {
          throw new Error('模型返回了无效的压缩结果');
        }
        nextContent = redactSensitiveText(parsed.content).trim();
        if (typeof parsed.description === 'string' && parsed.description.trim()) {
          nextDesc = redactSensitiveText(parsed.description).trim();
        }
      }

      // 压缩不刷新 last_used_at，保持自然衰减链路
      await upsertMemoryTopicDb(db, {
        ...topic,
        description: nextDesc,
        content: nextContent,
        short_term: activeShortTerm,
        short_term_count: activeShortTerm.length,
        compression_stage: targetStage,
        compressed_at: now,
      });

      if (targetStage === 2) {
        report.compressed_stage2.push(topic.id);
      } else {
        report.compressed_stage1.push(topic.id);
      }
    } catch (e) {
      report.failed.push({ id: topic.id, error: e instanceof Error ? e.message : String(e) });
    }
  }

  return report;
}

export async function runMemoryMaintenanceTask(
  db: D1Database,
  encryptionKey: string | undefined,
  options: { force?: boolean; now?: number } = {},
): Promise<MemoryMaintenanceReport | null> {
  const { force = false, now = Date.now() } = options;
  if (!force && !(await isMemoryEnabled(db))) return null;

  if (!force) {
    const lastAt = await getLastMaintenanceAt(db);
    if (lastAt !== null && now - lastAt < MAINTENANCE_INTERVAL_MS) {
      return null;
    }
  }

  const model = await resolveMemoryModel(db, encryptionKey);
  const caller: MemoryLlmCaller | null = model
    ? (messages) => completeMemoryPrompt(messages, model)
    : null;
  const report = await runMemoryMaintenanceWithCaller(db, caller, { now });

  if (report.failed.length === 0) {
    await setAppSetting(db, MEMORY_LAST_MAINTENANCE_AT_SETTING, String(report.checked_at));
  }

  console.log(
    JSON.stringify({
      message: 'memory maintenance completed',
      compressedStage1: report.compressed_stage1.length,
      compressedStage2: report.compressed_stage2.length,
      deleted: report.deleted.length,
      prunedShortTerm: report.pruned_short_term,
      failed: report.failed.length,
    }),
  );

  return report;
}
