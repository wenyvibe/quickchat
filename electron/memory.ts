// =============================================================================
// Quick-Chat — Markdown 分层记忆引擎（纯 Node，无 Electron 依赖）
// =============================================================================
// 目录结构（默认 ~/.chat/memory/；dev:fresh 隔离到 ~/.chat/memory-dev/）：
//   global.md         — 全局记忆（回复风格 + 用户基础信息，始终加载，不参与过期衰减）
//   topics/<id>.md    — 主题记忆（短期观察池 + 长期沉淀层 + 动态衰减窗口）
//
// 核心机制：
//   1. 两级短期态：新主题先以 tier='short_term' 观察，主题内维护结构化 short_term 条目队列
//   2. 量化晋升评分：按会话去重计次 + 防刷分用户有效轮次/字数 + 14 天半衰期衰减，综合分 ≥ 3.0 升级长期
//   3. Top 5 近期活跃脉络：注入系统提示词提供跨对话感知，并严格约束不强行串台/跑题
//   4. 动态衰减：长期主题记录 reinforce_count，高频复现自动拉长 30/90/180 天压缩与删除窗口
//
// 所有 I/O 提供 *At(root, ...) 变体，便于单元测试使用临时目录与可控时钟。
// LLM 调用通过 MemoryLlmCaller 注入，避免与 ai.ts / db-service.ts 形成循环依赖。
// =============================================================================

import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import * as yaml from 'js-yaml';

// ---------------------------------------------------------------------------
// 常量与类型
// ---------------------------------------------------------------------------

export const DAY_MS = 24 * 60 * 60 * 1000;
/** 长期主题基础衰减窗口：1 个月轻度压缩（stage 0 → 1） */
export const MEMORY_STAGE1_IDLE_MS = 30 * DAY_MS;
/** 长期主题基础衰减窗口：3 个月深度压缩（stage 1 → 2） */
export const MEMORY_STAGE2_IDLE_MS = 90 * DAY_MS;
/** 长期主题基础衰减窗口：6 个月直接删除 */
export const MEMORY_DELETE_IDLE_MS = 180 * DAY_MS;

/** 短期记忆升级为长期记忆的综合评分阈值 */
export const SHORT_TERM_PROMOTION_THRESHOLD = 3.0;
/** 短期记忆评分衰减半衰期（14 天） */
export const SHORT_TERM_HALF_LIFE_MS = 14 * DAY_MS;
/** 短期条目闲置清理阈值（21 天未被提及即过期淘汰） */
export const SHORT_TERM_EXPIRE_IDLE_MS = 21 * DAY_MS;
/** 短期条目最低活跃衰减分，低于此值视为过期 */
export const SHORT_TERM_MIN_ACTIVE_SCORE = 0.35;
/** 单主题最多保留的短期条目数 */
export const MAX_SHORT_TERM_ITEMS_PER_TOPIC = 8;
/** 系统提示词中注入的近期活跃脉络条数上限 */
export const MAX_RECENT_SIGNALS_IN_PROMPT = 5;
/** 防刷分：单条用户消息计入有效长度的字符上限 */
export const PER_TURN_EFFECTIVE_CHAR_CAP = 400;
/** 长期主题动态衰减最大倍率上限（最高拉长至 3 倍，即 90/270/540 天） */
export const MAX_DYNAMIC_DECAY_MULTIPLIER = 3.0;
/** 长期主题被加载检索时累加 reinforce_count 的最小冷却间隔 */
export const REINFORCE_TOUCH_COOLDOWN_MS = DAY_MS;

const MAX_EXTRACTION_MESSAGES = 40;
const MAX_EXTRACTION_MSG_CHARS = 2000;
const MAX_EXTRACTION_TOTAL_CHARS = 16000;
const MAX_TOPICS_PER_EXTRACTION = 3;
const MAX_STORED_CONVERSATION_IDS = 8;
const MAX_CATALOG_TOPICS_IN_EXTRACTION = 40;

export type CompressionStage = 0 | 1 | 2;
export type MemoryTier = 'short_term' | 'long_term';

export interface ShortTermMemoryItem {
  id: string;
  title: string;
  summary: string;
  session_count: number;
  conversation_ids: string[];
  turn_count: number;
  effective_chars: number;
  score: number;
  first_seen_at: number;
  last_seen_at: number;
}

export interface RecentMemorySignal {
  topic_id: string;
  topic_name: string;
  topic_tier: MemoryTier;
  item_id: string;
  title: string;
  summary: string;
  session_count: number;
  score: number;
  last_seen_at: number;
}

