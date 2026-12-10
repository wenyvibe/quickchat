// =============================================================================
// 多端同步：纯函数工具（无依赖；与桌面端 src/utils/syncMerge.ts 保持一致）
// =============================================================================

export type SyncScope = 'conversations' | 'models';
export type SyncRevisions = Record<SyncScope, string>;

/** 云端模式下轮询 /api/sync/state 的间隔（前台可见时） */
export const SYNC_POLL_INTERVAL_MS = 3000;

export function diffSyncRevisions(
  prev: SyncRevisions | null,
  next: SyncRevisions,
): Record<SyncScope, boolean> {
  if (!prev) return { conversations: false, models: false };
  return {
    conversations: prev.conversations !== next.conversations,
    models: prev.models !== next.models,
  };
}

/**
 * 用服务端会话列表刷新本地列表：
 * - 以服务端为准（标题 / 置顶 / 预览 / 消息数等）；
 * - 本地新建但服务端列表里还没有、且上次轮询也没见过的会话（创建请求仍在途）保留；
 * - 上次轮询见过、这次消失的会话视为已在其他端删除，丢弃。
 */
export function mergeConversationSummaries<T extends { id: string }>(
  local: T[],
  server: T[],
  prevServerIds: ReadonlySet<string> | null,
): T[] {
  const serverIds = new Set(server.map((c) => c.id));
  const pendingLocal = local.filter(
    (c) => !serverIds.has(c.id) && !(prevServerIds?.has(c.id) ?? false),
  );
  return [...pendingLocal, ...server];
}

export function findRemovedConversationIds<T extends { id: string }>(
  prevServerIds: ReadonlySet<string> | null,
  server: T[],
): string[] {
  if (!prevServerIds) return [];
  const serverIds = new Set(server.map((c) => c.id));
  return Array.from(prevServerIds).filter((id) => !serverIds.has(id));
}

/** 去掉附件签名 URL 中每次拉取都会变化的 exp/sig 参数，避免无意义的重渲染 */
export function normalizeSyncContent(content: string | null | undefined): string {
  return (content ?? '').replace(/(\/api\/attachments\/[A-Za-z0-9_-]+)\?[^)\s"']*/g, '$1');
}

interface SyncMessageLike {
  id: string;
  created_at: number;
  status: string;
  content: string;
  reasoning_content?: string | null;
  thinking_summary?: string | null;
}

function sameMessage(a: SyncMessageLike, b: SyncMessageLike): boolean {
  return (
    a.status === b.status &&
    normalizeSyncContent(a.content) === normalizeSyncContent(b.content) &&
    (a.reasoning_content ?? null) === (b.reasoning_content ?? null) &&
    (a.thinking_summary ?? null) === (b.thinking_summary ?? null)
  );
}

/**
 * 把服务端拉取的最新一页消息合并进本地已加载的消息：
 * - remoteIsComplete=false（拉满一页）时，保留本地比该页更早的历史（分页加载过的旧消息）；
 * - 内容未变化的消息复用本地对象引用（memo 化消息气泡不重渲染）；
 * - 完全无变化时返回原数组引用，调用方可据此跳过 setState。
 */
export function mergeRemoteMessages<T extends SyncMessageLike>(
  local: T[],
  remote: T[],
  remoteIsComplete: boolean,
): T[] {
  const localById = new Map(local.map((m) => [m.id, m]));
  const oldestRemoteAt = remote.length > 0 ? remote[0].created_at : Number.POSITIVE_INFINITY;
  const remoteIds = new Set(remote.map((m) => m.id));
  const olderLocal = remoteIsComplete
    ? []
    : local.filter((m) => m.created_at < oldestRemoteAt && !remoteIds.has(m.id));
  const merged = [
    ...olderLocal,
    ...remote.map((m) => {
      const existing = localById.get(m.id);
      return existing && sameMessage(existing, m) ? existing : m;
    }),
  ];
  if (merged.length === local.length && merged.every((m, i) => m === local[i])) {
    return local;
  }
  return merged;
}
