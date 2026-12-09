// =============================================================================
// Quick-Chat Worker — Cloudflare D1 数据访问层
// =============================================================================
// 所有查询均显式传入 D1Database，不保存模块级可变状态。
// 敏感凭据（model_configs.api_key、app_settings.tavily_api_key）使用 AES-GCM 加密存库。
// =============================================================================

import { decryptSecret, encryptSecret, maskSecret } from './crypto.js';
import type {
  AttachmentRecord,
  CompressionStage,
  Conversation,
  ConversationMemoryState,
  ConversationSummary,
  EpochMillis,
  GlobalMemory,
  MemoryTier,
  MemoryTopic,
  MemoryTopicMeta,
  Message,
  ModelConfig,
  SearchResultItem,
  ShortTermMemoryItem,
  SkillMeta,
  SkillRecord,
  SystemPrompt,
  ThinkingEfforts,
  UUID,
} from './types.js';

const SENSITIVE_SETTINGS = new Set(['tavily_api_key']);
const CJK_REGEX = /[\u3400-\u9fff\uf900-\ufaff]/;

function escapeLikeQuery(query: string): string {
  return query.replace(/[\\%_]/g, (char) => `\\${char}`);
}

function buildLikeQuery(query: string): string {
  return `%${escapeLikeQuery(query.trim().toLowerCase())}%`;
}

export function buildFtsTokenQuery(query: string): string {
  return query
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => `"${word.replace(/"/g, '""')}"`)
    .join(' ');
}

function isMaskedPlaceholder(value: string, existingPlaintext: string): boolean {
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (!existingPlaintext) return false;
  return trimmed === maskSecret(existingPlaintext);
}

// ---------------------------------------------------------------------------
// 系统提示词预设 (System Prompts)
// ---------------------------------------------------------------------------

export async function getSystemPrompts(db: D1Database): Promise<SystemPrompt[]> {
  const { results } = await db
    .prepare('SELECT id, title, content, created_at, updated_at FROM system_prompts ORDER BY updated_at DESC')
    .all<SystemPrompt>();
  return results ?? [];
}

export async function saveSystemPrompt(db: D1Database, prompt: SystemPrompt): Promise<void> {
  await db.batch([
    db.prepare('DELETE FROM system_prompts WHERE title = ? AND id != ?').bind(prompt.title, prompt.id),
    db
      .prepare(
        `INSERT INTO system_prompts (id, title, content, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           title = excluded.title,
           content = excluded.content,
           updated_at = excluded.updated_at`,
      )
      .bind(prompt.id, prompt.title, prompt.content, prompt.created_at, prompt.updated_at),
  ]);
}

export async function deleteSystemPrompt(db: D1Database, id: UUID): Promise<void> {
  await db.prepare('DELETE FROM system_prompts WHERE id = ?').bind(id).run();
}

// ---------------------------------------------------------------------------
// 模型配置 (Model Configs)
// ---------------------------------------------------------------------------

interface ModelConfigRow {
  id: string;
  provider: string;
  model_id: string;
  display_name: string;
  api_key: string;
  api_endpoint: string | null;
  temperature: number;
  max_tokens: number | null;
  top_p: number;
  thinking_level: string | null;
  supports_vision: number;
  is_default: number;
  created_at: number;
  updated_at: number;
}

