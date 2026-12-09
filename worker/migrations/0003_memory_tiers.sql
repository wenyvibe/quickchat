-- =============================================================================
-- Quick-Chat Cloudflare D1 Migration 0003: memory tiers, dynamic decay & short-term items
-- =============================================================================
-- 1. memory_topics 新增 tier（short_term 观察中 / long_term 长期）与 reinforce_count（动态衰减倍率）
-- 2. 新增 memory_short_term_items 子表，保存各主题下的短期观察条目与量化评分统计
-- =============================================================================

ALTER TABLE memory_topics ADD COLUMN tier TEXT NOT NULL DEFAULT 'long_term' CHECK (tier IN ('short_term', 'long_term'));
ALTER TABLE memory_topics ADD COLUMN reinforce_count INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS memory_short_term_items (
  topic_id         TEXT    NOT NULL REFERENCES memory_topics(id) ON DELETE CASCADE,
  item_id          TEXT    NOT NULL,
  title            TEXT    NOT NULL,
  summary          TEXT    NOT NULL DEFAULT '',
  session_count    INTEGER NOT NULL DEFAULT 1,
  conversation_ids TEXT    NOT NULL DEFAULT '[]',
  turn_count       INTEGER NOT NULL DEFAULT 1,
  effective_chars  INTEGER NOT NULL DEFAULT 0,
  score            REAL    NOT NULL DEFAULT 1.0,
  first_seen_at    INTEGER NOT NULL,
  last_seen_at     INTEGER NOT NULL,
  PRIMARY KEY (topic_id, item_id)
);

CREATE INDEX IF NOT EXISTS idx_memory_short_term_last_seen
  ON memory_short_term_items(last_seen_at DESC);

CREATE INDEX IF NOT EXISTS idx_memory_short_term_topic_last_seen
  ON memory_short_term_items(topic_id, last_seen_at DESC);
