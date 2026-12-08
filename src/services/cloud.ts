// =============================================================================
// Quick-Chat — Cloudflare Workers 云端后端客户端
// =============================================================================
// 统一封装：
//   - 运行模式配置（本地 SQLite vs Cloudflare Workers 云端）
//   - Bearer Token 鉴权 HTTP 请求（cloudFetch）
//   - 标准 SSE 流式消费（cloudStreamSse）
//   - R2 附件上传（uploadCloudAttachment）
//   - 连接检测（testCloudConnection）与本地数据一键迁移（migrateLocalDataToCloud）
// =============================================================================

import { invoke, isElectron } from '@/services/bridge';

export type BackendMode = 'local' | 'cloud';

export interface CloudBackendConfig {
  mode: BackendMode;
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

export interface CloudImportCounts {
  models: number;
  systemPrompts: number;
  appSettings: number;
  thinkingEfforts: number;
  conversations: number;
  messages: number;
  memoryGlobal: boolean;
  memoryTopics: number;
  skills: number;
}

const STORAGE_KEY = 'quick_chat_cloud_config';
const listeners = new Set<() => void>();

export function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

function getEnvDefaults(): Partial<CloudBackendConfig> {
  try {
    const envUrl = typeof import.meta !== 'undefined' ? (import.meta.env?.VITE_CLOUD_API_URL as string | undefined) : undefined;
    const envToken = typeof import.meta !== 'undefined' ? (import.meta.env?.VITE_CLOUD_AUTH_TOKEN as string | undefined) : undefined;
    if (envUrl && envToken) {
      return {
        mode: isElectron() ? 'local' : 'cloud',
        baseUrl: normalizeBaseUrl(envUrl),
        authToken: envToken.trim(),
      };
    }
  } catch {
    // 忽略非 Vite 运行环境
  }
  return {};
}

function readStoredCloudConfigRaw(): string | null {
  const bridgeStorage = typeof window !== 'undefined' ? window.__QC_BRIDGE__?.storage : undefined;
  if (bridgeStorage) {
    try {
      const fromBridge = bridgeStorage.getItem(STORAGE_KEY);
      if (fromBridge !== null) return fromBridge;
    } catch {
      // 回退到 localStorage
    }
  }
  let legacy: string | null = null;
  try {
    if (typeof localStorage !== 'undefined') {
      legacy = localStorage.getItem(STORAGE_KEY);
    }
  } catch {
    return null;
  }
  if (legacy !== null && bridgeStorage) {
    try {
      bridgeStorage.setItem(STORAGE_KEY, legacy);
    } catch {
      // 忽略自动回迁失败
    }
  }
  return legacy;
}

function writeStoredCloudConfigRaw(raw: string): void {
  const bridgeStorage = typeof window !== 'undefined' ? window.__QC_BRIDGE__?.storage : undefined;
  if (bridgeStorage) {
    try {
      bridgeStorage.setItem(STORAGE_KEY, raw);
    } catch (e) {
      console.warn('[cloud] 写入桌面端持久化云端配置失败:', e);
    }
  }
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(STORAGE_KEY, raw);
    }
  } catch (e) {
    if (!bridgeStorage) {
      console.warn('[cloud] 保存云端配置失败:', e);
    }
  }
}

export function getCloudConfig(): CloudBackendConfig {
  const defaults = getEnvDefaults();
  try {
    const raw = readStoredCloudConfigRaw();
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<CloudBackendConfig>;
      return {
        mode: parsed.mode === 'cloud' ? 'cloud' : 'local',
        baseUrl: normalizeBaseUrl(parsed.baseUrl ?? defaults.baseUrl ?? ''),
        authToken: (parsed.authToken ?? defaults.authToken ?? '').trim(),
      };
    }
  } catch {
    // 忽略损坏配置或受限存储
  }
  return {
    mode: defaults.mode ?? 'local',
    baseUrl: defaults.baseUrl ?? '',
    authToken: defaults.authToken ?? '',
  };
}

