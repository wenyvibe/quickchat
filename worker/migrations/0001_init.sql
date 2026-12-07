-- =============================================================================
-- Quick-Chat Cloudflare D1 Initial Schema
-- =============================================================================
-- 与桌面端 SQLite Schema 对齐，并新增：
--   - attachments：R2 附件元数据（避免 base64 撑爆 D1 单行上限）
--   - memory_global / memory_topics：长期记忆云端表（替代 ~/.chat/memory/*.md）
--   - skills：自定义 Skill 云端表（桌面端/移动端共享）
-- =============================================================================

PRAGMA foreign_keys = ON;

-- 1. 会话表
CREATE TABLE IF NOT EXISTS conversations (
  id                     TEXT    PRIMARY KEY NOT NULL,
  title                  TEXT    NOT NULL DEFAULT '',
  model_id               TEXT    NOT NULL DEFAULT '',
  system_prompt          TEXT    DEFAULT NULL,
  pinned                 INTEGER NOT NULL DEFAULT 0,
  thinking_level         TEXT    DEFAULT NULL,
  last_viewed_message_id TEXT    DEFAULT NULL,
  loaded_memory_topics   TEXT    DEFAULT NULL,
  memory_extracted_at    INTEGER DEFAULT NULL,
  created_at             INTEGER NOT NULL,
  updated_at             INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_conversations_updated_at
  ON conversations(updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_conversations_pinned_updated
  ON conversations(pinned DESC, updated_at DESC);

-- 2. 消息表
CREATE TABLE IF NOT EXISTS messages (
  id                TEXT    PRIMARY KEY NOT NULL,
  conversation_id   TEXT    NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role              TEXT    NOT NULL CHECK (role IN ('user', 'assistant', 'system')),
  content           TEXT    NOT NULL DEFAULT '',
  reasoning_content TEXT    DEFAULT NULL,
  thinking_ms       INTEGER DEFAULT NULL,
  status            TEXT    NOT NULL DEFAULT 'completed' CHECK (status IN ('pending', 'streaming', 'completed', 'error')),
  token_count       INTEGER DEFAULT NULL,
  input_tokens      INTEGER DEFAULT NULL,
  output_tokens     INTEGER DEFAULT NULL,
  model_id          TEXT    DEFAULT NULL,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_messages_conversation_time
  ON messages(conversation_id, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_messages_status
  ON messages(status) WHERE status IN ('pending', 'streaming');

-- FTS5 全文检索（unicode61 兼容 Cloudflare D1）
CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
  content,
  content='messages',
  content_rowid='rowid',
  tokenize='unicode61 remove_diacritics 2'
);

CREATE TRIGGER IF NOT EXISTS trg_messages_fts_insert
  AFTER INSERT ON messages
BEGIN
  INSERT INTO messages_fts(rowid, content) VALUES (NEW.rowid, NEW.content);
END;

CREATE TRIGGER IF NOT EXISTS trg_messages_fts_update
  AFTER UPDATE OF content ON messages
BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, content) VALUES ('delete', OLD.rowid, OLD.content);
  INSERT INTO messages_fts(rowid, content) VALUES (NEW.rowid, NEW.content);
END;

CREATE TRIGGER IF NOT EXISTS trg_messages_fts_delete
  AFTER DELETE ON messages
BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, content) VALUES ('delete', OLD.rowid, OLD.content);
END;

-- 3. 附件元数据表（二进制存 R2）
CREATE TABLE IF NOT EXISTS attachments (
  id              TEXT    PRIMARY KEY NOT NULL,
  conversation_id TEXT    DEFAULT NULL REFERENCES conversations(id) ON DELETE SET NULL,
  message_id      TEXT    DEFAULT NULL REFERENCES messages(id) ON DELETE SET NULL,
  name            TEXT    NOT NULL,
  mime_type       TEXT    NOT NULL,
  size            INTEGER NOT NULL,
  r2_key          TEXT    NOT NULL UNIQUE,
  text_content    TEXT    DEFAULT NULL,
  created_at      INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_attachments_conversation
  ON attachments(conversation_id);

CREATE INDEX IF NOT EXISTS idx_attachments_message
  ON attachments(message_id);

-- 4. 系统提示词预设表
CREATE TABLE IF NOT EXISTS system_prompts (
  id         TEXT    PRIMARY KEY NOT NULL,
  title      TEXT    NOT NULL,
  content    TEXT    NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_system_prompts_updated_at
  ON system_prompts(updated_at DESC);

-- 5. 应用设置表（Tavily Key、记忆开关、记忆模型 ID、上次活跃会话等）
CREATE TABLE IF NOT EXISTS app_settings (
  key        TEXT    PRIMARY KEY NOT NULL,
  value      TEXT    NOT NULL,
  updated_at INTEGER NOT NULL
);

-- 6. AI 模型配置表（api_key 在存在 ENCRYPTION_KEY 时以 AES-GCM 密文存储）
CREATE TABLE IF NOT EXISTS model_configs (
  id              TEXT    PRIMARY KEY NOT NULL,
  provider        TEXT    NOT NULL CHECK (provider IN ('google_gemini', 'openrouter', 'openai_compatible')),
  model_id        TEXT    NOT NULL,
  display_name    TEXT    NOT NULL,
  api_key         TEXT    NOT NULL,
  api_endpoint    TEXT    DEFAULT NULL,
  temperature     REAL    NOT NULL DEFAULT 0.6 CHECK (temperature >= 0.0 AND temperature <= 2.0),
  max_tokens      INTEGER DEFAULT NULL CHECK (max_tokens IS NULL OR max_tokens > 0),
  top_p           REAL    NOT NULL DEFAULT 1.0 CHECK (top_p >= 0.0 AND top_p <= 1.0),
  thinking_level  TEXT    DEFAULT NULL,
  supports_vision INTEGER NOT NULL DEFAULT 0 CHECK (supports_vision IN (0, 1)),
  is_default      INTEGER NOT NULL DEFAULT 0 CHECK (is_default IN (0, 1)),
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_model_configs_provider_model
  ON model_configs(provider, model_id);

-- 7. 思考强度元数据缓存表
CREATE TABLE IF NOT EXISTS thinking_efforts_cache (
  model_key      TEXT    PRIMARY KEY NOT NULL,
  efforts        TEXT    NOT NULL,
  default_effort TEXT    DEFAULT NULL,
  updated_at     INTEGER NOT NULL
);

-- 8. 长期记忆：全局记忆（单行）
CREATE TABLE IF NOT EXISTS memory_global (
  id         INTEGER PRIMARY KEY CHECK (id = 1),
  content    TEXT    NOT NULL DEFAULT '',
  updated_at INTEGER DEFAULT NULL
);

-- 9. 长期记忆：主题记忆（按需动态加载 + 30/90/180 天生命周期）
CREATE TABLE IF NOT EXISTS memory_topics (
  id                TEXT    PRIMARY KEY NOT NULL,
  name              TEXT    NOT NULL,
  description       TEXT    NOT NULL DEFAULT '',
  content           TEXT    NOT NULL DEFAULT '',
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL,
  last_used_at      INTEGER NOT NULL,
  compression_stage INTEGER NOT NULL DEFAULT 0 CHECK (compression_stage IN (0, 1, 2)),
  compressed_at     INTEGER DEFAULT NULL
);

CREATE INDEX IF NOT EXISTS idx_memory_topics_last_used
  ON memory_topics(last_used_at DESC);

-- 10. 云端 Skills 表（桌面端与移动端共享）
CREATE TABLE IF NOT EXISTS skills (
  id                       TEXT    PRIMARY KEY NOT NULL,
  name                     TEXT    NOT NULL,
  description              TEXT    NOT NULL DEFAULT '',
  content                  TEXT    NOT NULL,
  disable_model_invocation INTEGER NOT NULL DEFAULT 0 CHECK (disable_model_invocation IN (0, 1)),
  source                   TEXT    NOT NULL DEFAULT 'cloud',
  has_assets               INTEGER NOT NULL DEFAULT 0 CHECK (has_assets IN (0, 1)),
  created_at               INTEGER NOT NULL,
  updated_at               INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_skills_name
  ON skills(name COLLATE NOCASE);