export interface TopicDecayThresholds {
  multiplier: number;
  stage1IdleMs: number;
  stage2IdleMs: number;
  deleteIdleMs: number;
}

export interface ConversationEngagement {
  userTurns: number;
  effectiveUserChars: number;
}

export interface GlobalMemory {
  content: string;
  updated_at: number | null;
  path: string;
}

export interface MemoryTopicMeta {
  id: string;
  name: string;
  description: string;
  tier: MemoryTier;
  reinforce_count: number;
  short_term_count: number;
  created_at: number;
  updated_at: number;
  last_used_at: number;
  compression_stage: CompressionStage;
  compressed_at: number | null;
  path: string;
}

export interface MemoryTopic extends MemoryTopicMeta {
  content: string;
  short_term: ShortTermMemoryItem[];
}

export interface SerializeTopicInput {
  id: string;
  name: string;
  description: string;
  tier?: MemoryTier;
  reinforce_count?: number;
  created_at: number;
  updated_at: number;
  last_used_at: number;
  compression_stage: CompressionStage;
  compressed_at: number | null;
  content: string;
  short_term?: ShortTermMemoryItem[];
}

export interface MemoryOverview {
  root: string;
  global: GlobalMemory;
  topics: MemoryTopicMeta[];
}

export interface MemoryLlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export type MemoryLlmCaller = (messages: MemoryLlmMessage[]) => Promise<string>;

export interface MemoryPromotionRecord {
  topic_id: string;
  item_id: string;
  topic_promoted: boolean;
}

export interface MemoryExtractionReport {
  global_updated: boolean;
  topics_updated: string[];
  topics_created: string[];
  short_term_updated: string[];
  promoted: MemoryPromotionRecord[];
  skipped: boolean;
}

export interface MemoryMaintenanceReport {
  compressed_stage1: string[];
  compressed_stage2: string[];
  deleted: string[];
  pruned_short_term: number;
  failed: Array<{ id: string; error: string }>;
  checked_at: number;
}

export interface SaveTopicInput {
  id?: string;
  name: string;
  description: string;
  content: string;
  tier?: MemoryTier;
  reinforce_count?: number;
  short_term?: ShortTermMemoryItem[];
}

export interface SaveTopicOptions {
  now?: number;
  touchLastUsed?: boolean;
  resetCompression?: boolean;
}

// ---------------------------------------------------------------------------
// 路径与 ID 校验
// ---------------------------------------------------------------------------

export function useDevMemory(): boolean {
  return process.env.QUICK_CHAT_DEV_DB !== undefined || process.env.VITE_FRESH_DB === '1';
}

export function memoryRoot(): string {
  return path.join(os.homedir(), '.chat', useDevMemory() ? 'memory-dev' : 'memory');
}

export function globalMemoryPath(root: string): string {
  return path.join(root, 'global.md');
}

export function topicsDirPath(root: string): string {
  return path.join(root, 'topics');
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

  if (isValidTopicId(cleaned)) {
    return cleaned;
  }
  const hash = crypto.createHash('sha1').update(raw.trim() || String(Date.now())).digest('hex').slice(0, 8);
  return `topic-${hash}`;
}

function resolveTopicFile(root: string, id: string): string {
  if (!isValidTopicId(id)) {
    throw new Error(`非法的记忆主题 ID: ${id}`);
  }
  return path.join(topicsDirPath(root), `${id}.md`);
}

// ---------------------------------------------------------------------------
// 量化评分、短期衰减与长期动态衰减算法
// ---------------------------------------------------------------------------

function roundScore(value: number): number {
  return Math.round(value * 100) / 100;
}

/** 每次跨会话提及的基础分（保证一周内 3 次简短提及可自然跨越 3.0 阈值，而 2 次不会误触发） */
export const SHORT_TERM_SESSION_BASE_SCORE = 1.15;
/** 单次会话交互深度加成上限（允许单次深度长聊直接跨越 3.0，同时防单轮贴日志刷分） */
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

/**
 * 长期主题动态衰减窗口：
 * reinforce_count = 0 时保持基准 30 / 90 / 180 天；
 * 随着复现/晋升/检索次数增加按对数曲线平滑拉长，最高 3 倍（90 / 270 / 540 天）。
 */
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
// 原子文件写入
// ---------------------------------------------------------------------------