async function mapModelRow(
  row: ModelConfigRow,
  encryptionKey: string | undefined,
  maskKey: boolean,
): Promise<ModelConfig> {
  const plaintextKey = await decryptSecret(row.api_key, encryptionKey);
  const isGemini3 = row.model_id.includes('gemini-3');
  const thinkingLevel = row.thinking_level || (isGemini3 ? 'MEDIUM' : null);
  return {
    id: row.id,
    provider: row.provider,
    model_id: row.model_id,
    display_name: row.display_name,
    api_key: maskKey ? maskSecret(plaintextKey) : plaintextKey,
    has_api_key: plaintextKey.trim().length > 0,
    api_endpoint: row.api_endpoint,
    temperature: row.temperature,
    max_tokens: row.max_tokens,
    top_p: row.top_p,
    thinking_level: thinkingLevel,
    supports_vision: Boolean(row.supports_vision),
    is_default: Boolean(row.is_default),
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export async function getModelConfigsRaw(
  db: D1Database,
  encryptionKey?: string,
): Promise<ModelConfig[]> {
  const { results } = await db
    .prepare('SELECT * FROM model_configs ORDER BY created_at ASC')
    .all<ModelConfigRow>();
  return Promise.all((results ?? []).map((row) => mapModelRow(row, encryptionKey, false)));
}

export async function getModelConfigsMasked(
  db: D1Database,
  encryptionKey?: string,
): Promise<ModelConfig[]> {
  const { results } = await db
    .prepare('SELECT * FROM model_configs ORDER BY created_at ASC')
    .all<ModelConfigRow>();
  return Promise.all((results ?? []).map((row) => mapModelRow(row, encryptionKey, true)));
}

export async function getModelConfigRawById(
  db: D1Database,
  id: UUID,
  encryptionKey?: string,
): Promise<ModelConfig | null> {
  const row = await db
    .prepare('SELECT * FROM model_configs WHERE id = ?')
    .bind(id)
    .first<ModelConfigRow>();
  if (!row) return null;
  return mapModelRow(row, encryptionKey, false);
}

export async function saveModelConfig(
  db: D1Database,
  config: ModelConfig,
  encryptionKey?: string,
): Promise<ModelConfig> {
  const existing = await db
    .prepare('SELECT api_key FROM model_configs WHERE id = ?')
    .bind(config.id)
    .first<{ api_key: string }>();

  let storedApiKey: string;
  if (existing) {
    const existingPlain = await decryptSecret(existing.api_key, encryptionKey);
    if (isMaskedPlaceholder(config.api_key, existingPlain)) {
      storedApiKey = existing.api_key;
    } else {
      storedApiKey = await encryptSecret(config.api_key, encryptionKey);
    }
  } else if (config.copy_api_key_from_model_id) {
    const source = await db
      .prepare('SELECT api_key FROM model_configs WHERE id = ?')
      .bind(config.copy_api_key_from_model_id)
      .first<{ api_key: string }>();
    const sourcePlain = source ? await decryptSecret(source.api_key, encryptionKey) : '';
    if (source && isMaskedPlaceholder(config.api_key, sourcePlain)) {
      storedApiKey = source.api_key;
    } else {
      storedApiKey = await encryptSecret(config.api_key, encryptionKey);
    }
  } else {
    storedApiKey = await encryptSecret(config.api_key, encryptionKey);
  }

  const statements: D1PreparedStatement[] = [];
  if (config.is_default) {
    statements.push(db.prepare('UPDATE model_configs SET is_default = 0'));
  }

  statements.push(
    db
      .prepare(
        `INSERT INTO model_configs (
           id, provider, model_id, display_name, api_key, api_endpoint,
           temperature, max_tokens, top_p, thinking_level, supports_vision, is_default,
           created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           provider = excluded.provider,
           model_id = excluded.model_id,
           display_name = excluded.display_name,
           api_key = excluded.api_key,
           api_endpoint = excluded.api_endpoint,
           temperature = excluded.temperature,
           max_tokens = excluded.max_tokens,
           top_p = excluded.top_p,
           thinking_level = excluded.thinking_level,
           supports_vision = excluded.supports_vision,
           is_default = excluded.is_default,
           updated_at = excluded.updated_at`,
      )
      .bind(
        config.id,
        config.provider || 'openai_compatible',
        config.model_id,
        config.display_name,
        storedApiKey,
        config.api_endpoint ?? null,
        config.temperature,
        config.max_tokens ?? null,
        config.top_p,
        config.thinking_level ?? null,
        config.supports_vision ? 1 : 0,
        config.is_default ? 1 : 0,
        config.created_at,
        config.updated_at,
      ),
  );

  await db.batch(statements);
  const saved = await db
    .prepare('SELECT * FROM model_configs WHERE id = ?')
    .bind(config.id)
    .first<ModelConfigRow>();
  return mapModelRow(saved!, encryptionKey, true);
}

export async function updateModelConfig(
  db: D1Database,
  id: UUID,
  updates: Partial<Omit<ModelConfig, 'id' | 'created_at'>>,
  encryptionKey?: string,
): Promise<void> {
  const sets: string[] = [];
  const vals: unknown[] = [];

  if (updates.provider !== undefined) {
    sets.push('provider = ?');
    vals.push(updates.provider);
  }
  if (updates.model_id !== undefined) {
    sets.push('model_id = ?');
    vals.push(updates.model_id);
  }
  if (updates.display_name !== undefined) {
    sets.push('display_name = ?');
    vals.push(updates.display_name);
  }
  if (updates.api_key !== undefined) {
    const existing = await db
      .prepare('SELECT api_key FROM model_configs WHERE id = ?')
      .bind(id)
      .first<{ api_key: string }>();
    const existingPlain = existing ? await decryptSecret(existing.api_key, encryptionKey) : '';
    if (!isMaskedPlaceholder(updates.api_key, existingPlain)) {
      sets.push('api_key = ?');
      vals.push(await encryptSecret(updates.api_key, encryptionKey));
    }
  }
  if (updates.api_endpoint !== undefined) {
    sets.push('api_endpoint = ?');
    vals.push(updates.api_endpoint);
  }
  if (updates.temperature !== undefined) {
    sets.push('temperature = ?');
    vals.push(updates.temperature);
  }
  if (updates.max_tokens !== undefined) {
    sets.push('max_tokens = ?');
    vals.push(updates.max_tokens);
  }
  if (updates.top_p !== undefined) {
    sets.push('top_p = ?');
    vals.push(updates.top_p);
  }
  if (updates.thinking_level !== undefined) {
    sets.push('thinking_level = ?');
    vals.push(updates.thinking_level);
  }
  if (updates.supports_vision !== undefined) {
    sets.push('supports_vision = ?');
    vals.push(updates.supports_vision ? 1 : 0);
  }

  const statements: D1PreparedStatement[] = [];
  if (updates.is_default !== undefined) {
    if (updates.is_default) {
      statements.push(db.prepare('UPDATE model_configs SET is_default = 0'));
    }
    sets.push('is_default = ?');
    vals.push(updates.is_default ? 1 : 0);
  }

  sets.push('updated_at = ?');
  vals.push(Date.now());
  vals.push(id);

  statements.push(db.prepare(`UPDATE model_configs SET ${sets.join(', ')} WHERE id = ?`).bind(...vals));
  await db.batch(statements);
}

export async function deleteModelConfig(db: D1Database, id: UUID): Promise<void> {
  await db.prepare('DELETE FROM model_configs WHERE id = ?').bind(id).run();
}

// ---------------------------------------------------------------------------
// 应用设置 (App Settings)
// ---------------------------------------------------------------------------

export async function getAppSettingRaw(
  db: D1Database,
  key: string,
  encryptionKey?: string,
): Promise<string | null> {
  const row = await db
    .prepare('SELECT value FROM app_settings WHERE key = ?')
    .bind(key)
    .first<{ value: string }>();
  if (!row) return null;
  if (SENSITIVE_SETTINGS.has(key)) {
    return decryptSecret(row.value, encryptionKey);
  }
  return row.value;
}

export async function getAppSettingPublic(
  db: D1Database,
  key: string,
  encryptionKey?: string,
): Promise<string | null> {
  const raw = await getAppSettingRaw(db, key, encryptionKey);
  if (raw === null) return null;
  if (SENSITIVE_SETTINGS.has(key)) {
    return maskSecret(raw);
  }
  return raw;
}

export async function setAppSetting(
  db: D1Database,
  key: string,
  value: string,
  encryptionKey?: string,
): Promise<void> {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    await db.prepare('DELETE FROM app_settings WHERE key = ?').bind(key).run();
    return;
  }

  let stored = trimmed;
  if (SENSITIVE_SETTINGS.has(key)) {
    const existingRaw = await getAppSettingRaw(db, key, encryptionKey);
    if (existingRaw && trimmed === maskSecret(existingRaw)) {
      return;
    }
    stored = await encryptSecret(trimmed, encryptionKey);
  }

  await db
    .prepare(
      `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(key, stored, Date.now())
    .run();
}

// ---------------------------------------------------------------------------
// 思考强度缓存 (Thinking Efforts Cache)
// ---------------------------------------------------------------------------

export async function getThinkingEffortsCache(db: D1Database): Promise<Record<string, ThinkingEfforts>> {
  const { results } = await db
    .prepare('SELECT model_key, efforts, default_effort FROM thinking_efforts_cache')
    .all<{ model_key: string; efforts: string; default_effort: string | null }>();

  const cache: Record<string, ThinkingEfforts> = {};
  for (const row of results ?? []) {
    try {
      const efforts = JSON.parse(row.efforts);
      if (Array.isArray(efforts)) {
        cache[row.model_key] = {
          efforts: efforts.filter((e): e is string => typeof e === 'string'),
          defaultEffort: row.default_effort || null,
        };
      }
    } catch {
      // 跳过损坏缓存
    }
  }
  return cache;
}

export async function saveThinkingEffortsCache(
  db: D1Database,
  modelKey: string,
  efforts: ThinkingEfforts,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO thinking_efforts_cache (model_key, efforts, default_effort, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(model_key) DO UPDATE SET
         efforts = excluded.efforts,
         default_effort = excluded.default_effort,
         updated_at = excluded.updated_at`,
    )
    .bind(modelKey, JSON.stringify(efforts.efforts), efforts.defaultEffort, Date.now())
    .run();
}

// ---------------------------------------------------------------------------
// 会话 (Conversations)
// ---------------------------------------------------------------------------

export async function createConversation(db: D1Database, conv: Conversation): Promise<void> {
  await db
    .prepare(
      `INSERT INTO conversations (
         id, title, model_id, system_prompt, pinned, thinking_level,
         last_viewed_message_id, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         title = excluded.title,
         model_id = excluded.model_id,
         system_prompt = excluded.system_prompt,
         pinned = excluded.pinned,
         thinking_level = excluded.thinking_level,
         last_viewed_message_id = excluded.last_viewed_message_id,
         updated_at = excluded.updated_at`,
    )
    .bind(
      conv.id,
      conv.title,
      conv.model_id,
      conv.system_prompt ?? null,
      conv.pinned ?? 0,
      conv.thinking_level ?? null,
      conv.last_viewed_message_id ?? null,
      conv.created_at,
      conv.updated_at,
    )
    .run();
}

export async function getConversation(db: D1Database, id: UUID): Promise<Conversation | null> {
  const row = await db
    .prepare(
      `SELECT id, title, model_id, system_prompt, thinking_level, last_viewed_message_id,
              created_at, updated_at, pinned
       FROM conversations WHERE id = ?`,
    )
    .bind(id)
    .first<Conversation>();
  if (!row) return null;
  return {
    ...row,
    thinking_level: row.thinking_level || null,
  };
}

export async function updateConversation(
  db: D1Database,
  id: UUID,
  updates: Partial<
    Pick<
      Conversation,
      'title' | 'model_id' | 'system_prompt' | 'pinned' | 'thinking_level' | 'last_viewed_message_id' | 'updated_at'
    >
  >,
): Promise<void> {
  const sets: string[] = [];
  const vals: unknown[] = [];

  if (updates.title !== undefined) {
    sets.push('title = ?');
    vals.push(updates.title);
  }
  if (updates.model_id !== undefined) {
    sets.push('model_id = ?');
    vals.push(updates.model_id);
  }
  if (updates.system_prompt !== undefined) {
    sets.push('system_prompt = ?');
    vals.push(updates.system_prompt);
  }
  if (updates.pinned !== undefined) {
    sets.push('pinned = ?');
    vals.push(updates.pinned);
  }
  if (updates.thinking_level !== undefined) {
    sets.push('thinking_level = ?');
    vals.push(updates.thinking_level);
  }
  if (updates.last_viewed_message_id !== undefined) {
    sets.push('last_viewed_message_id = ?');
    vals.push(updates.last_viewed_message_id);
  }

  sets.push('updated_at = ?');
  vals.push(updates.updated_at ?? Date.now());
  vals.push(id);

  await db.prepare(`UPDATE conversations SET ${sets.join(', ')} WHERE id = ?`).bind(...vals).run();
}

export async function deleteConversation(db: D1Database, id: UUID): Promise<string[]> {
  const { results } = await db
    .prepare('SELECT r2_key FROM attachments WHERE conversation_id = ?')
    .bind(id)
    .all<{ r2_key: string }>();
  const r2Keys = (results ?? []).map((r) => r.r2_key);

  await db.batch([
    db.prepare('DELETE FROM attachments WHERE conversation_id = ?').bind(id),
    db.prepare('DELETE FROM messages WHERE conversation_id = ?').bind(id),
    db.prepare('DELETE FROM conversations WHERE id = ?').bind(id),
  ]);

  return r2Keys;
}

export async function getConversations(
  db: D1Database,
  limit = 100,
  offset = 0,
): Promise<ConversationSummary[]> {
  const { results } = await db
    .prepare(
      `WITH ranked_conversations AS (
         SELECT
           c.id,
           c.title,
           c.created_at,
           COALESCE(c.pinned, 0) AS pinned,
           COALESCE((
             SELECT m.created_at
             FROM messages m
             WHERE m.conversation_id = c.id
             ORDER BY m.created_at DESC
             LIMIT 1
           ), c.created_at) AS last_message_at,
           COALESCE((
             SELECT SUBSTR(m.content, 1, 120)
             FROM messages m
             WHERE m.conversation_id = c.id
             ORDER BY m.created_at DESC
             LIMIT 1
           ), '') AS last_message_preview
         FROM conversations c
         ORDER BY pinned DESC, last_message_at DESC
         LIMIT ? OFFSET ?
       )
       SELECT
         rc.*,
         COALESCE((
           SELECT COUNT(*)
           FROM messages m
           WHERE m.conversation_id = rc.id
         ), 0) AS message_count
       FROM ranked_conversations rc
       ORDER BY rc.pinned DESC, rc.last_message_at DESC`,
    )
    .bind(limit, offset)
    .all<ConversationSummary>();

  return (results ?? []).map((r) => ({
    id: r.id,
    title: r.title,
    created_at: r.created_at,
    last_message_at: r.last_message_at ?? r.created_at,
    last_message_preview: r.last_message_preview ?? '',
    message_count: r.message_count ?? 0,
    pinned: r.pinned ?? 0,
  }));
}

export async function searchConversations(
  db: D1Database,
  query: string,
  limit = 100,
  offset = 0,
): Promise<ConversationSummary[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const likeQuery = buildLikeQuery(trimmed);
  const ftsQuery = buildFtsTokenQuery(trimmed);
  const hasCjk = CJK_REGEX.test(trimmed);

  // 中文子串在 unicode61 下不易命中完整词元，使用 LIKE 兼容匹配；英文优先 FTS5
  if (!hasCjk && ftsQuery) {
    try {
      const { results } = await db
        .prepare(
          `WITH message_matches AS (
             SELECT
               m.conversation_id,
               MIN(rank) AS search_rank,
               MAX(m.created_at) AS matched_message_at
             FROM messages_fts
             JOIN messages m ON m.rowid = messages_fts.rowid
             WHERE messages_fts MATCH ?
             GROUP BY m.conversation_id
           )
           SELECT
             c.id,
             c.title,
             c.created_at,
             COALESCE(c.pinned, 0) AS pinned,
             COALESCE((
               SELECT m.created_at FROM messages m WHERE m.conversation_id = c.id ORDER BY m.created_at DESC LIMIT 1
             ), c.created_at) AS last_message_at,
             COALESCE((
               SELECT SUBSTR(m.content, 1, 120) FROM messages m WHERE m.conversation_id = c.id ORDER BY m.created_at DESC LIMIT 1
             ), '') AS last_message_preview,
             COALESCE((
               SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id
             ), 0) AS message_count
           FROM conversations c
           LEFT JOIN message_matches ON message_matches.conversation_id = c.id
           WHERE LOWER(c.title) LIKE ? ESCAPE '\\' OR message_matches.conversation_id IS NOT NULL
           ORDER BY
             pinned DESC,
             CASE WHEN LOWER(c.title) LIKE ? ESCAPE '\\' THEN 0 ELSE 1 END,
             COALESCE(message_matches.search_rank, 999999.0),
             COALESCE(message_matches.matched_message_at, last_message_at) DESC,
             last_message_at DESC
           LIMIT ? OFFSET ?`,
        )
        .bind(ftsQuery, likeQuery, likeQuery, limit, offset)
        .all<ConversationSummary>();
      if (results && results.length > 0) {
        return results;
      }
    } catch {
      // 回退到 LIKE 搜索
    }
  }

  const { results } = await db
    .prepare(
      `SELECT
         c.id,
         c.title,
         c.created_at,
         COALESCE(c.pinned, 0) AS pinned,
         COALESCE((
           SELECT m.created_at FROM messages m WHERE m.conversation_id = c.id ORDER BY m.created_at DESC LIMIT 1
         ), c.created_at) AS last_message_at,
         COALESCE((
           SELECT SUBSTR(m.content, 1, 120) FROM messages m WHERE m.conversation_id = c.id ORDER BY m.created_at DESC LIMIT 1
         ), '') AS last_message_preview,
         COALESCE((
           SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id
         ), 0) AS message_count
       FROM conversations c
       WHERE LOWER(c.title) LIKE ? ESCAPE '\\'
          OR EXISTS (
            SELECT 1 FROM messages m
            WHERE m.conversation_id = c.id AND LOWER(m.content) LIKE ? ESCAPE '\\'
          )
       ORDER BY
         pinned DESC,
         CASE WHEN LOWER(c.title) LIKE ? ESCAPE '\\' THEN 0 ELSE 1 END,
         last_message_at DESC
       LIMIT ? OFFSET ?`,
    )
    .bind(likeQuery, likeQuery, likeQuery, limit, offset)
    .all<ConversationSummary>();

  return results ?? [];
}

// ---------------------------------------------------------------------------
// 会话记忆状态（已加载主题 + 增量提取水位）
// ---------------------------------------------------------------------------

export async function getConversationMemoryState(
  db: D1Database,
  id: UUID,
): Promise<ConversationMemoryState | null> {
  const row = await db
    .prepare('SELECT loaded_memory_topics, memory_extracted_at FROM conversations WHERE id = ?')
    .bind(id)
    .first<{ loaded_memory_topics: string | null; memory_extracted_at: number | null }>();
  if (!row) return null;

  let topics: string[] = [];
  if (row.loaded_memory_topics) {
    try {
      const parsed = JSON.parse(row.loaded_memory_topics);
      if (Array.isArray(parsed)) {
        topics = parsed.filter((t): t is string => typeof t === 'string' && t.trim().length > 0);
      }
    } catch {
      topics = [];
    }
  }
  return {
    loaded_memory_topics: topics,
    memory_extracted_at: row.memory_extracted_at ?? null,
  };
}

export async function setConversationLoadedMemoryTopics(
  db: D1Database,
  id: UUID,
  topics: string[],
): Promise<void> {
  const unique = Array.from(new Set(topics.map((t) => t.trim()).filter(Boolean)));
  await db
    .prepare('UPDATE conversations SET loaded_memory_topics = ? WHERE id = ?')
    .bind(unique.length > 0 ? JSON.stringify(unique) : null, id)
    .run();
}

export async function setConversationMemoryExtractedAt(
  db: D1Database,
  id: UUID,
  extractedAt: number,
): Promise<void> {
  await db
    .prepare('UPDATE conversations SET memory_extracted_at = ? WHERE id = ?')
    .bind(extractedAt, id)
    .run();
}

export async function getCompletedMessagesAfter(
  db: D1Database,
  conversationId: UUID,
  afterTimestamp: number | null,
): Promise<Message[]> {
  if (afterTimestamp !== null) {
    const { results } = await db
      .prepare(
        `SELECT * FROM messages
         WHERE conversation_id = ?
           AND role IN ('user', 'assistant')
           AND status = 'completed'
           AND created_at > ?
         ORDER BY created_at ASC`,
      )
      .bind(conversationId, afterTimestamp)
      .all<Message>();
    return results ?? [];
  }

  const { results } = await db
    .prepare(
      `SELECT * FROM messages
       WHERE conversation_id = ?
         AND role IN ('user', 'assistant')
         AND status = 'completed'
       ORDER BY created_at ASC`,
    )
    .bind(conversationId)
    .all<Message>();
  return results ?? [];
}

// ---------------------------------------------------------------------------
// 消息 (Messages)
// ---------------------------------------------------------------------------

export async function saveMessage(db: D1Database, msg: Message): Promise<void> {
  try {
    await db
      .prepare(
        `INSERT INTO messages (
           id, conversation_id, role, content, reasoning_content, thinking_ms, thinking_summary,
           status, token_count, input_tokens, output_tokens, model_id, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           content = excluded.content,
           reasoning_content = excluded.reasoning_content,
           thinking_ms = excluded.thinking_ms,
           thinking_summary = excluded.thinking_summary,
           status = excluded.status,
           token_count = excluded.token_count,
           input_tokens = excluded.input_tokens,
           output_tokens = excluded.output_tokens,
           model_id = excluded.model_id,
           updated_at = excluded.updated_at`,
      )
      .bind(
        msg.id,
        msg.conversation_id,
        msg.role,
        msg.content,
        msg.reasoning_content ?? null,
        msg.thinking_ms ?? null,
        msg.thinking_summary ?? null,
        msg.status,
        msg.token_count ?? null,
        msg.input_tokens ?? null,
        msg.output_tokens ?? null,
        msg.model_id ?? null,
        msg.created_at,
        msg.updated_at,
      )
      .run();
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (!message.includes('thinking_summary') && !message.includes('no column named')) {
      throw e;
    }
    await db
      .prepare(
        `INSERT INTO messages (
           id, conversation_id, role, content, reasoning_content, thinking_ms,
           status, token_count, input_tokens, output_tokens, model_id, created_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           content = excluded.content,
           reasoning_content = excluded.reasoning_content,
           thinking_ms = excluded.thinking_ms,
           status = excluded.status,
           token_count = excluded.token_count,
           input_tokens = excluded.input_tokens,
           output_tokens = excluded.output_tokens,
           model_id = excluded.model_id,
           updated_at = excluded.updated_at`,
      )
      .bind(
        msg.id,
        msg.conversation_id,
        msg.role,
        msg.content,
        msg.reasoning_content ?? null,
        msg.thinking_ms ?? null,
        msg.status,
        msg.token_count ?? null,
        msg.input_tokens ?? null,
        msg.output_tokens ?? null,
        msg.model_id ?? null,
        msg.created_at,
        msg.updated_at,
      )
      .run();
  }
}

export async function updateMessage(
  db: D1Database,
  id: UUID,
  updates: Partial<
    Pick<
      Message,
      | 'content'
      | 'reasoning_content'
      | 'thinking_ms'
      | 'thinking_summary'
      | 'status'
      | 'token_count'
      | 'input_tokens'
      | 'output_tokens'
      | 'updated_at'
    >
  >,
): Promise<void> {
  const buildQuery = (includeSummary: boolean) => {
    const sets: string[] = [];
    const vals: unknown[] = [];

    if (updates.content !== undefined) {
      sets.push('content = ?');
      vals.push(updates.content);
    }
    if (updates.reasoning_content !== undefined) {
      sets.push('reasoning_content = ?');
      vals.push(updates.reasoning_content);
    }
    if (updates.thinking_ms !== undefined) {
      sets.push('thinking_ms = ?');
      vals.push(updates.thinking_ms);
    }
    if (includeSummary && updates.thinking_summary !== undefined) {
      sets.push('thinking_summary = ?');
      vals.push(updates.thinking_summary);
    }
    if (updates.status !== undefined) {
      sets.push('status = ?');
      vals.push(updates.status);
    }
    if (updates.token_count !== undefined) {
      sets.push('token_count = ?');
      vals.push(updates.token_count);
    }
    if (updates.input_tokens !== undefined) {
      sets.push('input_tokens = ?');
      vals.push(updates.input_tokens);
    }
    if (updates.output_tokens !== undefined) {
      sets.push('output_tokens = ?');
      vals.push(updates.output_tokens);
    }
    sets.push('updated_at = ?');
    vals.push(updates.updated_at ?? Date.now());
    vals.push(id);
    return { sql: `UPDATE messages SET ${sets.join(', ')} WHERE id = ?`, vals };
  };

  try {
    const { sql, vals } = buildQuery(true);
    await db.prepare(sql).bind(...vals).run();
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (!message.includes('thinking_summary') && !message.includes('no column named')) {
      throw e;
    }
    const { sql, vals } = buildQuery(false);
    await db.prepare(sql).bind(...vals).run();
  }
}

export async function getMessages(
  db: D1Database,
  conversationId: UUID,
  limit = 200,
  beforeTimestamp: EpochMillis | null = null,
): Promise<Message[]> {
  if (beforeTimestamp !== null) {
    const { results } = await db
      .prepare(
        `SELECT * FROM (
           SELECT * FROM messages
           WHERE conversation_id = ? AND created_at < ?
           ORDER BY created_at DESC
           LIMIT ?
         ) ORDER BY created_at ASC`,
      )
      .bind(conversationId, beforeTimestamp, limit)
      .all<Message>();
    return results ?? [];
  }

  const { results } = await db
    .prepare(
      `SELECT * FROM (
         SELECT * FROM messages
         WHERE conversation_id = ?
         ORDER BY created_at DESC
         LIMIT ?
       ) ORDER BY created_at ASC`,
    )
    .bind(conversationId, limit)
    .all<Message>();
  return results ?? [];
}

export async function deleteMessage(db: D1Database, id: UUID): Promise<string[]> {
  const { results } = await db
    .prepare('SELECT r2_key FROM attachments WHERE message_id = ?')
    .bind(id)
    .all<{ r2_key: string }>();
  const r2Keys = (results ?? []).map((r) => r.r2_key);

  await db.batch([
    db.prepare('DELETE FROM attachments WHERE message_id = ?').bind(id),
    db.prepare('DELETE FROM messages WHERE id = ?').bind(id),
  ]);

  return r2Keys;
}

export async function searchMessages(
  db: D1Database,
  query: string,
  conversationId: UUID | null = null,
  limit = 50,
  offset = 0,
): Promise<SearchResultItem[]> {
  const trimmed = query.trim();
  if (!trimmed) return [];

  const ftsQuery = buildFtsTokenQuery(trimmed);
  const likeQuery = buildLikeQuery(trimmed);
  const hasCjk = CJK_REGEX.test(trimmed);

  type RawSearchRow = Message & {
    conversation_title: string;
    snippet: string;
    rank: number;
  };

  const mapRow = (row: RawSearchRow): SearchResultItem => {
    const { conversation_title, snippet, rank, ...message } = row;
    return { message, conversation_title, snippet, rank };
  };

  if (!hasCjk && ftsQuery) {
    try {
      const sql = conversationId
        ? `SELECT m.*, c.title AS conversation_title,
                  snippet(messages_fts, 0, '<mark>', '</mark>', '...', 32) AS snippet,
                  rank
           FROM messages_fts
           JOIN messages m ON m.rowid = messages_fts.rowid
           JOIN conversations c ON c.id = m.conversation_id
           WHERE messages_fts MATCH ? AND m.conversation_id = ?
           ORDER BY rank
           LIMIT ? OFFSET ?`
        : `SELECT m.*, c.title AS conversation_title,
                  snippet(messages_fts, 0, '<mark>', '</mark>', '...', 32) AS snippet,
                  rank
           FROM messages_fts
           JOIN messages m ON m.rowid = messages_fts.rowid
           JOIN conversations c ON c.id = m.conversation_id
           WHERE messages_fts MATCH ?
           ORDER BY rank
           LIMIT ? OFFSET ?`;

      const stmt = conversationId
        ? db.prepare(sql).bind(ftsQuery, conversationId, limit, offset)
        : db.prepare(sql).bind(ftsQuery, limit, offset);
      const { results } = await stmt.all<RawSearchRow>();
      if (results && results.length > 0) {
        return results.map(mapRow);
      }
    } catch {
      // 回退 LIKE
    }
  }

  const sql = conversationId
    ? `SELECT m.*, c.title AS conversation_title,
              SUBSTR(m.content, 1, 160) AS snippet,
              0.0 AS rank
       FROM messages m
       JOIN conversations c ON c.id = m.conversation_id
       WHERE LOWER(m.content) LIKE ? ESCAPE '\\' AND m.conversation_id = ?
       ORDER BY m.created_at DESC
       LIMIT ? OFFSET ?`
    : `SELECT m.*, c.title AS conversation_title,
              SUBSTR(m.content, 1, 160) AS snippet,
              0.0 AS rank
       FROM messages m
       JOIN conversations c ON c.id = m.conversation_id
       WHERE LOWER(m.content) LIKE ? ESCAPE '\\'
       ORDER BY m.created_at DESC
       LIMIT ? OFFSET ?`;

  const stmt = conversationId
    ? db.prepare(sql).bind(likeQuery, conversationId, limit, offset)
    : db.prepare(sql).bind(likeQuery, limit, offset);
  const { results } = await stmt.all<RawSearchRow>();
  return (results ?? []).map(mapRow);
}

// ---------------------------------------------------------------------------
// 附件元数据 (Attachments)
// ---------------------------------------------------------------------------

export async function saveAttachmentRecord(db: D1Database, record: AttachmentRecord): Promise<void> {
  await db
    .prepare(
      `INSERT INTO attachments (
         id, conversation_id, message_id, name, mime_type, size, r2_key, text_content, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         conversation_id = COALESCE(excluded.conversation_id, attachments.conversation_id),
         message_id = COALESCE(excluded.message_id, attachments.message_id),
         text_content = COALESCE(excluded.text_content, attachments.text_content)`,
    )
    .bind(
      record.id,
      record.conversation_id,
      record.message_id,
      record.name,
      record.mime_type,
      record.size,
      record.r2_key,
      record.text_content,
      record.created_at,
    )
    .run();
}

export async function getAttachmentRecord(db: D1Database, id: UUID): Promise<AttachmentRecord | null> {
  return (
    (await db.prepare('SELECT * FROM attachments WHERE id = ?').bind(id).first<AttachmentRecord>()) ??
    null
  );
}

export async function deleteAttachmentRecord(db: D1Database, id: UUID): Promise<AttachmentRecord | null> {
  const existing = await getAttachmentRecord(db, id);
  if (!existing) return null;
  await db.prepare('DELETE FROM attachments WHERE id = ?').bind(id).run();
  return existing;
}

export async function linkAttachmentsToMessage(
  db: D1Database,
  attachmentIds: UUID[],
  conversationId: UUID | null,
  messageId: UUID,
): Promise<void> {
  if (attachmentIds.length === 0) return;
  await db.batch(
    attachmentIds.map((attId) =>
      db
        .prepare(
          `UPDATE attachments
           SET message_id = ?, conversation_id = COALESCE(?, conversation_id)
           WHERE id = ?`,
        )
        .bind(messageId, conversationId, attId),
    ),
  );
}

// ---------------------------------------------------------------------------
// 长期记忆表 (memory_global / memory_topics)
// ---------------------------------------------------------------------------

export async function readGlobalMemoryDb(db: D1Database): Promise<GlobalMemory> {
  const row = await db
    .prepare('SELECT content, updated_at FROM memory_global WHERE id = 1')
    .first<{ content: string; updated_at: number | null }>();
  return {
    content: row?.content ?? '',
    updated_at: row?.updated_at ?? null,
    path: 'cloud://memory/global.md',
  };
}

export async function writeGlobalMemoryDb(
  db: D1Database,
  content: string,
  now = Date.now(),
): Promise<GlobalMemory> {
  await db
    .prepare(
      `INSERT INTO memory_global (id, content, updated_at) VALUES (1, ?, ?)
       ON CONFLICT(id) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at`,
    )
    .bind(content, now)
    .run();
  return {
    content,
    updated_at: now,
    path: 'cloud://memory/global.md',
  };
}

interface MemoryTopicRow {
  id: string;
  name: string;
  description: string;
  tier?: string | null;
  reinforce_count?: number | null;
  short_term_count?: number | null;
  content?: string;
  created_at: number;
  updated_at: number;
  last_used_at: number;
  compression_stage: number;
  compressed_at: number | null;
}

interface ShortTermRow {
  topic_id: string;
  item_id: string;
  title: string;
  summary: string;
  session_count: number;
  conversation_ids: string;
  turn_count: number;
  effective_chars: number;
  score: number;
  first_seen_at: number;
  last_seen_at: number;
}

function toCompressionStage(v: number): CompressionStage {
  if (v === 2) return 2;
  if (v === 1) return 1;
  return 0;
}

function toMemoryTier(v: string | null | undefined): MemoryTier {
  return v === 'short_term' ? 'short_term' : 'long_term';
}

function mapShortTermRow(row: ShortTermRow): ShortTermMemoryItem {
  let conversationIds: string[] = [];
  if (row.conversation_ids) {
    try {
      const parsed = JSON.parse(row.conversation_ids);
      if (Array.isArray(parsed)) {
        conversationIds = parsed.map((v) => String(v ?? '').trim()).filter(Boolean);
      }
    } catch {
      conversationIds = [];
    }
  }
  return {
    id: row.item_id,
    title: row.title,
    summary: row.summary ?? '',
    session_count: Math.max(1, Number(row.session_count) || 1),
    conversation_ids: conversationIds,
    turn_count: Math.max(1, Number(row.turn_count) || 1),
    effective_chars: Math.max(0, Number(row.effective_chars) || 0),
    score: Number.isFinite(Number(row.score)) ? Number(row.score) : 1.0,
    first_seen_at: row.first_seen_at,
    last_seen_at: row.last_seen_at,
  };
}

function isLegacyMemorySchemaError(error: unknown): boolean {
  const msg = error instanceof Error ? error.message : String(error);
  return (
    msg.includes('memory_short_term_items') ||
    msg.includes('no such column: tier') ||
    msg.includes('no such column: reinforce_count') ||
    msg.includes('no column named tier') ||
    msg.includes('no column named reinforce_count')
  );
}

export async function listMemoryTopicsDb(db: D1Database): Promise<MemoryTopicMeta[]> {
  try {
    const { results } = await db
      .prepare(
        `SELECT
           t.id, t.name, t.description,
           COALESCE(t.tier, 'long_term') AS tier,
           COALESCE(t.reinforce_count, 0) AS reinforce_count,
           t.created_at, t.updated_at, t.last_used_at, t.compression_stage, t.compressed_at,
           (SELECT COUNT(*) FROM memory_short_term_items s WHERE s.topic_id = t.id) AS short_term_count
         FROM memory_topics t
         ORDER BY
           CASE WHEN COALESCE(t.tier, 'long_term') = 'long_term' THEN 0 ELSE 1 END ASC,
           t.last_used_at DESC,
           LOWER(t.name) ASC`,
      )
      .all<MemoryTopicRow>();

    return (results ?? []).map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      tier: toMemoryTier(r.tier),
      reinforce_count: Math.max(0, Number(r.reinforce_count) || 0),
      short_term_count: Math.max(0, Number(r.short_term_count) || 0),
      created_at: r.created_at,
      updated_at: r.updated_at,
      last_used_at: r.last_used_at,
      compression_stage: toCompressionStage(r.compression_stage),
      compressed_at: r.compressed_at ?? null,
      path: `cloud://memory/topics/${r.id}.md`,
    }));
  } catch (e) {
    if (!isLegacyMemorySchemaError(e)) throw e;
    const { results } = await db
      .prepare(
        `SELECT id, name, description, created_at, updated_at, last_used_at, compression_stage, compressed_at
         FROM memory_topics
         ORDER BY last_used_at DESC, LOWER(name) ASC`,
      )
      .all<MemoryTopicRow>();
    return (results ?? []).map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      tier: 'long_term',
      reinforce_count: 0,
      short_term_count: 0,
      created_at: r.created_at,
      updated_at: r.updated_at,
      last_used_at: r.last_used_at,
      compression_stage: toCompressionStage(r.compression_stage),
      compressed_at: r.compressed_at ?? null,
      path: `cloud://memory/topics/${r.id}.md`,
    }));
  }
}

