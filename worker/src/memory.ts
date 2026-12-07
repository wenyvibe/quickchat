// =============================================================================
// Quick-Chat Worker — 云端长期记忆引擎与编排服务（Cloudflare D1）
// =============================================================================
// 复用桌面端 electron/memory.ts 的核心分层与衰减规则：
//   - memory_global：用户基础信息 + 回复风格偏好，始终注入，不衰减
//   - memory_topics：按需动态加载 + 30天轻度压缩 / 90天深度压缩 / 180天删除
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
  MemoryTopic,
  MemoryTopicMeta,
} from './types.js';

export const DAY_MS = 24 * 60 * 60 * 1000;
export const MEMORY_STAGE1_IDLE_MS = 30 * DAY_MS;
export const MEMORY_STAGE2_IDLE_MS = 90 * DAY_MS;
export const MEMORY_DELETE_IDLE_MS = 180 * DAY_MS;

const MAINTENANCE_INTERVAL_MS = 24 * 60 * 60 * 1000;
const TOUCH_DEBOUNCE_MS = 60_000;
const MAX_EXTRACTION_MESSAGES = 40;
const MAX_EXTRACTION_MSG_CHARS = 2000;
const MAX_EXTRACTION_TOTAL_CHARS = 16000;
const MAX_TOPICS_PER_EXTRACTION = 3;

export const MEMORY_ENABLED_SETTING = 'memory_enabled';
export const MEMORY_MODEL_ID_SETTING = 'memory_model_id';
export const MEMORY_LAST_ACTIVE_CONV_SETTING = 'memory_last_active_conversation_id';
export const MEMORY_LAST_MAINTENANCE_AT_SETTING = 'memory_last_maintenance_at';

export interface MemoryLlmMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export type MemoryLlmCaller = (messages: MemoryLlmMessage[]) => Promise<string>;

export interface ChatMemoryContext {
  enabled: boolean;
  getSnapshot: () => Promise<{
    globalContent: string;
    loadedTopics: Array<{ id: string; name: string; content: string }>;
    unloadedTopics: Array<{ id: string; name: string; description: string }>;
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

function deriveFallbackDescription(body: string): string {
  const firstLine = body
    .split('\n')
    .map((line) => line.replace(/^#+\s*/, '').replace(/^[-*]\s*/, '').trim())
    .find((line) => line.length > 0);
  return firstLine ? firstLine.slice(0, 80) : '';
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
  input: { id?: string; name: string; description: string; content: string },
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

  const next: MemoryTopic = {
    id,
    name: trimmedName || existing?.name || id,
    description: sanitizedDescription || deriveFallbackDescription(sanitizedContent),
    created_at: existing?.created_at ?? now,
    updated_at: now,
    last_used_at: touchLastUsed ? now : existing?.last_used_at ?? now,
    compression_stage: resetCompression ? 0 : existing?.compression_stage ?? 0,
    compressed_at: resetCompression ? null : existing?.compressed_at ?? null,
    path: `cloud://memory/topics/${id}.md`,
    content: sanitizedContent,
  };

  return upsertMemoryTopicDb(db, next);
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

    const updated: MemoryTopic = {
      ...topic,
      last_used_at: now,
      compression_stage: 0,
      compressed_at: null,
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
    const blocks = loaded.map((topic) => `### ${topic.name} (${topic.id})\n${topic.content.trim()}`);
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
        "Additional topic-specific user memories are listed below. When the user's message clearly relates to one or more of these topics, call the `load_memory` tool with the matching topic ID(s) to read their details before answering. Do not load unrelated topics.",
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
      getSnapshot: async () => ({ globalContent: '', loadedTopics: [], unloadedTopics: [] }),
      loadTopics: async () => ({ loaded: [], missing: [] }),
    };
  }

  return {
    enabled: true,
    getSnapshot: async () => {
      const [globalMem, allTopics, state] = await Promise.all([
        readGlobalMemoryDb(db),
        listMemoryTopicsDb(db),
        conversationId ? getConversationMemoryState(db, conversationId) : Promise.resolve(null),
      ]);

      const persistedIds = new Set(state?.loaded_memory_topics ?? []);
      const loadedTopics: Array<{ id: string; name: string; content: string }> = [];
      const unloadedTopics: Array<{ id: string; name: string; description: string }> = [];
      const idsToRefresh: string[] = [];
      const now = Date.now();

      for (const meta of allTopics) {
        if (persistedIds.has(meta.id)) {
          const full = await readMemoryTopicDb(db, meta.id);
          if (full && full.content.trim().length > 0) {
            loadedTopics.push({ id: full.id, name: full.name, content: full.content });
            if (now - full.last_used_at >= TOUCH_DEBOUNCE_MS || full.compression_stage > 0) {
              idsToRefresh.push(full.id);
            }
          }
        } else {
          unloadedTopics.push({ id: meta.id, name: meta.name, description: meta.description });
        }
      }

      if (idsToRefresh.length > 0) {
        const refreshPromise = touchMemoryTopicsUsed(db, idsToRefresh, now).catch((e) => {
          console.error(
            JSON.stringify({ message: 'memory touch refresh failed', error: e instanceof Error ? e.message : String(e) }),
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
      };
    },
    loadTopics: async (requestedIds: string[]) => {
      const result = await touchMemoryTopicsUsed(db, requestedIds);
      if (result.loaded.length > 0 && conversationId) {
        const state = await getConversationMemoryState(db, conversationId);
        const merged = [
          ...(state?.loaded_memory_topics ?? []),
          ...result.loaded.map((t) => t.id),
        ];
        await setConversationLoadedMemoryTopics(db, conversationId, merged);
      }
      return {
        loaded: result.loaded.map((t) => ({ id: t.id, name: t.name, content: t.content })),
        missing: result.missing,
      };
    },
  };
}

// ---------------------------------------------------------------------------
// 后台记忆提取与合并
// ---------------------------------------------------------------------------

export function cleanMessageForMemory(content: string): string {
  return content
    .replace(/<!--\s*skill-context:[\s\S]*?-->/g, ' ')
    .replace(/<!--\s*attachments:[\s\S]*?-->/g, ' ')
    .replace(/<!--\s*image-descriptions:[\s\S]*?-->/g, ' ')
    .replace(/!\[[^\]]*\]\((?:data:image\/[^)]+|qc-attachment:\/\/[^)]+|https?:\/\/[^)]+\/api\/attachments\/[^)]+)\)/g, '[图片]')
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
        '2. **主题记忆（topic_updates）**：按具体主题分条管理（例如某款游戏、某个开发项目、某项长期兴趣或工具链）。',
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

export async function extractMemoryFromMessages(
  db: D1Database,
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
    readGlobalMemoryDb(db),
    listMemoryTopicsDb(db),
  ]);