async function atomicWriteFile(filePath: string, content: string): Promise<void> {
  await fsp.mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  try {
    await fsp.writeFile(tmpPath, content, 'utf8');
    await fsp.rename(tmpPath, filePath);
  } catch (error) {
    await fsp.unlink(tmpPath).catch(() => {});
    throw error;
  }
}

// ---------------------------------------------------------------------------
// Frontmatter 解析与序列化
// ---------------------------------------------------------------------------

function parseTimestamp(value: unknown, fallback: number): number {
  if (value instanceof Date) {
    const ms = value.getTime();
    return Number.isFinite(ms) ? ms : fallback;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === 'string' && value.trim()) {
    const asNumber = Number(value);
    if (Number.isFinite(asNumber) && /^\d+$/.test(value.trim())) {
      return asNumber;
    }
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return fallback;
}

function parseOptionalTimestamp(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = parseTimestamp(value, NaN);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseCompressionStage(value: unknown): CompressionStage {
  if (value === 2 || value === '2') return 2;
  if (value === 1 || value === '1') return 1;
  return 0;
}

function parseMemoryTier(value: unknown): MemoryTier {
  return value === 'short_term' ? 'short_term' : 'long_term';
}

function parseNonNegativeInt(value: unknown, fallback = 0): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || num < 0) return fallback;
  return Math.floor(num);
}

function parsePositiveNumber(value: unknown, fallback = 0): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || num < 0) return fallback;
  return roundScore(num);
}

function scalarString(value: unknown): string | undefined {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed.length > 0 ? trimmed : undefined;
  }
  if (typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  return undefined;
}

function parseShortTermItems(raw: unknown, fallbackTime: number): ShortTermMemoryItem[] {
  if (!Array.isArray(raw)) return [];
  const items: ShortTermMemoryItem[] = [];
  const seenIds = new Set<string>();

  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const title = scalarString(obj.title) ?? scalarString(obj.id);
    if (!title) continue;

    const rawId = scalarString(obj.id);
    const id = rawId && isValidTopicId(rawId) ? rawId : slugifyTopicId(rawId || title);
    if (seenIds.has(id)) continue;
    seenIds.add(id);

    const convIds = Array.isArray(obj.conversation_ids)
      ? Array.from(
          new Set(
            obj.conversation_ids
              .map((v) => String(v ?? '').trim())
              .filter(Boolean),
          ),
        ).slice(-MAX_STORED_CONVERSATION_IDS)
      : [];

    const firstSeenAt = parseTimestamp(obj.first_seen_at, fallbackTime);
    const lastSeenAt = parseTimestamp(obj.last_seen_at, firstSeenAt);
    const sessionCount = Math.max(1, parseNonNegativeInt(obj.session_count, Math.max(1, convIds.length)));
    const turnCount = Math.max(1, parseNonNegativeInt(obj.turn_count, 1));
    const effectiveChars = parseNonNegativeInt(obj.effective_chars, 0);
    const score = parsePositiveNumber(obj.score, 1.0);

    items.push({
      id,
      title,
      summary: scalarString(obj.summary) ?? '',
      session_count: sessionCount,
      conversation_ids: convIds,
      turn_count: turnCount,
      effective_chars: effectiveChars,
      score,
      first_seen_at: firstSeenAt,
      last_seen_at: lastSeenAt,
    });
  }

  return items;
}

export function parseMarkdownFrontmatter(raw: string): { data: Record<string, unknown>; body: string } {
  const normalized = raw.replace(/\r\n/g, '\n');
  const trimmedStart = normalized.trimStart();
  if (!trimmedStart.startsWith('---\n') && trimmedStart !== '---') {
    return { data: {}, body: normalized.trim() };
  }

  const lines = trimmedStart.split('\n');
  const endIdx = lines.findIndex((line, index) => index > 0 && line.trim() === '---');
  if (endIdx < 0) {
    return { data: {}, body: normalized.trim() };
  }

  const fmText = lines.slice(1, endIdx).join('\n');
  const body = lines.slice(endIdx + 1).join('\n').trim();

  try {
    const loaded = yaml.load(fmText);
    if (loaded && typeof loaded === 'object' && !Array.isArray(loaded)) {
      return { data: loaded as Record<string, unknown>, body };
    }
  } catch {
    // 损坏的 frontmatter 降级为空元数据，保留正文
  }
  return { data: {}, body };
}

function dumpFrontmatter(fields: Record<string, unknown>): string {
  const dumped = yaml.dump(fields, {
    lineWidth: -1,
    noRefs: true,
  });
  return `---\n${dumped.trimEnd()}\n---`;
}