export async function readAllMemoryTopicsDb(db: D1Database): Promise<MemoryTopic[]> {
  try {
    const [topicsRes, shortRes] = await Promise.all([
      db
        .prepare(
          `SELECT * FROM memory_topics
           ORDER BY
             CASE WHEN COALESCE(tier, 'long_term') = 'long_term' THEN 0 ELSE 1 END ASC,
             last_used_at DESC,
             LOWER(name) ASC`,
        )
        .all<MemoryTopicRow>(),
      db
        .prepare('SELECT * FROM memory_short_term_items ORDER BY last_seen_at DESC')
        .all<ShortTermRow>(),
    ]);

    const shortByTopic = new Map<string, ShortTermMemoryItem[]>();
    for (const row of shortRes.results ?? []) {
      const list = shortByTopic.get(row.topic_id) ?? [];
      list.push(mapShortTermRow(row));
      shortByTopic.set(row.topic_id, list);
    }

    return (topicsRes.results ?? []).map((row) => {
      const shortTerm = shortByTopic.get(row.id) ?? [];
      return {
        id: row.id,
        name: row.name,
        description: row.description,
        tier: toMemoryTier(row.tier),
        reinforce_count: Math.max(0, Number(row.reinforce_count) || 0),
        short_term_count: shortTerm.length,
        content: row.content ?? '',
        short_term: shortTerm,
        created_at: row.created_at,
        updated_at: row.updated_at,
        last_used_at: row.last_used_at,
        compression_stage: toCompressionStage(row.compression_stage),
        compressed_at: row.compressed_at ?? null,
        path: `cloud://memory/topics/${row.id}.md`,
      };
    });
  } catch (e) {
    if (!isLegacyMemorySchemaError(e)) throw e;
    const { results } = await db
      .prepare('SELECT * FROM memory_topics ORDER BY last_used_at DESC, LOWER(name) ASC')
      .all<MemoryTopicRow>();
    return (results ?? []).map((row) => ({
      id: row.id,
      name: row.name,
      description: row.description,
      tier: 'long_term',
      reinforce_count: 0,
      short_term_count: 0,
      content: row.content ?? '',
      short_term: [],
      created_at: row.created_at,
      updated_at: row.updated_at,
      last_used_at: row.last_used_at,
      compression_stage: toCompressionStage(row.compression_stage),
      compressed_at: row.compressed_at ?? null,
      path: `cloud://memory/topics/${row.id}.md`,
    }));
  }
}

