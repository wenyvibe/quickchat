// =============================================================================
// Quick-Chat — Markdown 长期记忆引擎（纯 Node，无 Electron 依赖）
// =============================================================================
// 目录结构（默认 ~/.chat/memory/；dev:fresh 隔离到 ~/.chat/memory-dev/）：
//   global.md         — 全局记忆（回复风格 + 用户基础信息，始终加载，不参与过期衰减）
//   topics/<id>.md    — 主题记忆（按需动态加载 + 30/90 天压缩 + 180 天直接删除）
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
/** 1 个月未使用：轻度压缩（stage 0 → 1） */
export const MEMORY_STAGE1_IDLE_MS = 30 * DAY_MS;
/** 3 个月未使用：深度压缩（stage 1 → 2） */
export const MEMORY_STAGE2_IDLE_MS = 90 * DAY_MS;
/** 6 个月未使用：直接删除 */
export const MEMORY_DELETE_IDLE_MS = 180 * DAY_MS;

const MAX_EXTRACTION_MESSAGES = 40;
const MAX_EXTRACTION_MSG_CHARS = 2000;
const MAX_EXTRACTION_TOTAL_CHARS = 16000;
const MAX_TOPICS_PER_EXTRACTION = 3;

export type CompressionStage = 0 | 1 | 2;

export interface GlobalMemory {
  content: string;
  updated_at: number | null;
  path: string;
}

export interface MemoryTopicMeta {
  id: string;
  name: string;
  description: string;
  created_at: number;
  updated_at: number;
  last_used_at: number;
  compression_stage: CompressionStage;
  compressed_at: number | null;
  path: string;
}

