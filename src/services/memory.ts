// =============================================================================
// Quick-Chat — Memory Service 前端客户端
// =============================================================================
// 所有记忆文件操作（~/.chat/memory/）与后台提取/压缩均在主进程完成，
// 本模块封装 memory:* IPC 命令与 memory:updated 事件订阅。
// =============================================================================

import { invoke, onEvent } from '@/services/bridge';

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

export interface MemorySettingsState {
  enabled: boolean;
  modelId: string | null;
  lastMaintenanceAt: number | null;
}

export interface MemoryMaintenanceReport {
  compressed_stage1: string[];
  compressed_stage2: string[];
  deleted: string[];
  failed: Array<{ id: string; error: string }>;
  checked_at: number;
}

export const getMemoryOverview = () => invoke<MemoryOverview>('memory:get_overview');

export const readMemoryTopic = (id: string) => invoke<MemoryTopic | null>('memory:read_topic', { id });

export const saveGlobalMemory = (content: string) =>
  invoke<GlobalMemory>('memory:save_global', { content });

export const saveMemoryTopic = (payload: {
  id?: string;
  name: string;
  description: string;
  content: string;
}) => invoke<MemoryTopic>('memory:save_topic', payload);

export const deleteMemoryTopic = (id: string) =>
  invoke<boolean>('memory:delete_topic', { id });

export const getMemorySettings = () =>
  invoke<MemorySettingsState>('memory:get_settings');

export const setMemoryEnabled = (enabled: boolean) =>
  invoke<MemorySettingsState>('memory:set_enabled', { enabled });

export const setMemoryModelId = (modelId: string | null) =>
  invoke<MemorySettingsState>('memory:set_model_id', { modelId });

export const runMemoryMaintenance = () =>
  invoke<MemoryMaintenanceReport | null>('memory:run_maintenance');

export const openMemoryDir = () => invoke<string>('memory:open_dir');

export const notifyMemoryTurnCompleted = (conversationId: string) =>
  invoke<void>('memory:notify_turn_completed', { conversationId });

export const subscribeMemoryUpdated = (listener: () => void): (() => void) =>
  onEvent('memory:updated', () => listener());
