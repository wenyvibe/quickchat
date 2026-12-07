// =============================================================================
// Quick-Chat — Skill Service（本地 ~/.chat/skills / Cloudflare D1 透明路由）
// =============================================================================

import { invoke, isElectron } from '@/services/bridge';
import { cloudFetch, isCloudModeEnabled } from '@/services/cloud';

export type SkillSource = 'claude' | 'codex' | 'builtin' | 'local' | 'cloud';

export interface SkillMeta {
  id: string;
  name: string;
  description: string;
  source: SkillSource | string;
  path: string;
  has_assets: boolean;
  disable_model_invocation: boolean;
}

export interface ImportedSkill {
  name: string;
  source: string;
}

export interface ImportReport {
  imported: ImportedSkill[];
  skipped_existing: string[];
}

export const listSkills = () =>
  isCloudModeEnabled()
    ? cloudFetch<SkillMeta[]>('/api/skills')
    : invoke<SkillMeta[]>('list_skills');

export const readSkill = async (id: string): Promise<string> => {
  if (isCloudModeEnabled()) {
    const res = await cloudFetch<{ id: string; content: string }>(
      `/api/skills/${encodeURIComponent(id)}`,
    );
    return res.content;
  }
  return invoke<string>('read_skill', { id });
};

export const createSkill = async (
  name: string,
  description: string,
  content: string,
  disableModelInvocation = false,
): Promise<string> => {
  if (isCloudModeEnabled()) {
    const saved = await cloudFetch<{ id: string }>('/api/skills', {
      method: 'POST',
      body: JSON.stringify({ name, description, content, disableModelInvocation }),
    });
    return saved.id;
  }
  return invoke<string>('create_skill', { name, description, content, disableModelInvocation });
};

export const deleteSkill = (id: string) =>
  isCloudModeEnabled()
    ? cloudFetch<void>(`/api/skills/${encodeURIComponent(id)}`, { method: 'DELETE' })
    : invoke<void>('delete_skill', { id });

export const importExternalSkills = async (): Promise<ImportReport> => {
  if (!isCloudModeEnabled()) {
    return invoke<ImportReport>('import_external_skills');
  }
  // 云端模式下若在桌面端，先从本地导入再同步到云端 D1
  if (!isElectron()) {
    return { imported: [], skipped_existing: [] };
  }
  const localReport = await invoke<ImportReport>('import_external_skills');
  const localSkills = await invoke<SkillMeta[]>('list_skills');
  const existingCloud = new Set((await cloudFetch<SkillMeta[]>('/api/skills')).map((s) => s.id));

  const imported: ImportedSkill[] = [];
  const skipped_existing: string[] = [...localReport.skipped_existing];

  for (const s of localSkills) {
    if (existingCloud.has(s.id)) {
      if (!skipped_existing.includes(s.name)) skipped_existing.push(s.name);
      continue;
    }
    try {
      const content = await invoke<string>('read_skill', { id: s.id });
      await cloudFetch('/api/skills', {
        method: 'POST',
        body: JSON.stringify({
          id: s.id,
          name: s.name,
          description: s.description,
          content,
          disableModelInvocation: s.disable_model_invocation,
          source: s.source,
        }),
      });
      imported.push({ name: s.name, source: s.source });
    } catch {
      // 忽略单个导入失败
    }
  }
  return { imported, skipped_existing };
};

export const ensureBuiltinSkill = async (): Promise<void> => {
  if (isCloudModeEnabled()) return;
  await invoke<void>('ensure_builtin_skill');
};

// =============================================================================
// 全局 Skill 列表缓存
// =============================================================================

let skillsCache: SkillMeta[] = [];
const listeners = new Set<() => void>();

export function getSkillsSnapshot(): SkillMeta[] {
  return skillsCache;
}

export function getAutoInvocableSkills(): SkillMeta[] {
  return skillsCache.filter((s) => !s.disable_model_invocation);
}

export function subscribeSkills(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function refreshSkills(): Promise<SkillMeta[]> {
  const list = await listSkills();
  skillsCache = list;
  listeners.forEach((l) => l());
  return list;
}