export async function readMemoryTopicDb(db: D1Database, id: string): Promise<MemoryTopic | null> {
  try {
    const [row, shortRes] = await Promise.all([
      db.prepare('SELECT * FROM memory_topics WHERE id = ?').bind(id).first<MemoryTopicRow>(),
      db
        .prepare('SELECT * FROM memory_short_term_items WHERE topic_id = ? ORDER BY last_seen_at DESC')
        .bind(id)
        .all<ShortTermRow>(),
    ]);
    if (!row) return null;
    const shortTerm = (shortRes.results ?? []).map(mapShortTermRow);
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      tier: toMemoryTier(row.tier),
      reinforce_count: Math.max(0, Number(row.reinforce_count) || 0),
      short_term_count: shortTerm.length,
      content: row.content ?? '',
      short_term: shortTerm,
      created_at: row.created_at,
      updated_at: row.updated_at,
      last_used_at: row.last_used_at,
      compression_stage: toCompressionStage(row.compression_stage),
      compressed_at: row.compressed_at ?? null,
      path: `cloud://memory/topics/${row.id}.md`,
    };
  } catch (e) {
    if (!isLegacyMemorySchemaError(e)) throw e;
    const row = await db
      .prepare('SELECT * FROM memory_topics WHERE id = ?')
      .bind(id)
      .first<MemoryTopicRow>();
    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      tier: 'long_term',
      reinforce_count: 0,
      short_term_count: 0,
      content: row.content ?? '',
      short_term: [],
      created_at: row.created_at,
      updated_at: row.updated_at,
      last_used_at: row.last_used_at,
      compression_stage: toCompressionStage(row.compression_stage),
      compressed_at: row.compressed_at ?? null,
      path: `cloud://memory/topics/${row.id}.md`,
    };
  }
}