export function saveCloudConfig(config: CloudBackendConfig): CloudBackendConfig {
  const normalized: CloudBackendConfig = {
    mode: config.mode === 'cloud' ? 'cloud' : 'local',
    baseUrl: normalizeBaseUrl(config.baseUrl),
    authToken: config.authToken.trim(),
  };
  writeStoredCloudConfigRaw(JSON.stringify(normalized));
  listeners.forEach((fn) => fn());
  return normalized;
}

export function subscribeCloudConfig(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function isCloudModeEnabled(): boolean {
  const cfg = getCloudConfig();
  return cfg.mode === 'cloud' && cfg.baseUrl.length > 0 && cfg.authToken.length > 0;
}

async function parseErrorResponse(response: Response): Promise<string> {
  try {
    const text = await response.text();
    if (!text) return `HTTP ${response.status} ${response.statusText}`;
    try {
      const json = JSON.parse(text) as { error?: string; message?: string };
      return json.error || json.message || text;
    } catch {
      return text;
    }
  } catch {
    return `HTTP ${response.status} ${response.statusText}`;
  }
}

export async function cloudFetch<T>(
  path: string,
  init: RequestInit & { baseUrlOverride?: string; authTokenOverride?: string } = {},
): Promise<T> {
  const cfg = getCloudConfig();
  const baseUrl = normalizeBaseUrl(init.baseUrlOverride ?? cfg.baseUrl);
  const authToken = (init.authTokenOverride ?? cfg.authToken).trim();
  if (!baseUrl) {
    throw new Error('未配置 Cloudflare Worker 地址');
  }

  const headers = new Headers(init.headers);
  if (authToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${authToken}`);
  }
  if (init.body && typeof init.body === 'string' && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const { baseUrlOverride: _b, authTokenOverride: _t, ...fetchInit } = init;
  const response = await fetch(`${baseUrl}${path}`, {
    ...fetchInit,
    headers,
  });

  if (!response.ok) {
    const detail = await parseErrorResponse(response);
    throw new Error(`云端请求失败 (${response.status}): ${detail}`);
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const contentType = response.headers.get('Content-Type') ?? '';
  if (contentType.includes('application/json')) {
    return (await response.json()) as T;
  }
  return (await response.text()) as unknown as T;
}

/**
 * 消费 Worker 返回的 SSE 流（格式：`event: <type>\ndata: <json>\n\n`）。
 */
export async function cloudStreamSse(
  path: string,
  body: unknown,
  options: {
    signal?: AbortSignal;
    onEvent: (event: string, data: unknown) => void;
  },
): Promise<void> {
  const cfg = getCloudConfig();
  if (!cfg.baseUrl) {
    throw new Error('未配置 Cloudflare Worker 地址');
  }

  const response = await fetch(`${cfg.baseUrl}${path}`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${cfg.authToken}`,
    },
    body: JSON.stringify(body),
    signal: options.signal,
  });

  if (!response.ok) {
    const detail = await parseErrorResponse(response);
    throw new Error(`云端流式请求失败 (${response.status}): ${detail}`);
  }

  const stream = response.body;
  if (!stream) {
    throw new Error('云端响应流为空');
  }

  const reader = stream.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';
  let currentEvent = 'message';
  let dataLines: string[] = [];

  const flushBlock = () => {
    if (dataLines.length === 0) {
      currentEvent = 'message';
      return;
    }
    const rawData = dataLines.join('\n').trim();
    const evt = currentEvent;
    currentEvent = 'message';
    dataLines = [];
    if (!rawData || rawData === '[DONE]') return;
    try {
      options.onEvent(evt, JSON.parse(rawData));
    } catch {
      options.onEvent(evt, rawData);
    }
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      while (true) {
        const idx = buffer.indexOf('\n');
        if (idx < 0) break;
        const line = buffer.slice(0, idx).replace(/\r$/, '');
        buffer = buffer.slice(idx + 1);

        if (line === '') {
          flushBlock();
          continue;
        }
        if (line.startsWith('event:')) {
          currentEvent = line.slice(6).trim() || 'message';
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trimStart());
        }
      }
    }

    buffer += decoder.decode();
    if (buffer.trim()) {
      for (const rawLine of buffer.split('\n')) {
        const line = rawLine.replace(/\r$/, '');
        if (line.startsWith('event:')) {
          currentEvent = line.slice(6).trim() || 'message';
        } else if (line.startsWith('data:')) {
          dataLines.push(line.slice(5).trimStart());
        }
      }
    }
    flushBlock();
  } finally {
    reader.releaseLock();
  }
}

