// =============================================================================
// Quick-Chat Worker — 统一领域类型与前后端 API 契约
// =============================================================================
// 与桌面端 src/types/types.ts 保持结构兼容，同时面向未来独立移动端 UI 提供
// 清晰的 REST + SSE 契约。
// =============================================================================

export type EpochMillis = number;
export type UUID = string;

export type MessageRole = 'user' | 'assistant' | 'system';
export type MessageStatus = 'pending' | 'streaming' | 'completed' | 'error';
export type AIProvider = 'openai_compatible';
export type CompressionStage = 0 | 1 | 2;
export type MemoryTier = 'short_term' | 'long_term';

export interface ConversationSummary {
  id: UUID;
  title: string;
  created_at: EpochMillis;
  last_message_at: EpochMillis;
  last_message_preview: string;
  message_count: number;
  pinned?: number | null;
}

export interface Conversation {
  id: UUID;
  title: string;
  model_id: string;
  system_prompt: string | null;
  thinking_level: string | null;
  last_viewed_message_id: UUID | null;
  created_at: EpochMillis;
  updated_at: EpochMillis;
  pinned?: number | null;
}

export interface Message {
  id: UUID;
  conversation_id: UUID;
  role: MessageRole;
  content: string;
  reasoning_content?: string | null;
  thinking_ms?: number | null;
  thinking_summary?: string | null;
  status: MessageStatus;
  token_count: number | null;
  input_tokens: number | null;
  output_tokens: number | null;
  model_id: string | null;
  created_at: EpochMillis;
  updated_at: EpochMillis;
}

export interface SystemPrompt {
  id: UUID;
  title: string;
  content: string;
  created_at: EpochMillis;
  updated_at: EpochMillis;
}

export interface ModelConfig {
  id: UUID;
  provider: AIProvider | string;
  model_id: string;
  display_name: string;
  /** 云端 API 列表返回脱敏值（如 sk-1234…abcd）；创建/更新时可传新明文 Key */
  api_key: string;
  /** 是否已在服务端配置有效 Key（脱敏展示时供前端判断可用性） */
  has_api_key?: boolean;
  /** 新建同组模型时若未重填明文 Key，可指定从已有模型复制加密后的 Key */
  copy_api_key_from_model_id?: string | null;
  api_endpoint: string | null;
  temperature: number;
  max_tokens: number | null;
  top_p: number;
  thinking_level: string | null;
  supports_vision: boolean;
  is_default: boolean;
  created_at: EpochMillis;
  updated_at: EpochMillis;
}

export interface ThinkingEfforts {
  efforts: string[];
  defaultEffort: string | null;
}

export interface AttachmentRecord {
  id: UUID;
  conversation_id: UUID | null;
  message_id: UUID | null;
  name: string;
  mime_type: string;
  size: number;
  r2_key: string;
  text_content: string | null;
  created_at: EpochMillis;
}

export interface AttachmentResponse {
  id: UUID;
  name: string;
  type: string;
  size: number;
  url: string;
  ref: string;
  textContent?: string;
  created_at: EpochMillis;
}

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

export interface MemoryOverview {
  root: string;
  global: GlobalMemory;
  topics: MemoryTopicMeta[];
}

export interface MemorySettingsState {
  enabled: boolean;
  modelId: string | null;
  lastMaintenanceAt: number | null;
}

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

export interface SkillMeta {
  id: string;
  name: string;
  description: string;
  disable_model_invocation: boolean;
  source: string;
  path: string;
  has_assets: boolean;
}

export interface SkillRecord extends SkillMeta {
  content: string;
  created_at: EpochMillis;
  updated_at: EpochMillis;
}

export interface SearchResultItem {
  message: Message;
  conversation_title: string;
  snippet: string;
  rank: number;
}

export interface ConversationMemoryState {
  loaded_memory_topics: string[];
  memory_extracted_at: number | null;
}