export function serializeGlobalMemory(content: string, updatedAt: number): string {
  const header = dumpFrontmatter({
    updated_at: new Date(updatedAt).toISOString(),
  });
  const body = content.trim();
  return body ? `${header}\n\n${body}\n` : `${header}\n`;
}

export function serializeTopicMemory(topic: SerializeTopicInput): string {
  const tier: MemoryTier = topic.tier ?? 'long_term';
  const reinforceCount = Math.max(0, Math.floor(topic.reinforce_count ?? 0));
  const shortTerm = topic.short_term ?? [];

  const fields: Record<string, unknown> = {
    name: topic.name.trim() || topic.id,
    description: topic.description.trim(),
    tier,
    reinforce_count: reinforceCount,
    created_at: new Date(topic.created_at).toISOString(),
    updated_at: new Date(topic.updated_at).toISOString(),
    last_used_at: new Date(topic.last_used_at).toISOString(),
    compression_stage: topic.compression_stage,
    compressed_at: topic.compressed_at !== null ? new Date(topic.compressed_at).toISOString() : null,
  };

  if (shortTerm.length > 0) {
    fields.short_term = shortTerm.map((item) => ({
      id: item.id,
      title: item.title,
      summary: item.summary,
      session_count: item.session_count,
      conversation_ids: item.conversation_ids,
      turn_count: item.turn_count,
      effective_chars: item.effective_chars,
      score: roundScore(item.score),
      first_seen_at: new Date(item.first_seen_at).toISOString(),
      last_seen_at: new Date(item.last_seen_at).toISOString(),
    }));
  }

  const header = dumpFrontmatter(fields);
  const body = topic.content.trim();
  return body ? `${header}\n\n${body}\n` : `${header}\n`;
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

function parseTopicFile(id: string, filePath: string, raw: string, mtimeMs: number): MemoryTopic {
  const { data, body } = parseMarkdownFrontmatter(raw);
  const createdAt = parseTimestamp(data.created_at, mtimeMs);
  const updatedAt = parseTimestamp(data.updated_at, mtimeMs);
  const lastUsedAt = parseTimestamp(data.last_used_at, updatedAt);
  const name = scalarString(data.name) ?? id;
  const tier = parseMemoryTier(data.tier);
  const reinforceCount = parseNonNegativeInt(data.reinforce_count, 0);
  const shortTerm = parseShortTermItems(data.short_term, updatedAt);
  const description = scalarString(data.description) ?? deriveFallbackDescription(body, shortTerm);
  const compressionStage = parseCompressionStage(data.compression_stage);
  const compressedAt = parseOptionalTimestamp(data.compressed_at);

  return {
    id,
    name,
    description,
    tier,
    reinforce_count: reinforceCount,
    short_term_count: shortTerm.length,
    created_at: createdAt,
    updated_at: updatedAt,
    last_used_at: lastUsedAt,
    compression_stage: compressionStage,
    compressed_at: compressedAt,
    path: filePath,
    content: body,
    short_term: shortTerm,
  };
}

// ---------------------------------------------------------------------------
// 敏感信息防护
// ---------------------------------------------------------------------------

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

function sanitizeShortTermItem(item: ShortTermMemoryItem): ShortTermMemoryItem {
  return {
    ...item,
    title: redactSensitiveText(item.title).trim(),
    summary: redactSensitiveText(item.summary).trim(),
    score: roundScore(item.score),
    conversation_ids: Array.from(new Set(item.conversation_ids.map((s) => s.trim()).filter(Boolean))).slice(
      -MAX_STORED_CONVERSATION_IDS,
    ),
  };
}

// ---------------------------------------------------------------------------
// 文件层 CRUD（*At 变体 + 默认目录包装）
// ---------------------------------------------------------------------------

export async function ensureMemoryDirsAt(root: string): Promise<void> {
  await fsp.mkdir(topicsDirPath(root), { recursive: true });
}

export async function readGlobalMemoryAt(root: string): Promise<GlobalMemory> {
  const filePath = globalMemoryPath(root);
  try {
    const [raw, stat] = await Promise.all([
      fsp.readFile(filePath, 'utf8'),
      fsp.stat(filePath),
    ]);
    const { data, body } = parseMarkdownFrontmatter(raw);
    const updatedAt = parseOptionalTimestamp(data.updated_at) ?? Math.round(stat.mtimeMs);
    return { content: body, updated_at: updatedAt, path: filePath };
  } catch (error: any) {
    if (error?.code === 'ENOENT') {
      return { content: '', updated_at: null, path: filePath };
    }
    throw error;
  }
}

export async function writeGlobalMemoryAt(
  root: string,
  content: string,
  now = Date.now(),
): Promise<GlobalMemory> {
  await ensureMemoryDirsAt(root);
  const filePath = globalMemoryPath(root);
  const sanitized = redactSensitiveText(content).trim();
  await atomicWriteFile(filePath, serializeGlobalMemory(sanitized, now));
  return { content: sanitized, updated_at: now, path: filePath };
}

export async function readAllMemoryTopicsAt(root: string): Promise<MemoryTopic[]> {
  const dir = topicsDirPath(root);
  let entries: fs.Dirent[];
  try {
    entries = await fsp.readdir(dir, { withFileTypes: true });
  } catch (error: any) {
    if (error?.code === 'ENOENT') {
      return [];
    }
    throw error;
  }

  const topics: MemoryTopic[] = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (entry.name.startsWith('.') || !entry.name.endsWith('.md')) continue;
    const id = entry.name.slice(0, -3);
    if (!isValidTopicId(id)) continue;

    const filePath = path.join(dir, entry.name);
    try {
      const [raw, stat] = await Promise.all([
        fsp.readFile(filePath, 'utf8'),
        fsp.stat(filePath),
      ]);
      topics.push(parseTopicFile(id, filePath, raw, Math.round(stat.mtimeMs)));
    } catch {
      // 跳过并发删除或不可读文件
    }
  }

  topics.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier === 'long_term' ? -1 : 1;
    if (b.last_used_at !== a.last_used_at) return b.last_used_at - a.last_used_at;
    return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
  });
  return topics;
}

