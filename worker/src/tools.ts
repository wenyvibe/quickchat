// =============================================================================
// Quick-Chat Worker — 内置工具实现（read_url / web_search）
// =============================================================================
// - read_url：使用 Workers 原生 HTMLRewriter 做零开销流式正文提取（替代 linkedom）
// - web_search：调用 Tavily API，结果格式与桌面端 electron/commands.ts 对齐
// =============================================================================

const FETCH_URL_MAX_CHARS = 20_000;
const FETCH_URL_MAX_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 10;

const FETCH_URL_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const BLOCK_TAGS =
  'p, div, br, hr, li, ul, ol, tr, table, section, article, header, footer, aside, nav, h1, h2, h3, h4, h5, h6, blockquote, pre, figure, figcaption, form, fieldset, dl, dt, dd';

const STRIP_TAGS = 'script, style, noscript, template, svg, iframe';

export interface UrlContent {
  url: string;
  title: string | null;
  content: string;
  truncated: boolean;
}

export interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

function isBlockedHostname(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }

  // IPv4 内网 / 回环 / 云元数据网段拦截（防 SSRF）
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
  }

  // IPv6 ULA / link-local
  if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')) {
    return true;
  }

  return false;
}

function assertSafeHttpUrl(rawUrl: string): string {
  const url = rawUrl.trim();
  if (!(url.startsWith('http://') || url.startsWith('https://'))) {
    throw new Error(`仅支持 http/https 链接: ${url}`);
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`无效的链接地址: ${url}`);
  }
  if (isBlockedHostname(parsed.hostname)) {
    throw new Error(`出于安全限制，不允许访问内网地址: ${parsed.hostname}`);
  }
  return parsed.toString();
}