  const rawPlan = await callLlm(buildExtractionMessages(transcript, globalMem.content, existingTopics));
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
  for (const op of ops) {
    if (!op || typeof op !== 'object') continue;
    const rawId = typeof op.id === 'string' ? op.id.trim() : '';
    const rawName = typeof op.name === 'string' ? op.name.trim() : '';
    const rawDesc = typeof op.description === 'string' ? op.description.trim() : '';

    const matchedExisting = existingTopics.find(
      (t) =>
        (rawId && t.id.toLowerCase() === rawId.toLowerCase()) ||
        (rawName && t.name.toLowerCase() === rawName.toLowerCase()),
    );

    if (matchedExisting) {
      const existingTopic = await readMemoryTopicDb(db, matchedExisting.id);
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
        (merged?.description && merged.description.trim()) || rawDesc || existingTopic.description;

      await saveMemoryTopic(
        db,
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

    const targetId =
      rawId && isValidTopicId(rawId) ? rawId : slugifyTopicId(rawId || rawName || initialContent);
    const created = await saveMemoryTopic(
      db,
      {
        id: targetId,
        name: rawName || targetId,
        description: rawDesc || deriveFallbackDescription(initialContent),
        content: initialContent,
      },
      { now, touchLastUsed: true, resetCompression: true },
    );
    existingTopics.push(created);
    report.topics_created.push(created.id);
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
  );

  const latestCreatedAt = newMessages[newMessages.length - 1].created_at;
  await setConversationMemoryExtractedAt(db, conversationId, latestCreatedAt);

  if (report.global_updated || report.topics_updated.length > 0 || report.topics_created.length > 0) {
    console.log(
      JSON.stringify({
        message: 'memory extracted',
        conversationId,
        globalUpdated: report.global_updated,
        topicsUpdated: report.topics_updated,
        topicsCreated: report.topics_created,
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
    failed: [],
    checked_at: now,
  };

  const topics = await listMemoryTopicsDb(db);
  for (const meta of topics) {
    const idleMs = now - meta.last_used_at;

    if (idleMs >= MEMORY_DELETE_IDLE_MS) {
      try {
        const deleted = await deleteMemoryTopicDb(db, meta.id);
        if (deleted) report.deleted.push(meta.id);
      } catch (e) {
        report.failed.push({ id: meta.id, error: e instanceof Error ? e.message : String(e) });
      }
      continue;
    }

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
      const topic = await readMemoryTopicDb(db, meta.id);
      if (!topic) continue;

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
        compression_stage: targetStage,
        compressed_at: now,
      });

      if (targetStage === 2) {
        report.compressed_stage2.push(meta.id);
      } else {
        report.compressed_stage1.push(meta.id);
      }
    } catch (e) {
      report.failed.push({ id: meta.id, error: e instanceof Error ? e.message : String(e) });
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
      failed: report.failed.length,
    }),
  );

  return report;
}