export async function listMemoryTopicsAt(root: string): Promise<MemoryTopicMeta[]> {
  const full = await readAllMemoryTopicsAt(root);
  return full.map(({ content: _content, short_term: _shortTerm, ...meta }) => meta);
}

export async function readMemoryTopicAt(root: string, id: string): Promise<MemoryTopic | null> {
  const filePath = resolveTopicFile(root, id);
  try {
    const [raw, stat] = await Promise.all([
      fsp.readFile(filePath, 'utf8'),
      fsp.stat(filePath),
    ]);
    return parseTopicFile(id, filePath, raw, Math.round(stat.mtimeMs));
  } catch (error: any) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

export async function saveMemoryTopicAt(
  root: string,
  input: SaveTopicInput,
  options: SaveTopicOptions = {},
): Promise<MemoryTopic> {
  await ensureMemoryDirsAt(root);
  const now = options.now ?? Date.now();
  const touchLastUsed = options.touchLastUsed ?? true;
  const resetCompression = options.resetCompression ?? true;

  const trimmedName = input.name.trim();
  const id = input.id ? input.id.trim() : slugifyTopicId(trimmedName);
  if (!isValidTopicId(id)) {
    throw new Error(`非法的记忆主题 ID: ${id}`);
  }

  const filePath = resolveTopicFile(root, id);
  const existing = await readMemoryTopicAt(root, id);
  const sanitizedContent = redactSensitiveText(input.content).trim();
  const sanitizedDescription = redactSensitiveText(input.description).trim();
  const nextShortTerm = (input.short_term ?? existing?.short_term ?? []).map(sanitizeShortTermItem);

  // 若用户显式编辑并填写了长期正文，自动确保主题为 long_term
  const resolvedTier: MemoryTier =
    input.tier ?? (sanitizedContent.length > 0 ? 'long_term' : (existing?.tier ?? 'long_term'));
  const resolvedReinforceCount =
    input.reinforce_count !== undefined
      ? Math.max(0, Math.floor(input.reinforce_count))
      : (existing?.reinforce_count ?? 0);

  const next: MemoryTopic = {
    id,
    name: trimmedName || existing?.name || id,
    description: sanitizedDescription || deriveFallbackDescription(sanitizedContent, nextShortTerm),
    tier: resolvedTier,
    reinforce_count: resolvedReinforceCount,
    short_term_count: nextShortTerm.length,
    created_at: existing?.created_at ?? now,
    updated_at: now,
    last_used_at: touchLastUsed ? now : (existing?.last_used_at ?? now),
    compression_stage: resetCompression ? 0 : (existing?.compression_stage ?? 0),
    compressed_at: resetCompression ? null : (existing?.compressed_at ?? null),
    path: filePath,
    content: sanitizedContent,
    short_term: nextShortTerm,
  };

  await atomicWriteFile(filePath, serializeTopicMemory(next));
  return next;
}

export async function deleteMemoryTopicAt(root: string, id: string): Promise<boolean> {
  const filePath = resolveTopicFile(root, id);
  try {
    await fsp.unlink(filePath);
    return true;
  } catch (error: any) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

export async function deleteShortTermItemAt(
  root: string,
  topicId: string,
  itemId: string,
  options: { now?: number } = {},
): Promise<MemoryTopic | null> {
  const existing = await readMemoryTopicAt(root, topicId);
  if (!existing) return null;

  const remaining = existing.short_term.filter((item) => item.id !== itemId);
  if (remaining.length === existing.short_term.length) {
    return existing;
  }

  // 若候选主题已无短期条目且长期正文为空，直接清理该空主题
  if (existing.tier === 'short_term' && !existing.content.trim() && remaining.length === 0) {
    await deleteMemoryTopicAt(root, topicId);
    return null;
  }

  const updated: MemoryTopic = {
    ...existing,
    updated_at: options.now ?? Date.now(),
    short_term: remaining,
    short_term_count: remaining.length,
  };
  await atomicWriteFile(existing.path, serializeTopicMemory(updated));
  return updated;
}

export async function promoteShortTermItemAt(
  root: string,
  topicId: string,
  itemId: string,
  callLlm: MemoryLlmCaller | null,
  options: { now?: number } = {},
): Promise<MemoryTopic | null> {
  const existing = await readMemoryTopicAt(root, topicId);
  if (!existing) return null;

  const target = existing.short_term.find((item) => item.id === itemId);
  if (!target) return existing;

  const now = options.now ?? Date.now();
  const remaining = existing.short_term.filter((item) => item.id !== itemId);
  const promotedFacts = [target.summary ? `${target.title}：${target.summary}` : target.title];
  const merged = await consolidateIntoLongTerm(existing, target, promotedFacts, undefined, callLlm);

  return saveMemoryTopicAt(
    root,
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

export async function getMemoryOverviewAt(root: string): Promise<MemoryOverview> {
  await ensureMemoryDirsAt(root);
  const [global, topics] = await Promise.all([
    readGlobalMemoryAt(root),
    listMemoryTopicsAt(root),
  ]);
  return { root, global, topics };
}

/**
 * 按 ID 或名称加载指定主题，同时刷新其 last_used_at（被压缩过的主题重新激活为 stage 0）。
 * 若长期主题距离上次使用已超过 1 天或处于压缩态，顺带累加 reinforce_count 延长其衰减窗口。
 */
export async function touchMemoryTopicsUsedAt(
  root: string,
  requestedKeys: string[],
  now = Date.now(),
): Promise<{ loaded: MemoryTopic[]; missing: string[] }> {
  const allMeta = await listMemoryTopicsAt(root);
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

    const topic = await readMemoryTopicAt(root, matched.id);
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
    await atomicWriteFile(topic.path, serializeTopicMemory(updated));
    loaded.push(updated);
  }

  return { loaded, missing };
}

// 默认根目录便捷包装
export const ensureMemoryDirs = () => ensureMemoryDirsAt(memoryRoot());
export const readGlobalMemory = () => readGlobalMemoryAt(memoryRoot());
export const writeGlobalMemory = (content: string, now?: number) => writeGlobalMemoryAt(memoryRoot(), content, now);
export const readAllMemoryTopics = () => readAllMemoryTopicsAt(memoryRoot());
export const listMemoryTopics = () => listMemoryTopicsAt(memoryRoot());
export const readMemoryTopic = (id: string) => readMemoryTopicAt(memoryRoot(), id);
export const saveMemoryTopic = (input: SaveTopicInput, options?: SaveTopicOptions) =>
  saveMemoryTopicAt(memoryRoot(), input, options);
export const deleteMemoryTopic = (id: string) => deleteMemoryTopicAt(memoryRoot(), id);
export const deleteShortTermItem = (topicId: string, itemId: string, options?: { now?: number }) =>
  deleteShortTermItemAt(memoryRoot(), topicId, itemId, options);
export const promoteShortTermItem = (
  topicId: string,
  itemId: string,
  callLlm: MemoryLlmCaller | null,
  options?: { now?: number },
) => promoteShortTermItemAt(memoryRoot(), topicId, itemId, callLlm, options);
export const getMemoryOverview = () => getMemoryOverviewAt(memoryRoot());
export const touchMemoryTopicsUsed = (keys: string[], now?: number) =>
  touchMemoryTopicsUsedAt(memoryRoot(), keys, now);

// ---------------------------------------------------------------------------
// 系统提示词构建（全局记忆 + 近期活跃脉络 Top 5 + 同会话已加载主题 + 未加载主题目录）
// ---------------------------------------------------------------------------

export function buildMemorySystemPrompt(params: {
  globalContent: string;
  loadedTopics: Array<{ id: string; name: string; content: string; shortTerm?: ShortTermMemoryItem[] }>;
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
        'The following describes the user\'s stable background and preferred response style.',
        '- **Response style & presentation preferences** (e.g., thorough end-to-end walkthroughs connecting the whole flow, helpful diagrams/illustrations, tone, structure): apply them silently and consistently to shape *how* you answer the current question.',
        '- **Background facts**: treat them as passive context. Stay strictly centered on the current conversation\'s topic—never derail an answer by forcing unrelated background facts, cross-domain analogies (such as forcibly bringing up Java when the user is learning Python), or abruptly mentioning unrelated projects.',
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
      '- **Strict relevance boundary**: Do NOT bring up, reference, or weave any of these into your reply unless the user\'s current message directly overlaps with or explicitly continues that topic.',
      '- **Never force cross-topic links**: Do not shoehorn analogies from unrelated prior topics (e.g., comparing Python to Java unprompted) or suddenly mention the user\'s other ongoing projects. Keep your output 100% focused on answering the current question thoroughly.',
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
        'These topic memories are already loaded for the current conversation. Draw on them only where directly helpful to the user\'s current question—do not force unrelated details or drift away from the current discussion, and do not reload them unless needed.',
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
        'Additional long-term topic memories are listed below. ONLY when the user\'s current message directly and clearly relates to one or more of these topics, call the `load_memory` tool with the matching topic ID(s) to read their details before answering. Do not load unrelated topics or pull them in for unprompted analogies.',
        '',
        ...catalogLines,
      ].join('\n'),
    );
  }

  return sections.join('\n\n');
}

// ---------------------------------------------------------------------------
// 对话文本清洗、投入度度量与 JSON 解析工具
// ---------------------------------------------------------------------------

export function cleanMessageForMemory(content: string): string {
  return content
    // 移除注入的 Skill 上下文与附件/图片描述 HTML 注释
    .replace(/<!--\s*skill-context:[\s\S]*?-->/g, ' ')
    .replace(/<!--\s*attachments:[\s\S]*?-->/g, ' ')
    .replace(/<!--\s*image-descriptions:[\s\S]*?-->/g, ' ')
    // 移除 base64 内嵌图片
    .replace(/!\[[^\]]*\]\(data:image\/[^)]+\)/g, '[图片]')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 统计用户侧有效讨论深度：仅计入 user 消息，剥离大段代码块并对单轮字数封顶，
 * 防止粘贴报错日志或 AI 长篇回复虚高晋升评分。
 */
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

  const hasUser = usable.some((m) => m.role === 'user');
  if (!hasUser || usable.length === 0) {
    return null;
  }

  const recent = usable.slice(-MAX_EXTRACTION_MESSAGES);
  const formattedLines: string[] = [];
  let totalChars = 0;

  // 从最新消息倒序收集，确保总长度超限时优先保留对话尾部结论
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
  if (fenced?.[1]) {
    candidates.push(fenced[1].trim());
  }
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
      // 尝试下一个候选
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// 后台静默记忆提取、短期累计与达标晋升合并
// ---------------------------------------------------------------------------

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
  const factList = newFacts.length > 0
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
    // 同一对话被增量再次提取：不增加跨会话次数，仅补充新增交互深度带来的分数增量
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

  const nextConvIds = [...existingItem.conversation_ids, conversationKey].slice(-MAX_STORED_CONVERSATION_IDS);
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

