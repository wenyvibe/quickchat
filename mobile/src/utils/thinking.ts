import type { ModelConfig, ThinkingEfforts } from '../types';

export const EFFORT_LABELS: Record<string, string> = {
  LOW: '低',
  MEDIUM: '中',
  HIGH: '高',
  low: '低',
  medium: '中',
  high: '高',
  max: '最大',
  xhigh: '超高',
  minimal: '极低',
};

export function effortLabel(effort: string | null | undefined): string {
  if (!effort) return '默认';
  return EFFORT_LABELS[effort] ?? effort;
}

export function isOpenRouterModel(model: Pick<ModelConfig, 'api_endpoint'>): boolean {
  return (model.api_endpoint ?? '').includes('openrouter.ai');
}

export function thinkingEffortsKey(model: Pick<ModelConfig, 'provider' | 'model_id'>): string {
  return `${model.provider}:${model.model_id}`;
}

export function resolveModelThinkingEfforts(
  model: ModelConfig | undefined,
  cache: Record<string, ThinkingEfforts>,
): ThinkingEfforts | null {
  if (!model) return null;
  if (model.model_id.toLowerCase().includes('gemini-3')) {
    return { efforts: ['LOW', 'MEDIUM', 'HIGH'], defaultEffort: 'MEDIUM' };
  }
  const key = thinkingEffortsKey(model);
  const cached = cache[key];
  if (cached && cached.efforts.length > 0) {
    return cached;
  }
  return null;
}

export const TOOL_LABELS: Record<string, string> = {
  use_skill: '加载 Skill',
  load_memory: '加载记忆',
  read_url: '读取网页',
  web_search: '联网搜索',
};
