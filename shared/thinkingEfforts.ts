// 桌面端和移动端使用同一套档位。defaultEffort 只用于提示，选择「默认」时不传 reasoning_effort。
interface ThinkingModel {
  provider: string;
  model_id: string;
  api_endpoint: string | null;
}

export interface ThinkingEfforts {
  efforts: string[];
  defaultEffort: string | null;
}

const labels: Record<string, string> = {
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '超高',
  max: '最大',
};

export function effortLabel(effort: string | null | undefined): string {
  return effort ? labels[effort.toLowerCase()] ?? effort : '默认';
}

export function isOpenRouterModel(model: Pick<ThinkingModel, 'api_endpoint'>): boolean {
  return (model.api_endpoint ?? '').toLowerCase().includes('openrouter.ai');
}

export function thinkingEffortsKey(model: Pick<ThinkingModel, 'provider' | 'model_id'>): string {
  return `${model.provider}:${model.model_id}`;
}

// https://ai.google.dev/gemini-api/docs/openai#thinking
const standard = ['low', 'medium', 'high'];
const extended = [...standard, 'xhigh'];
const flash = ['minimal', ...standard];
const geminiEfforts: Record<string, ThinkingEfforts> = {
  'gemini-4-neon': { efforts: extended, defaultEffort: 'high' },
  'gemini-4-hydrogen': { efforts: extended, defaultEffort: 'high' },
  'gemini-4-carbon': { efforts: standard, defaultEffort: 'medium' },
  'gemini-3.8-flash': { efforts: standard, defaultEffort: 'medium' },
  'gemini-3.6-flash': { efforts: flash, defaultEffort: 'medium' },
  'gemini-3.5-flash-lite': { efforts: flash, defaultEffort: 'minimal' },
  'gemini-3.1-flash-lite': { efforts: flash, defaultEffort: 'minimal' },
  'gemini-3.1-pro': { efforts: standard, defaultEffort: 'high' },
  'gemini-3-flash': { efforts: flash, defaultEffort: 'high' },
  'gemini-3-pro': { efforts: ['low', 'high'], defaultEffort: 'high' },
};

export function resolveModelThinkingEfforts(
  model: ThinkingModel | null | undefined,
  cache: Record<string, ThinkingEfforts>,
): ThinkingEfforts | null {
  if (!model) return null;
  if (isOpenRouterModel(model)) {
    const meta = cache[thinkingEffortsKey(model)];
    return meta?.efforts.length ? meta : null;
  }
  const id = model.model_id.trim().toLowerCase().split('/').pop()!.replace(/-preview$/, '');
  if (!id.startsWith('gemini-')) return null;
  // 保留旧版对其他 Gemini 3 兼容端点的三档支持。
  return geminiEfforts[id] ?? (/^gemini-3(?:[.-]|$)/.test(id) ? { efforts: standard, defaultEffort: null } : null);
}

/** 兼容旧版大写档位。显示和请求都使用校验后的值，避免把其他模型的档位发给当前模型。 */
export function resolveThinkingLevel(meta: ThinkingEfforts | null, level: string | null): string | null {
  if (!meta || !level) return null;
  return meta.efforts.find(effort => effort.toLowerCase() === level.toLowerCase()) ?? null;
}

export function thinkingLevelOnEdit(
  existing: (Pick<ThinkingModel, 'model_id' | 'api_endpoint'> & { thinking_level: string | null }) | null | undefined,
  modelId: string,
  endpoint: string,
): string | null {
  return existing?.model_id === modelId.trim() &&
    existing.api_endpoint?.replace(/\/+$/, '') === endpoint.trim().replace(/\/+$/, '')
    ? existing.thinking_level
    : null;
}
