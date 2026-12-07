// =============================================================================
// Quick-Chat — Memory Service 前端客户端（本地文件系统 / Cloudflare D1 透明路由）
// =============================================================================

import { invoke, onEvent } from '@/services/bridge';
import { cloudFetch, isCloudModeEnabled } from '@/services/cloud';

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

const cloudMemoryListeners = new Set<() => void>();

function emitCloudMemoryUpdated(): void {
  cloudMemoryListeners.forEach((fn) => fn());
}

export const getMemoryOverview = () =>
  isCloudModeEnabled()
    ? cloudFetch<MemoryOverview>('/api/memory/overview')
    : invoke<MemoryOverview>('memory:get_overview');

export const readMemoryTopic = async (id: string): Promise<MemoryTopic | null> => {
  if (isCloudModeEnabled()) {
    try {
      return await cloudFetch<MemoryTopic | null>(`/api/memory/topics/${encodeURIComponent(id)}`);
    } catch (e) {
      if (String(e).includes('(404)')) return null;
      throw e;
    }
  }
  return invoke<MemoryTopic | null>('memory:read_topic', { id });
};

export const saveGlobalMemory = async (content: string): Promise<GlobalMemory> => {
  if (isCloudModeEnabled()) {
    const saved = await cloudFetch<GlobalMemory>('/api/memory/global', {
      method: 'PUT',
      body: JSON.stringify({ content }),
    });
    emitCloudMemoryUpdated();
    return saved;
  }
  return invoke<GlobalMemory>('memory:save_global', { content });
};

export const saveMemoryTopic = async (payload: {
  id?: string;
  name: string;
  description: string;
  content: string;
}): Promise<MemoryTopic> => {
  if (isCloudModeEnabled()) {
    const saved = await cloudFetch<MemoryTopic>('/api/memory/topics', {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
    emitCloudMemoryUpdated();
    return saved;
  }
  return invoke<MemoryTopic>('memory:save_topic', payload);
};

export const deleteMemoryTopic = async (id: string): Promise<boolean> => {
  if (isCloudModeEnabled()) {
    const res = await cloudFetch<{ deleted: boolean }>(
      `/api/memory/topics/${encodeURIComponent(id)}`,
      { method: 'DELETE' },
    );
    emitCloudMemoryUpdated();
    return Boolean(res.deleted);
  }
  return invoke<boolean>('memory:delete_topic', { id });
};

export const getMemorySettings = () =>
  isCloudModeEnabled()
    ? cloudFetch<MemorySettingsState>('/api/memory/settings')
    : invoke<MemorySettingsState>('memory:get_settings');

export const setMemoryEnabled = (enabled: boolean) =>
  isCloudModeEnabled()
    ? cloudFetch<MemorySettingsState>('/api/memory/settings', {
        method: 'PATCH',
        body: JSON.stringify({ enabled }),
      })
    : invoke<MemorySettingsState>('memory:set_enabled', { enabled });

export const setMemoryModelId = (modelId: string | null) =>
  isCloudModeEnabled()
    ? cloudFetch<MemorySettingsState>('/api/memory/settings', {
        method: 'PATCH',
        body: JSON.stringify({ modelId }),
      })
    : invoke<MemorySettingsState>('memory:set_model_id', { modelId });

export const runMemoryMaintenance = async (): Promise<MemoryMaintenanceReport | null> => {
  if (isCloudModeEnabled()) {
    const report = await cloudFetch<MemoryMaintenanceReport | null>('/api/memory/maintenance', {
      method: 'POST',
    });
    emitCloudMemoryUpdated();
    return report;
  }
  return invoke<MemoryMaintenanceReport | null>('memory:run_maintenance');
};

export const openMemoryDir = async (): Promise<string> => {
  if (isCloudModeEnabled()) {
    throw new Error('云端模式下记忆存储在 Cloudflare D1，无本地目录');
  }
  return invoke<string>('memory:open_dir');
};

export const notifyMemoryTurnCompleted = (conversationId: string) =>
  isCloudModeEnabled()
    ? cloudFetch<void>('/api/memory/notify-turn-completed', {
        method: 'POST',
        body: JSON.stringify({ conversationId }),
      })
    : invoke<void>('memory:notify_turn_completed', { conversationId });

export const subscribeMemoryUpdated = (listener: () => void): (() => void) => {
  const unsubElectron = onEvent('memory:updated', () => listener());
  cloudMemoryListeners.add(listener);
  return () => {
    unsubElectron();
    cloudMemoryListeners.delete(listener);
  };
};