export interface MemoryTopic extends MemoryTopicMeta {
  content: string;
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

export interface MemoryExtractionReport {
  global_updated: boolean;
  topics_updated: string[];
  topics_created: string[];
  skipped: boolean;
}

export interface MemoryMaintenanceReport {
  compressed_stage1: string[];
  compressed_stage2: string[];
  deleted: string[];
  failed: Array<{ id: string; error: string }>;
  checked_at: number;
}

export interface SaveTopicInput {
  id?: string;
  name: string;
  description: string;
  content: string;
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

export function serializeTopicMemory(topic: Omit<MemoryTopic, 'path'>): string {
  const header = dumpFrontmatter({
    name: topic.name.trim() || topic.id,
    description: topic.description.trim(),
    created_at: new Date(topic.created_at).toISOString(),
    updated_at: new Date(topic.updated_at).toISOString(),
    last_used_at: new Date(topic.last_used_at).toISOString(),
    compression_stage: topic.compression_stage,
    compressed_at: topic.compressed_at !== null ? new Date(topic.compressed_at).toISOString() : null,
  });
  const body = topic.content.trim();
  return body ? `${header}\n\n${body}\n` : `${header}\n`;
}

function deriveFallbackDescription(body: string): string {
  const firstLine = body
    .split('\n')
    .map((line) => line.replace(/^#+\s*/, '').replace(/^[-*]\s*/, '').trim())
    .find((line) => line.length > 0);
  return firstLine ? firstLine.slice(0, 80) : '';
}

function parseTopicFile(id: string, filePath: string, raw: string, mtimeMs: number): MemoryTopic {
  const { data, body } = parseMarkdownFrontmatter(raw);
  const createdAt = parseTimestamp(data.created_at, mtimeMs);
  const updatedAt = parseTimestamp(data.updated_at, mtimeMs);
  const lastUsedAt = parseTimestamp(data.last_used_at, updatedAt);
  const name = scalarString(data.name) ?? id;
  const description = scalarString(data.description) ?? deriveFallbackDescription(body);
  const compressionStage = parseCompressionStage(data.compression_stage);
  const compressedAt = parseOptionalTimestamp(data.compressed_at);

  return {
    id,
    name,
    description,
    created_at: createdAt,
    updated_at: updatedAt,
    last_used_at: lastUsedAt,
    compression_stage: compressionStage,
    compressed_at: compressedAt,
    path: filePath,
    content: body,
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

export async function listMemoryTopicsAt(root: string): Promise<MemoryTopicMeta[]> {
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

  const topics: MemoryTopicMeta[] = [];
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
      const parsed = parseTopicFile(id, filePath, raw, Math.round(stat.mtimeMs));
      const { content: _content, ...meta } = parsed;
      topics.push(meta);
    } catch {
      // 跳过并发删除或不可读文件
    }
  }

  topics.sort((a, b) => {
    if (b.last_used_at !== a.last_used_at) return b.last_used_at - a.last_used_at;
    return a.name.toLowerCase().localeCompare(b.name.toLowerCase());
  });
  return topics;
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

  const next: MemoryTopic = {
    id,
    name: trimmedName || existing?.name || id,
    description: sanitizedDescription || deriveFallbackDescription(sanitizedContent),
    created_at: existing?.created_at ?? now,
    updated_at: now,
    last_used_at: touchLastUsed ? now : (existing?.last_used_at ?? now),
    compression_stage: resetCompression ? 0 : (existing?.compression_stage ?? 0),
    compressed_at: resetCompression ? null : (existing?.compressed_at ?? null),
    path: filePath,
    content: sanitizedContent,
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

    const updated: MemoryTopic = {
      ...topic,
      last_used_at: now,
      compression_stage: 0,
      compressed_at: null,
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
export const listMemoryTopics = () => listMemoryTopicsAt(memoryRoot());
export const readMemoryTopic = (id: string) => readMemoryTopicAt(memoryRoot(), id);
export const saveMemoryTopic = (input: SaveTopicInput, options?: SaveTopicOptions) =>
  saveMemoryTopicAt(memoryRoot(), input, options);
export const deleteMemoryTopic = (id: string) => deleteMemoryTopicAt(memoryRoot(), id);
export const getMemoryOverview = () => getMemoryOverviewAt(memoryRoot());
export const touchMemoryTopicsUsed = (keys: string[], now?: number) =>
  touchMemoryTopicsUsedAt(memoryRoot(), keys, now);

// ---------------------------------------------------------------------------
// 系统提示词构建（全局记忆 + 同会话已加载主题 + 未加载主题目录）
// ---------------------------------------------------------------------------

export function buildMemorySystemPrompt(params: {
  globalContent: string;
  loadedTopics: Array<{ id: string; name: string; content: string }>;
  unloadedTopics: Array<{ id: string; name: string; description: string }>;
}): string | null {
  const globalText = params.globalContent.trim();
  const loaded = params.loadedTopics.filter((t) => t.content.trim().length > 0);
  const unloaded = params.unloadedTopics;

  if (!globalText && loaded.length === 0 && unloaded.length === 0) {
    return null;
  }

  const sections: string[] = [];

  if (globalText) {
    sections.push(
      [
        '## Global User Memory',
        '',
        'The following describes the user\'s basic background and preferred response style. Apply it naturally without explicitly mentioning "according to my memory" unless asked. If the current conversation contradicts memory, follow the current conversation.',
        '',
        globalText,
      ].join('\n'),
    );
  }

  if (loaded.length > 0) {
    const blocks = loaded.map((topic) =>
      `### ${topic.name} (${topic.id})\n${topic.content.trim()}`,
    );
    sections.push(
      [
        '## Active Topic Memory',
        '',
        'These topic memories are already loaded for the current conversation. Use them naturally when relevant and do not reload them unless needed.',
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
        'Additional topic-specific user memories are listed below. When the user\'s message clearly relates to one or more of these topics, call the `load_memory` tool with the matching topic ID(s) to read their details before answering. Do not load unrelated topics.',
        '',
        ...catalogLines,
      ].join('\n'),
    );
  }

  return sections.join('\n\n');
}

// ---------------------------------------------------------------------------
// 对话文本清洗与 JSON 解析工具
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
// 后台静默记忆提取与合并
// ---------------------------------------------------------------------------

interface ExtractionTopicOp {
  action?: string;
  id?: string;
  name?: string;
  description?: string;
  content?: string;
  new_facts?: string[];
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
  topics: MemoryTopicMeta[],
): MemoryLlmMessage[] {
  const topicCatalog =
    topics.length > 0
      ? topics.map((t) => `- ${t.id} (${t.name}): ${t.description || t.name}`).join('\n')
      : '(暂无已有主题)';

  return [
    {
      role: 'system',
      content: [
        '你是一个严格克制的个人长期记忆整理助手。请分析用户刚结束的一段对话，提取真正具备跨会话长期价值的信息。',
        '',
        '## 记忆分层规则',
        '1. **全局记忆（global_memory）**：只存放「用户基础信息」（如身份/职业/常用系统与设备/长期环境）和「回复风格偏好」（如简洁度、语言、排版习惯、沟通风格）。绝不要把具体游戏、具体项目、细分兴趣的细节放进全局记忆。',
        '2. **主题记忆（topic_updates）**：按具体主题分文件管理（例如某款游戏、某个开发项目、某项长期兴趣或工具链）。',
        '   - **优先复用已有主题**：如果新信息属于已有主题目录中的某个主题，必须使用 `action: "update"` 并填写已有 `id`，禁止拆出重复或过细的子主题。',
        '   - **谨慎新建主题**：只有出现全新的、有持续讨论价值的独立主题时才使用 `action: "create"`，`id` 必须为简短小写英文 kebab-case（如 `elden-ring`、`fedora-kde`）。',
        '',
        '## 严禁写入的内容',
        '- 一次性普通问答、百科知识、临时翻译/润色、偶发报错日志、AI 自己的推测。',
        '- 任何敏感凭据：API Key、密码、Token、私钥、手机号、证件号、银行卡号。',
        '- 如果本轮对话没有任何值得长期记住的新信息，直接返回 `{"should_update": false}`。',
        '',
        '## 输出格式（必须只输出合法 JSON，不要附带任何额外解释）',
        '{',
        '  "should_update": true,',
        '  "global_memory": "如果全局记忆有新增或修改，输出整理去重后的完整 Markdown 正文（保留仍有价值的旧内容，用简洁要点列表，分「## 用户基础信息」和「## 回复风格偏好」）；无变化则填 null",',
        '  "topic_updates": [',
        '    {',
        '      "action": "update",',
        '      "id": "已有主题的精确 id",',
        '      "name": "主题显示名称",',
        '      "description": "一句话概括该主题记录的内容（供 AI 按需判断是否加载）",',
        '      "new_facts": ["本次对话中该主题新增或变更的精炼要点"]',
        '    },',
        '    {',
        '      "action": "create",',
        '      "id": "new-topic-slug",',
        '      "name": "新主题名称",',
        '      "description": "一句话概括该主题记录的内容",',
        '      "content": "- 要点1\\n- 要点2"',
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
        '### 现有主题记忆目录',
        topicCatalog,
        '',
        '### 待分析对话',
        transcript,
      ].join('\n'),
    },
  ];
}

function buildTopicMergeMessages(
  existing: MemoryTopic,
  newFacts: string[],
  suggestedDescription?: string,
): MemoryLlmMessage[] {
  return [
    {
      role: 'system',
      content: [
        '你是一个个人记忆合并助手。请把新增事实合理合并到已有主题记忆的 Markdown 中：',
        '- 保留仍然有效的历史事实与偏好。',
        '- 如果新事实更新或推翻了旧信息（如进度推进、配置变更、结论修正），用最新信息覆盖旧条目，避免自相矛盾。',
        '- 合并去重，保持简洁清晰的 Markdown 列表格式，不记录敏感凭据。',
        '- 只输出合法 JSON：`{"description": "更新后的一句话摘要", "content": "合并后的完整 Markdown 正文"}`。',
      ].join('\n'),
    },
    {
      role: 'user',
      content: [
        `主题：${existing.name} (${existing.id})`,
        `当前摘要：${existing.description || '(无)'}`,
        suggestedDescription ? `建议摘要：${suggestedDescription}` : '',
        '',
        '### 已有记忆正文',
        existing.content || '(空)',
        '',
        '### 本次新增/变更事实',
        newFacts.map((fact) => `- ${fact}`).join('\n'),
      ]
        .filter(Boolean)
        .join('\n'),
    },
  ];
}

export async function extractMemoryFromConversationAt(
  root: string,
  messages: Array<{ role: string; content: string }>,
  callLlm: MemoryLlmCaller,
  options: { now?: number } = {},
): Promise<MemoryExtractionReport> {
  const report: MemoryExtractionReport = {
    global_updated: false,
    topics_updated: [],
    topics_created: [],
    skipped: false,
  };

  const transcript = formatConversationForExtraction(messages);
  if (!transcript) {
    report.skipped = true;
    return report;
  }

  const now = options.now ?? Date.now();
  const [globalMem, existingTopics] = await Promise.all([
    readGlobalMemoryAt(root),
    listMemoryTopicsAt(root),
  ]);

  const rawPlan = await callLlm(buildExtractionMessages(transcript, globalMem.content, existingTopics));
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

  // 2. 更新或创建主题记忆（单次最多处理 MAX_TOPICS_PER_EXTRACTION 个主题防失控）
  const ops = Array.isArray(plan.topic_updates) ? plan.topic_updates.slice(0, MAX_TOPICS_PER_EXTRACTION) : [];
  for (const op of ops) {
    if (!op || typeof op !== 'object') continue;
    const rawId = typeof op.id === 'string' ? op.id.trim() : '';
    const rawName = typeof op.name === 'string' ? op.name.trim() : '';
    const rawDesc = typeof op.description === 'string' ? op.description.trim() : '';

    // 优先匹配已有主题（按 id 或 name 忽略大小写），避免重复建主题或意外覆盖
    const matchedExisting = existingTopics.find(
      (t) =>
        (rawId && t.id.toLowerCase() === rawId.toLowerCase()) ||
        (rawName && t.name.toLowerCase() === rawName.toLowerCase()),
    );

    if (matchedExisting) {
      const existingTopic = await readMemoryTopicAt(root, matchedExisting.id);
      if (!existingTopic) continue;

      const newFacts = Array.isArray(op.new_facts)
        ? op.new_facts.map((f) => String(f).trim()).filter(Boolean)
        : typeof op.content === 'string' && op.content.trim()
          ? [op.content.trim()]
          : [];

      if (newFacts.length === 0) continue;

      const rawMerged = await callLlm(buildTopicMergeMessages(existingTopic, newFacts, rawDesc));
      const merged = parseJsonFromLlmOutput<MergedTopicPayload>(rawMerged);
      const nextContent =
        merged?.content && merged.content.trim()
          ? merged.content.trim()
          : `${existingTopic.content}\n${newFacts.map((f) => (f.startsWith('-') ? f : `- ${f}`)).join('\n')}`.trim();
      const nextDesc =
        (merged?.description && merged.description.trim()) ||
        rawDesc ||
        existingTopic.description;

      await saveMemoryTopicAt(
        root,
        {
          id: existingTopic.id,
          name: rawName || existingTopic.name,
          description: nextDesc,
          content: nextContent,
        },
        { now, touchLastUsed: true, resetCompression: true },
      );
      report.topics_updated.push(existingTopic.id);
      continue;
    }

    // 新建主题
    const initialContent =
      typeof op.content === 'string' && op.content.trim()
        ? op.content.trim()
        : Array.isArray(op.new_facts)
          ? op.new_facts
              .map((f) => String(f).trim())
              .filter(Boolean)
              .map((f) => (f.startsWith('-') ? f : `- ${f}`))
              .join('\n')
          : '';

    if (!initialContent) continue;

    const targetId = rawId && isValidTopicId(rawId) ? rawId : slugifyTopicId(rawId || rawName || initialContent);
    const created = await saveMemoryTopicAt(
      root,
      {
        id: targetId,
        name: rawName || targetId,
        description: rawDesc || deriveFallbackDescription(initialContent),
        content: initialContent,
      },
      { now, touchLastUsed: true, resetCompression: true },
    );
    existingTopics.push({
      id: created.id,
      name: created.name,
      description: created.description,
      created_at: created.created_at,
      updated_at: created.updated_at,
      last_used_at: created.last_used_at,
      compression_stage: created.compression_stage,
      compressed_at: created.compressed_at,
      path: created.path,
    });
    report.topics_created.push(created.id);
  }

  return report;
}

// ---------------------------------------------------------------------------
// 生命周期维护：1 个月轻度压缩 / 3 个月深度压缩 / 6 个月直接删除
// ---------------------------------------------------------------------------

function buildCompressionMessages(topic: MemoryTopic, targetStage: 1 | 2): MemoryLlmMessage[] {
  const instruction =
    targetStage === 1
      ? [
          '该主题记忆已超过 1 个月未被使用，请执行【轻度压缩】：',
          '- 去除临时性细节、排查过程与冗余描述。',
          '- 保留核心事实、关键偏好、当前状态与有效结论，篇幅精简至原来的 40%~60%。',
          '- 使用简洁的 Markdown 列表格式。',
        ].join('\n')
      : [
          '该主题记忆已超过 3 个月未被使用，请执行【深度压缩】：',
          '- 仅提炼 2~5 条最核心、最具长期价值的摘要要点，总字数控制在 250 字以内。',
          '- 同时精炼一句简短的 description，便于后续按需检索。',
          '- 使用简洁的 Markdown 列表格式。',
        ].join('\n');

  return [
    {
      role: 'system',
      content: [
        '你是一个个人记忆压缩助手。请按要求压缩主题记忆，不编造新事实，不泄露敏感凭据。',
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
    failed: [],
    checked_at: now,
  };

  const topics = await listMemoryTopicsAt(root);
  for (const meta of topics) {
    const idleMs = now - meta.last_used_at;

    // 1. 满 6 个月未使用：直接删除，无需调用 LLM
    if (idleMs >= MEMORY_DELETE_IDLE_MS) {
      try {
        const deleted = await deleteMemoryTopicAt(root, meta.id);
        if (deleted) report.deleted.push(meta.id);
      } catch (e: any) {
        report.failed.push({ id: meta.id, error: String(e?.message ?? e) });
      }
      continue;
    }

    // 2. 判断是否需要进入阶段 2（≥90天）或阶段 1（≥30天）
    const targetStage: 1 | 2 | null =
      idleMs >= MEMORY_STAGE2_IDLE_MS && meta.compression_stage < 2
        ? 2
        : idleMs >= MEMORY_STAGE1_IDLE_MS && meta.compression_stage < 1
          ? 1
          : null;

    if (!targetStage) continue;

    if (!callLlm) {
      report.failed.push({ id: meta.id, error: '未配置可用的记忆模型' });
      continue;
    }

    try {
      const topic = await readMemoryTopicAt(root, meta.id);
      if (!topic) continue;

      // 空正文无需调用模型，直接推进压缩阶段（保持原 last_used_at 不变）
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

      // 关键：压缩绝不刷新 last_used_at，确保后续可按原闲置时间推进到 3 月/6 月
      const compressed: MemoryTopic = {
        ...topic,
        description: nextDesc,
        content: nextContent,
        compression_stage: targetStage,
        compressed_at: now,
      };
      await atomicWriteFile(topic.path, serializeTopicMemory(compressed));

      if (targetStage === 2) {
        report.compressed_stage2.push(meta.id);
      } else {
        report.compressed_stage1.push(meta.id);
      }
    } catch (e: any) {
      report.failed.push({ id: meta.id, error: String(e?.message ?? e) });
    }
  }

  return report;
}