export async function testCloudConnection(
  baseUrlInput: string,
  authTokenInput: string,
): Promise<CloudConnectionStatus> {
  const baseUrl = normalizeBaseUrl(baseUrlInput);
  const authToken = authTokenInput.trim();
  const start = performance.now();

  if (!baseUrl) {
    return { ok: false, latencyMs: 0, d1: false, r2: false, authOk: false, error: '请填写 Worker 地址' };
  }

  try {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    if (!healthRes.ok) {
      return {
        ok: false,
        latencyMs: Math.round(performance.now() - start),
        d1: false,
        r2: false,
        authOk: false,
        error: `健康检查失败 (HTTP ${healthRes.status})`,
      };
    }
    const health = (await healthRes.json()) as {
      ok?: boolean;
      d1?: boolean;
      r2?: boolean;
      version?: string;
      authConfigured?: boolean;
    };

    if (!authToken) {
      return {
        ok: false,
        latencyMs: Math.round(performance.now() - start),
        d1: Boolean(health.d1),
        r2: Boolean(health.r2),
        authOk: false,
        version: health.version,
        error: '健康检查通过，但未填写访问令牌（Auth Token）',
      };
    }

    const verifyRes = await fetch(`${baseUrl}/api/auth/verify`, {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    const latencyMs = Math.round(performance.now() - start);
    if (!verifyRes.ok) {
      const detail = await parseErrorResponse(verifyRes);
      return {
        ok: false,
        latencyMs,
        d1: Boolean(health.d1),
        r2: Boolean(health.r2),
        authOk: false,
        version: health.version,
        error: `令牌校验失败 (${verifyRes.status}): ${detail}`,
      };
    }

    return {
      ok: Boolean(health.d1) && Boolean(health.r2),
      latencyMs,
      d1: Boolean(health.d1),
      r2: Boolean(health.r2),
      authOk: true,
      version: health.version,
      ...(health.d1 ? {} : { error: 'D1 数据库未就绪，请先应用数据库迁移' }),
    };
  } catch (e) {
    return {
      ok: false,
      latencyMs: Math.round(performance.now() - start),
      d1: false,
      r2: false,
      authOk: false,
      error: e instanceof Error ? e.message : String(e),
    };
  }
}

export async function uploadCloudAttachment(params: {
  id?: string;
  name: string;
  type: string;
  data: string;
  conversationId?: string | null;
  messageId?: string | null;
  textContent?: string | null;
}): Promise<CloudAttachmentResult> {
  return cloudFetch<CloudAttachmentResult>('/api/attachments', {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

/**
 * Electron 桌面端专用：导出本地 SQLite + ~/.chat/memory + ~/.chat/skills 并一键幂等导入云端 Worker。
 */
export async function migrateLocalDataToCloud(
  baseUrlInput: string,
  authTokenInput: string,
): Promise<CloudImportCounts> {
  if (!isElectron()) {
    throw new Error('仅 Electron 桌面端支持导出本地数据');
  }
  const bundle = await invoke<Record<string, unknown>>('cloud:export_local_bundle');
  const result = await cloudFetch<{ ok: boolean; imported: CloudImportCounts }>('/api/admin/import', {
    method: 'POST',
    body: JSON.stringify(bundle),
    baseUrlOverride: baseUrlInput,
    authTokenOverride: authTokenInput,
  });
  return result.imported;
}