export async function extractMemoryFromConversationAt(
  root: string,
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
    readGlobalMemoryAt(root),
    readAllMemoryTopicsAt(root),
  ]);

  const rawPlan = await callLlm(buildExtractionMessages(transcript, globalMem.content, existingTopics, now));
  const plan = parseJsonFromLlmOutput<ExtractionPlan>(rawPlan);
  if (!plan || !plan.should_update) {
    report.skipped = true;
    return report;
  }

  // 1. 更新全局记忆（如果模型给出变更后的内容）
  if (typeof plan.global_memory === 'string' && plan.global_memory.trim().length > 0) {
    const nextGlobal = redactSensitiveText(plan.global_memory).trim();
    if (nextGlobal && nextGlobal !== globalMem.content.trim()) {
      await writeGlobalMemoryAt(root, nextGlobal, now);
      report.global_updated = true;
    }
  }

  // 2. 更新短期观察池，并在达到量化评分阈值或显式记住时晋升为长期记忆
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

    // 先剔除该主题已过期的短期条目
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

      const saved = await saveMemoryTopicAt(
        root,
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

    // 未达晋升阈值：仅写入/更新短期观察条目，不调用二次合并 LLM
    const nextShortList =
      matchedShortIndex >= 0
        ? activeExistingShort.map((item, idx) => (idx === matchedShortIndex ? updatedShortItem : item))
        : [...activeExistingShort, updatedShortItem];
    const cappedShortList = capShortTermItems(nextShortList, now);

    const saved = await saveMemoryTopicAt(
      root,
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

// ---------------------------------------------------------------------------
// 生命周期维护：短期条目自动清理 + 长期主题动态衰减（30/90/180 天 × 强化倍率）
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

export async function runMemoryMaintenanceAt(
  root: string,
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

  const topics = await readAllMemoryTopicsAt(root);
  for (const topic of topics) {
    // 1. 先清理该主题下已过期的短期观察条目（绝不刷新 last_used_at）
    const { active: activeShortTerm, prunedCount } = pruneExpiredShortTermItems(topic.short_term, now);
    if (prunedCount > 0) {
      report.pruned_short_term += prunedCount;
    }

    // 2. 候选短期主题（tier === 'short_term'）：零 LLM 成本自净，不进入长期压缩阶段
    if (topic.tier === 'short_term') {
      const idleMs = now - topic.last_used_at;
      const shouldDeleteCandidate =
        (activeShortTerm.length === 0 && !topic.content.trim()) ||
        idleMs >= SHORT_TERM_EXPIRE_IDLE_MS;

      if (shouldDeleteCandidate) {
        try {
          const deleted = await deleteMemoryTopicAt(root, topic.id);
          if (deleted) report.deleted.push(topic.id);
        } catch (e: any) {
          report.failed.push({ id: topic.id, error: String(e?.message ?? e) });
        }
      } else if (prunedCount > 0) {
        try {
          await atomicWriteFile(
            topic.path,
            serializeTopicMemory({
              ...topic,
              short_term: activeShortTerm,
            }),
          );
        } catch (e: any) {
          report.failed.push({ id: topic.id, error: String(e?.message ?? e) });
        }
      }
      continue;
    }

    // 3. 长期主题：按 reinforce_count 计算动态衰减窗口
    const thresholds = computeTopicDecayThresholds(topic.reinforce_count);
    const idleMs = now - topic.last_used_at;

    // 3.1 达到动态删除阈值：直接删除，无需调用 LLM
    if (idleMs >= thresholds.deleteIdleMs) {
      try {
        const deleted = await deleteMemoryTopicAt(root, topic.id);
        if (deleted) report.deleted.push(topic.id);
      } catch (e: any) {
        report.failed.push({ id: topic.id, error: String(e?.message ?? e) });
      }
      continue;
    }

    // 3.2 判断是否进入阶段 2（深度压缩）或阶段 1（轻度压缩）
    const targetStage: 1 | 2 | null =
      idleMs >= thresholds.stage2IdleMs && topic.compression_stage < 2
        ? 2
        : idleMs >= thresholds.stage1IdleMs && topic.compression_stage < 1
          ? 1
          : null;

    if (!targetStage) {
      // 仅持久化被裁剪后的短期条目（不刷新 last_used_at）
      if (prunedCount > 0) {
        try {
          await atomicWriteFile(
            topic.path,
            serializeTopicMemory({
              ...topic,
              short_term: activeShortTerm,
            }),
          );
        } catch (e: any) {
          report.failed.push({ id: topic.id, error: String(e?.message ?? e) });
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

      // 关键：压缩绝不刷新 last_used_at，确保后续可按原闲置时间推进到深度压缩与删除
      const compressed: MemoryTopic = {
        ...topic,
        description: nextDesc,
        content: nextContent,
        short_term: activeShortTerm,
        short_term_count: activeShortTerm.length,
        compression_stage: targetStage,
        compressed_at: now,
      };
      await atomicWriteFile(topic.path, serializeTopicMemory(compressed));

      if (targetStage === 2) {
        report.compressed_stage2.push(topic.id);
      } else {
        report.compressed_stage1.push(topic.id);
      }
    } catch (e: any) {
      report.failed.push({ id: topic.id, error: String(e?.message ?? e) });
    }
  }

  return report;
}
