// =============================================================================
// 多端同步版本号（轻量轮询）
// =============================================================================
// 各端（桌面 / 移动）通过 GET /api/sync/state 轮询读取「数据版本号」，版本号变化时
// 再按需拉取会话列表 / 当前会话消息 / 模型列表，实现一端写入、其他端数秒内可见。
//
// 版本号存放在已有的 app_settings 表（保留键前缀 __sync_rev:），无需新增迁移；
// 轮询每次只读 2 行主键记录，D1 读取成本可以忽略。
// =============================================================================

export type SyncScope = 'conversations' | 'models';

export const SYNC_SCOPES: readonly SyncScope[] = ['conversations', 'models'];
export const SYNC_REVISION_KEY_PREFIX = '__sync_rev:';

export interface SyncState {
  revisions: Record<SyncScope, string>;
  serverTime: number;
}

function revisionKey(scope: SyncScope): string {
  return `${SYNC_REVISION_KEY_PREFIX}${scope}`;
}

export const MESSAGE_TOMBSTONE_KEY_PREFIX = '__deleted_msg:';
/** 消息删除墓碑保留时长：远长于任何一次服务端回合 */
export const MESSAGE_TOMBSTONE_TTL_MS = 24 * 60 * 60 * 1000;

export function isReservedSyncSettingKey(key: string): boolean {
  return key.startsWith(SYNC_REVISION_KEY_PREFIX) || key.startsWith(MESSAGE_TOMBSTONE_KEY_PREFIX);
}

/**
 * 记录「该消息 ID 已被客户端删除 / 撤回」的墓碑（即使此刻消息尚未落库）。
 * 服务端托管回合在落库前后检查墓碑：客户端超时撤回后，仍在后台运行的回合
 * 不会再把这条消息写回 D1。顺带清理过期墓碑。
 */
export async function recordMessageTombstones(db: D1Database, ids: readonly string[]): Promise<void> {
  const unique = Array.from(new Set(ids.filter(Boolean)));
  if (unique.length === 0) return;
  const now = Date.now();
  await db.batch([
    ...unique.map((id) =>
      db
        .prepare(
          `INSERT INTO app_settings (key, value, updated_at) VALUES (?, '1', ?)
           ON CONFLICT(key) DO UPDATE SET updated_at = excluded.updated_at`,
        )
        .bind(`${MESSAGE_TOMBSTONE_KEY_PREFIX}${id}`, now),
    ),
    db
      .prepare('DELETE FROM app_settings WHERE key LIKE ? AND updated_at < ?')
      .bind(`${MESSAGE_TOMBSTONE_KEY_PREFIX}%`, now - MESSAGE_TOMBSTONE_TTL_MS),
  ]);
}

export async function hasMessageTombstone(db: D1Database, ids: readonly string[]): Promise<boolean> {
  const unique = Array.from(new Set(ids.filter(Boolean)));
  if (unique.length === 0) return false;
  const keys = unique.map((id) => `${MESSAGE_TOMBSTONE_KEY_PREFIX}${id}`);
  const row = await db
    .prepare(`SELECT 1 AS hit FROM app_settings WHERE key IN (${keys.map(() => '?').join(', ')}) LIMIT 1`)
    .bind(...keys)
    .first<{ hit: number }>();
  return Boolean(row?.hit);
}

/** 生成新版本号：毫秒时间戳 + 随机后缀，客户端只做相等比较。 */
function nextRevision(now: number): string {
  return `${now}-${crypto.randomUUID().slice(0, 8)}`;
}

export async function bumpSyncRevision(db: D1Database, scopes: readonly SyncScope[]): Promise<void> {
  const unique = Array.from(new Set(scopes));
  if (unique.length === 0) return;
  const now = Date.now();
  await db.batch(
    unique.map((scope) =>
      db
        .prepare(
          `INSERT INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        )
        .bind(revisionKey(scope), nextRevision(now), now),
    ),
  );
}

/** 写库后递增版本号；失败只记日志，不影响主流程。 */
export async function bumpSyncRevisionSafe(db: D1Database, scopes: readonly SyncScope[]): Promise<void> {
  try {
    await bumpSyncRevision(db, scopes);
  } catch (e) {
    console.error(
      JSON.stringify({
        message: 'bump sync revision failed',
        scopes,
        error: e instanceof Error ? e.message : String(e),
      }),
    );
  }
}

export async function getSyncState(db: D1Database): Promise<SyncState> {
  const keys = SYNC_SCOPES.map(revisionKey);
  const rows = await db
    .prepare(`SELECT key, value FROM app_settings WHERE key IN (${keys.map(() => '?').join(', ')})`)
    .bind(...keys)
    .all<{ key: string; value: string }>();
  const byKey = new Map((rows.results ?? []).map((r) => [r.key, r.value]));
  const revisions = {} as Record<SyncScope, string>;
  for (const scope of SYNC_SCOPES) {
    revisions[scope] = byKey.get(revisionKey(scope)) ?? '0';
  }
  return { revisions, serverTime: Date.now() };
}

/**
 * 根据请求方法与路径判断这次（成功的）写请求影响哪些同步范围。
 * 服务端托管回合（/runs）在回合内部的关键落库点自行递增，这里不处理。
 */
export function resolveMutationSyncScopes(method: string, pathname: string): SyncScope[] {
  const m = method.toUpperCase();
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return [];
  if (/^\/api\/conversations\/[^/]+\/runs\/?$/.test(pathname)) return [];
  if (pathname === '/api/admin/import') return ['conversations', 'models'];
  if (pathname === '/api/conversations' || pathname.startsWith('/api/conversations/')) return ['conversations'];
  if (pathname.startsWith('/api/messages/')) return ['conversations'];
  if (pathname === '/api/models' || pathname.startsWith('/api/models/')) return ['models'];
  if (pathname === '/api/system-prompts' || pathname.startsWith('/api/system-prompts/')) return ['models'];
  return [];
}