export async function upsertMemoryTopicDb(db: D1Database, topic: MemoryTopic): Promise<MemoryTopic> {
  const shortTerm = Array.isArray(topic.short_term) ? topic.short_term : [];
  const tier: MemoryTier = topic.tier === 'short_term' ? 'short_term' : 'long_term';
  const reinforceCount = Math.max(0, Math.floor(topic.reinforce_count ?? 0));

  try {
    const statements: D1PreparedStatement[] = [
      db
        .prepare(
          `INSERT INTO memory_topics (
             id, name, description, content, tier, reinforce_count, created_at, updated_at,
             last_used_at, compression_stage, compressed_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             description = excluded.description,
             content = excluded.content,
             tier = excluded.tier,
             reinforce_count = excluded.reinforce_count,
             updated_at = excluded.updated_at,
             last_used_at = excluded.last_used_at,
             compression_stage = excluded.compression_stage,
             compressed_at = excluded.compressed_at`,
        )
        .bind(
          topic.id,
          topic.name,
          topic.description,
          topic.content,
          tier,
          reinforceCount,
          topic.created_at,
          topic.updated_at,
          topic.last_used_at,
          topic.compression_stage,
          topic.compressed_at,
        ),
      db.prepare('DELETE FROM memory_short_term_items WHERE topic_id = ?').bind(topic.id),
      ...shortTerm.map((item) =>
        db
          .prepare(
            `INSERT INTO memory_short_term_items (
               topic_id, item_id, title, summary, session_count, conversation_ids,
               turn_count, effective_chars, score, first_seen_at, last_seen_at
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          .bind(
            topic.id,
            item.id,
            item.title,
            item.summary,
            item.session_count,
            JSON.stringify(item.conversation_ids ?? []),
            item.turn_count,
            item.effective_chars,
            item.score,
            item.first_seen_at,
            item.last_seen_at,
          ),
      ),
    ];

    await db.batch(statements);
  } catch (e) {
    if (!isLegacyMemorySchemaError(e)) throw e;
    await db
      .prepare(
        `INSERT INTO memory_topics (
           id, name, description, content, created_at, updated_at,
           last_used_at, compression_stage, compressed_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           name = excluded.name,
           description = excluded.description,
           content = excluded.content,
           updated_at = excluded.updated_at,
           last_used_at = excluded.last_used_at,
           compression_stage = excluded.compression_stage,
           compressed_at = excluded.compressed_at`,
      )
      .bind(
        topic.id,
        topic.name,
        topic.description,
        topic.content,
        topic.created_at,
        topic.updated_at,
        topic.last_used_at,
        topic.compression_stage,
        topic.compressed_at,
      )
      .run();
  }

  return {
    ...topic,
    tier,
    reinforce_count: reinforceCount,
    short_term: shortTerm,
    short_term_count: shortTerm.length,
    path: `cloud://memory/topics/${topic.id}.md`,
  };
}

export async function deleteMemoryTopicDb(db: D1Database, id: string): Promise<boolean> {
  try {
    const results = await db.batch([
      db.prepare('DELETE FROM memory_short_term_items WHERE topic_id = ?').bind(id),
      db.prepare('DELETE FROM memory_topics WHERE id = ?').bind(id),
    ]);
    return (results[1]?.meta?.changes ?? 0) > 0;
  } catch (e) {
    if (!isLegacyMemorySchemaError(e)) throw e;
    const res = await db.prepare('DELETE FROM memory_topics WHERE id = ?').bind(id).run();
    return (res.meta?.changes ?? 0) > 0;
  }
}

// ---------------------------------------------------------------------------
// Skills 云端表
// ---------------------------------------------------------------------------

interface SkillRow {
  id: string;
  name: string;
  description: string;
  content?: string;
  disable_model_invocation: number;
  source: string;
  has_assets: number;
  created_at: number;
  updated_at: number;
}

export async function listSkillsDb(db: D1Database): Promise<SkillMeta[]> {
  const { results } = await db
    .prepare(
      `SELECT id, name, description, disable_model_invocation, source, has_assets, created_at, updated_at
       FROM skills
       ORDER BY LOWER(name) ASC`,
    )
    .all<SkillRow>();

  return (results ?? []).map((r) => ({
    id: r.id,
    name: r.name,
    description: r.description,
    disable_model_invocation: Boolean(r.disable_model_invocation),
    source: r.source,
    path: `cloud://skills/${r.id}/SKILL.md`,
    has_assets: Boolean(r.has_assets),
  }));
}

export async function readSkillDb(db: D1Database, id: string): Promise<string | null> {
  const row = await db
    .prepare('SELECT content FROM skills WHERE id = ?')
    .bind(id)
    .first<{ content: string }>();
  return row?.content ?? null;
}

export async function saveSkillDb(
  db: D1Database,
  skill: {
    id: string;
    name: string;
    description: string;
    content: string;
    disable_model_invocation: boolean;
    source?: string;
    has_assets?: boolean;
  },
): Promise<SkillRecord> {
  const now = Date.now();
  await db
    .prepare(
      `INSERT INTO skills (
         id, name, description, content, disable_model_invocation, source, has_assets, created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         name = excluded.name,
         description = excluded.description,
         content = excluded.content,
         disable_model_invocation = excluded.disable_model_invocation,
         source = excluded.source,
         has_assets = excluded.has_assets,
         updated_at = excluded.updated_at`,
    )
    .bind(
      skill.id,
      skill.name,
      skill.description,
      skill.content,
      skill.disable_model_invocation ? 1 : 0,
      skill.source ?? 'cloud',
      skill.has_assets ? 1 : 0,
      now,
      now,
    )
    .run();

  return {
    id: skill.id,
    name: skill.name,
    description: skill.description,
    content: skill.content,
    disable_model_invocation: skill.disable_model_invocation,
    source: skill.source ?? 'cloud',
    path: `cloud://skills/${skill.id}/SKILL.md`,
    has_assets: Boolean(skill.has_assets),
    created_at: now,
    updated_at: now,
  };
}

export async function deleteSkillDb(db: D1Database, id: string): Promise<void> {
  await db.prepare('DELETE FROM skills WHERE id = ?').bind(id).run();
}
