// =============================================================================
// Quick-Chat — SSE 传输层（Electron 主进程 fetch 流）
// =============================================================================
// 主进程（Node）全局 fetch 的 ReadableStream 原生支持增量交付。
// SSE 解析与业务逻辑都在 ai.ts，本模块只负责把「status / 错误体 / 逐段
// 文本」以迭代器形式交出去。
// =============================================================================

import { setTimeout as delay } from 'node:timers/promises';

const MAX_CONNECT_ATTEMPTS = 3;
const TRANSIENT_NETWORK_CODES = new Set([
  'ECONNRESET', 'ECONNREFUSED', 'EPIPE', 'ETIMEDOUT', 'EAI_AGAIN',
  'ENETUNREACH', 'EHOSTUNREACH',
  'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_HEADERS_TIMEOUT',
]);

// Node fetch 把底层网络错误包装成 TypeError('fetch failed')。
// 多地址连接失败时 cause 还可能是 AggregateError，需要保留各地址的错误码。
function networkErrorCodes(error: unknown, seen = new Set<object>()): string[] {
  if (!error || typeof error !== 'object' || seen.has(error)) return [];
  seen.add(error);
  const { code, cause, errors } = error as { code?: unknown; cause?: unknown; errors?: unknown };
  return [
    ...(typeof code === 'string' ? [code] : []),
    ...networkErrorCodes(cause, seen),
    ...(Array.isArray(errors) ? errors.flatMap(e => networkErrorCodes(e, seen)) : []),
  ];
}

export interface SseStream {
  status: number;
  statusText: string;
  ok: boolean;
  /** 读取完整响应体文本（错误分支用）；正常分支不应调用 */
  readAllText(): Promise<string>;
  /** 逐段文本（可能含不完整行），传输层 EOF 后 done；网络错误时抛出 */
  chunks(): AsyncGenerator<string, void, unknown>;
}

export async function openSseStream(
  url: string,
  headers: Record<string, string>,
  body: string,
  signal?: AbortSignal
): Promise<SseStream> {
  return openFetchSseStream(url, headers, body, signal);
}

async function openFetchSseStream(
  url: string,
  headers: Record<string, string>,
  body: string,
  signal?: AbortSignal
): Promise<SseStream> {
  const response = await fetchWithConnectRetry(url, headers, body, signal);

  return {
    status: response.status,
    statusText: response.statusText,
    ok: response.ok,
    async readAllText() {
      return response.text();
    },
    chunks: () => readBodyTextChunks(response.body),
  };
}

async function fetchWithConnectRetry(
  url: string,
  headers: Record<string, string>,
  body: string,
  signal?: AbortSignal
): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    signal?.throwIfAborted();
    try {
      // 只重试 fetch 在收到响应头之前的网络失败。HTTP 错误交给 ai.ts，
      // 已开始的响应体读取绝不重放，避免重复输出或工具调用。
      return await fetch(url, { method: 'POST', headers, body, signal });
    } catch (error) {
      signal?.throwIfAborted();
      if ((error as Error)?.name === 'AbortError') throw error;

      const codes = [...new Set(networkErrorCodes(error))];
      const retryable = codes.length > 0 && codes.every(code => TRANSIENT_NETWORK_CODES.has(code));
      if (!retryable || attempt >= MAX_CONNECT_ATTEMPTS) {
        if (codes.length === 0) throw error;
        const message = error instanceof Error ? error.message : String(error);
        throw new Error(`连接 AI 服务失败（已尝试 ${attempt} 次）：${message} [${codes.join(', ')}]`, { cause: error });
      }
      // 短暂退避也响应用户停止操作，停止后不再发起下一次请求。
      await delay(250 * 2 ** (attempt - 1), undefined, { signal });
    }
  }
}

async function* readBodyTextChunks(
  stream: ReadableStream<Uint8Array> | null
): AsyncGenerator<string, void, unknown> {
  if (!stream) return;
  const reader = stream.getReader();
  const decoder = new TextDecoder('utf-8');
  let finished = false;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        finished = true;
        break;
      }
      const text = decoder.decode(value, { stream: true });
      if (text) yield text;
    }
    const tail = decoder.decode();
    if (tail) yield tail;
  } finally {
    // [DONE]、流内错误、调用方提前退出均可能早于 HTTP EOF。
    // releaseLock 只解锁，不会停止下载；必须取消未读完的 body，释放连接资源。
    if (!finished) {
      try {
        await reader.cancel();
      } catch {
        // 连接已断开/被 abort 时 cancel 可能失败，不覆盖原始错误。
      }
    }
    reader.releaseLock();
  }
}
