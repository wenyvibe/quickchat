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
  use_skill: '加载技能',
  load_memory: '检索记忆',
  read_url: '读取网页',
  web_search: '搜索网页',
};

const TOOL_ACTIVITY_LABELS: Record<string, string> = {
  web_search: '正在搜索网页',
  read_url: '正在读取网页',
  use_skill: '正在加载技能',
  load_memory: '正在检索记忆',
};

export function formatToolActivityLabel(names: string[]): string {
  const unique = Array.from(new Set(names.map((n) => n.trim()).filter(Boolean)));
  if (unique.length === 0) return '正在调用工具';
  if (unique.length === 1) {
    return TOOL_ACTIVITY_LABELS[unique[0]] ?? '正在调用工具';
  }
  const first = TOOL_ACTIVITY_LABELS[unique[0]] ?? '正在调用工具';
  const rest = unique.slice(1).map((name) => TOOL_LABELS[name] ?? name);
  return `${first} · ${rest.join(' · ')}`;
}

export function formatThinkingDuration(ms: number): string {
  const sec = Math.floor(ms / 1000);
  if (sec < 1) return '不足 1 秒';
  if (sec < 60) return `${sec} 秒`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s > 0 ? `${m} 分 ${s} 秒` : `${m} 分钟`;
}

const THINKING_SUMMARY_MAX_LENGTH = 24;

const GENERIC_THINKING_HEADERS = new Set([
  'thinking',
  'thought',
  'thoughts',
  'thinking process',
  'reasoning',
  'analysis',
  'plan',
  'steps',
  '思考',
  '思考中',
  '正在思考',
  '正在思考中',
  '已思考',
  '思考过程',
  '分析过程',
  '推理过程',
  '步骤',
]);

const TOOL_LOG_LINE_REGEX = /^>\s*\*\*(搜索网页|读取网页|加载技能|检索记忆|调用工具)\*\*(?:[：:]\s*(.+))?$/;

function cleanSummaryPhrase(raw: string): string | null {
  const firstLine = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  if (!firstLine) return null;

  const cleaned = firstLine
    .replace(/^(?:思考过程|思考内容|思考摘要|思考总结|思考概括|总结|摘要|概括|描述|标题)\s*[:：]\s*/i, '')
    .replace(/^[-*•\d.、\s]+/, '')
    .replace(/^["'“‘「『《（(]+|["'”’」』》）)]+$/g, '')
    .replace(/\s+/g, ' ')
    .replace(/[。.!！?？,，、;；:：\s]+$/g, '')
    .trim();

  if (!cleaned || GENERIC_THINKING_HEADERS.has(cleaned.toLowerCase())) return null;
  const chars = Array.from(cleaned);
  return chars.slice(0, THINKING_SUMMARY_MAX_LENGTH).join('') || null;
}

function truncateChars(text: string, maxLen: number): string {
  const chars = Array.from(text.trim());
  if (chars.length <= maxLen) return chars.join('');
  return `${chars.slice(0, maxLen).join('')}…`;
}

export function extractFallbackThinkingSummary(reasoning: string): string | null {
  const trimmed = reasoning.trim();
  if (!trimmed) return null;

  const lines = trimmed.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  const headings: string[] = [];
  const seenHeadings = new Set<string>();
  const toolEntries: Array<{ action: string; detail: string }> = [];
  const proseLines: string[] = [];

  for (const line of lines) {
    const toolMatch = line.match(TOOL_LOG_LINE_REGEX);
    if (toolMatch) {
      toolEntries.push({
        action: toolMatch[1],
        detail: (toolMatch[2] ?? '').replace(/^`|`$/g, '').trim(),
      });
      continue;
    }

    const mdHeading = line.match(/^#{1,4}\s+(.+)$/);
    const boldHeading = line.match(
      /^(?:(?:\d+[.、)\s]+|[一二三四五六七八九十]+[、.．]\s*))?\*\*([^*\n]{2,32})\*\*[：:]?$/,
    );
    const rawHeading = mdHeading?.[1] ?? boldHeading?.[1] ?? null;

    if (rawHeading) {
      const normalized = rawHeading
        .replace(/^(?:step\s*\d+[:：.\s-]+|\d+[.、)\s]+|[一二三四五六七八九十]+[、.．]\s*)/i, '')
        .replace(/[*_`]+/g, '')
        .replace(/[：:。.!！?？,，、\s]+$/g, '')
        .trim();
      const key = normalized.toLowerCase();
      if (
        normalized.length >= 2 &&
        Array.from(normalized).length <= 22 &&
        !GENERIC_THINKING_HEADERS.has(key) &&
        !seenHeadings.has(key)
      ) {
        seenHeadings.add(key);
        headings.push(normalized);
      }
      continue;
    }

    proseLines.push(line);
  }

  if (headings.length >= 2) {
    const [first, second] = headings;
    const hasCjk = /[\u3400-\u9fff]/.test(first + second);
    const sep = hasCjk ? '和' : ' & ';
    const combined = `${first}${sep}${second}`;
    if (Array.from(combined).length <= (hasCjk ? 20 : 32)) {
      return combined;
    }
    return truncateChars(first, 20);
  }

  if (headings.length === 1) {
    return truncateChars(headings[0], 20);
  }

  for (const rawLine of proseLines) {
    const plain = rawLine
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
      .replace(/[`*_~>#]/g, ' ')
      .replace(/^[-•\d.、)\s]+/, '')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(
        /^(?:好的[，,。]?\s*|嗯[，,。]?\s*|首先[，,]?\s*|让我(?:们)?(?:先)?|我需要(?:先)?|用户(?:想|希望|要求|问(?:的是)?|询问|需要)|这个问题|先(?:来)?看看|接下来)/,
        '',
      )
      .replace(
        /^(?:okay,?\s*|let'?s\s+|let\s+me\s+|i\s+need\s+to\s+|first,?\s*|the\s+user\s+(?:is\s+asking|wants|asks)\s+(?:about\s+|to\s+)?)/i,
        '',
      )
      .trim();

    const firstClause = (plain.split(/[。！？!?；;]/)[0] || '').trim();
    const cleaned = cleanSummaryPhrase(firstClause);
    if (cleaned && Array.from(cleaned).length >= 4) {
      return truncateChars(cleaned, 20);
    }
  }

  if (toolEntries.length > 0) {
    const actions = Array.from(new Set(toolEntries.map((t) => t.action)));
    if (actions.length === 1) {
      const first = toolEntries[0];
      if (first.action === '搜索网页') {
        return first.detail ? `检索「${truncateChars(first.detail, 12)}」` : '搜索网页并整理结果';
      }
      if (first.action === '读取网页') return '读取网页内容并梳理';
      if (first.action === '加载技能') {
        return first.detail ? `加载「${truncateChars(first.detail, 12)}」技能` : '加载技能并分析';
      }
      if (first.action === '检索记忆') return '检索相关记忆并整理';
      return '调用工具并整理结果';
    }
    if (actions.includes('搜索网页') && actions.includes('读取网页')) {
      return '搜索并读取网页资料';
    }
    return `${actions.slice(0, 2).join('与')}并整理`;
  }

  return '已完成思考分析';
}
