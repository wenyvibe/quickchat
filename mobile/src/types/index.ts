export type EpochMillis = number;
export type UUID = string;

export type MessageRole = 'user' | 'assistant' | 'system';
export type MessageStatus = 'pending' | 'streaming' | 'completed' | 'error';
export type CompressionStage = 0 | 1 | 2;
export type MemoryTier = 'short_term' | 'long_term';
export type ThemeMode = 'light' | 'dark';

export interface FileAttachment {
  id: string;
  name: string;
  type: string;
  size: number;
  data: string;
  textContent?: string;
}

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

export interface MessageActivity {
  kind: 'thinking' | 'tool';
  label: string;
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
  activity?: MessageActivity | null;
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
  provider: string;
  model_id: string;
  display_name: string;
  api_key: string;
  has_api_key?: boolean;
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

export interface CloudConfig {
  baseUrl: string;
  authToken: string;
}

export interface CloudConnectionStatus {
  ok: boolean;
  latencyMs: number;
  d1: boolean;
  r2: boolean;
  authOk: boolean;
  version?: string;
  error?: string;
}

export interface CloudAttachmentResult {
  id: string;
  name: string;
  type: string;
  size: number;
  url: string;
  ref: string;
  textContent?: string;
  created_at: number;
}

export type AppScreen = 'chat' | 'settings' | 'models' | 'memory' | 'skills';