async function readStreamWithLimit(body: ReadableStream<Uint8Array> | null, maxBytes: number): Promise<Uint8Array> {
  if (!body) return new Uint8Array(0);
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      if (total + value.byteLength > maxBytes) {
        const remaining = maxBytes - total;
        if (remaining > 0) {
          chunks.push(value.subarray(0, remaining));
          total += remaining;
        }
        await reader.cancel();
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

function normalizeExtractedLines(raw: string): string {
  return raw
    .split('\n')
    .map((line) => line.split(/\s+/).join(' ').trim())
    .filter((line) => line.length > 0)
    .join('\n');
}

function fallbackStripHtml(html: string): { title: string | null; content: string } {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim() || null : null;
  const cleaned = html
    .replace(/<(script|style|noscript|template|svg|iframe|head)[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<\/?(?:p|div|br|hr|li|ul|ol|tr|table|section|article|header|footer|aside|nav|h[1-6]|blockquote|pre)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ');
  return { title, content: normalizeExtractedLines(cleaned) };
}

export async function extractHtmlText(html: string): Promise<{ title: string | null; content: string }> {
  if (typeof HTMLRewriter === 'undefined') {
    return fallbackStripHtml(html);
  }

  let titleBuf = '';
  let bodyBuf = '';
  let stripDepth = 0;
  let inBody = false;

  const rewriter = new HTMLRewriter()
    .on('title', {
      text(chunk) {
        if (!inBody) {
          titleBuf += chunk.text;
        }
      },
    })
    .on('body', {
      element(el) {
        inBody = true;
        el.onEndTag(() => {
          inBody = false;
        });
      },
      text(chunk) {
        if (stripDepth === 0) {
          bodyBuf += chunk.text;
        }
      },
    })
    .on(STRIP_TAGS, {
      element(el) {
        stripDepth += 1;
        el.onEndTag(() => {
          stripDepth = Math.max(0, stripDepth - 1);
        });
      },
    })
    .on(BLOCK_TAGS, {
      element(el) {
        if (inBody && stripDepth === 0) {
          bodyBuf += '\n';
          el.onEndTag(() => {
            if (inBody && stripDepth === 0) {
              bodyBuf += '\n';
            }
          });
        }
      },
    });

  // Consume transformed stream to trigger all HTMLRewriter callbacks
  const transformed = rewriter.transform(
    new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } }),
  );
  if (transformed.body) {
    const reader = transformed.body.getReader();
    try {
      while (true) {
        const { done } = await reader.read();
        if (done) break;
      }
    } finally {
      reader.releaseLock();
    }
  }

  const title = titleBuf.replace(/\s+/g, ' ').trim() || null;
  const content = normalizeExtractedLines(bodyBuf);
  if (!content && !title) {
    return fallbackStripHtml(html);
  }
  return { title, content };
}

export async function fetchUrl(rawUrl: string): Promise<UrlContent> {
  let current = assertSafeHttpUrl(rawUrl);
  let response: Response | null = null;

  for (let redirectCount = 0; ; redirectCount += 1) {
    let attempt: Response;
    try {
      attempt = await fetch(current, {
        headers: { 'User-Agent': FETCH_URL_USER_AGENT },
        redirect: 'manual',
        signal: AbortSignal.timeout(15_000),
      });
    } catch (e) {
      throw new Error(`请求网页失败: ${(e as Error).message}`);
    }

    if (REDIRECT_STATUSES.has(attempt.status)) {
      if (redirectCount >= MAX_REDIRECTS) {
        throw new Error('请求网页失败: 重定向次数超过限制');
      }
      const location = attempt.headers.get('location');
      if (!location) {
        response = attempt;
        break;
      }
      current = assertSafeHttpUrl(new URL(location, current).toString());
      continue;
    }

    response = attempt;
    break;
  }

  if (!response.ok) {
    throw new Error(`网页返回错误状态码: HTTP ${response.status}`);
  }

  const contentType = (response.headers.get('content-type') || '').toLowerCase();
  const bytes = await readStreamWithLimit(response.body, FETCH_URL_MAX_BYTES);
  const rawText = new TextDecoder('utf-8').decode(bytes);

  const isHtml =
    contentType.includes('text/html') ||
    contentType.includes('application/xhtml+xml') ||
    (!contentType && /<html[\s>]|<!doctype\s+html/i.test(rawText.slice(0, 512)));

  let title: string | null = null;
  let content: string;
  if (isHtml) {
    const extracted = await extractHtmlText(rawText);
    title = extracted.title;
    content = extracted.content;
  } else {
    content = rawText.trim();
  }

  if (!content.trim()) {
    throw new Error('网页正文为空或无法提取有效文本');
  }

  const chars = Array.from(content);
  const truncated = chars.length > FETCH_URL_MAX_CHARS;
  const finalContent = truncated ? chars.slice(0, FETCH_URL_MAX_CHARS).join('') : content;

  return {
    url: current,
    title,
    content: finalContent,
    truncated,
  };
}

export function formatUrlContent(result: UrlContent): string {
  const lines = [`以下是从 ${result.url} 抓取的网页内容：`, ''];
  if (result.title) {
    lines.push(`标题: ${result.title}`, '');
  }
  lines.push(result.content.trim());
  if (result.truncated) {
    lines.push('', '（正文过长，已截断，以上内容仅为开头部分。）');
  }
  lines.push('', '请基于以上网页内容回答用户的问题。');
  return lines.join('\n');
}

export function normalizeTavilySearchResponse(data: unknown): SearchResult[] {
  const results = Array.isArray((data as { results?: unknown })?.results)
    ? ((data as { results: unknown[] }).results)
    : [];

  return results
    .slice(0, 5)
    .map((item) => {
      const r = item as Record<string, unknown>;
      return {
        title: typeof r.title === 'string' ? r.title.trim() : '',
        url: typeof r.url === 'string' ? r.url.trim() : '',
        snippet: typeof r.content === 'string' ? r.content.trim() : '',
      };
    })
    .filter((item) => item.title || item.url || item.snippet);
}

export function formatSearchResults(query: string, results: SearchResult[]): string {
  if (results.length === 0) {
    return `搜索 "${query}" 未找到相关结果。`;
  }

  const lines = [`以下是关于 "${query}" 的搜索结果：`, ''];
  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    lines.push(`${i + 1}. ${r.title}`);
    if (r.url) lines.push(`   来源: ${r.url}`);
    if (r.snippet) lines.push(`   摘要: ${r.snippet}`);
    lines.push('');
  }
  lines.push('请基于以上搜索结果回答用户的问题，并在适当的地方引用来源。');
  return lines.join('\n');
}

export async function searchWeb(query: string, apiKey: string): Promise<unknown> {
  const trimmedKey = apiKey.trim();
  if (!trimmedKey) {
    throw new Error('Tavily API Key 未配置，请在 设置 → 通用 → 联网搜索 中填写 Tavily API Key');
  }

  const response = await fetch('https://api.tavily.com/search', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      api_key: trimmedKey,
      query,
      search_depth: 'basic',
      max_results: 5,
      include_answer: false,
    }),
    signal: AbortSignal.timeout(15_000),
  });

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    throw new Error(`Tavily 搜索请求失败 (${response.status}): ${text || response.statusText}`);
  }

  return response.json();
}
