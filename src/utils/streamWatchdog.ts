// =============================================================================
// 流式输出看门狗：长时间无输出时先给出可见提示，再超时终止
// =============================================================================

/** 无任何流事件多久后在 UI 上提示「响应较慢」 */
export const STREAM_STALL_WARNING_MS = 20_000;
/** 模型阶段无任何流事件多久后判定超时并终止本次请求 */
export const STREAM_IDLE_TIMEOUT_MS = 60_000;
/** 工具执行阶段（联网搜索 / 读网页）允许的最长静默时间 */
export const STREAM_TOOL_TIMEOUT_MS = 120_000;

export type StreamWatchdogPhase = 'model' | 'tool';

export interface StreamWatchdogOptions {
  stallWarningMs?: number;
  idleTimeoutMs?: number;
  toolTimeoutMs?: number;
  onStall?: () => void;
  onTimeout: () => void;
}

export interface StreamWatchdog {
  /** 收到流事件时调用（重新计时）；返回调用前是否处于「响应较慢」提示状态 */
  touch: (phase?: StreamWatchdogPhase) => boolean;
  stop: () => void;
  readonly timedOut: boolean;
  readonly stalled: boolean;
}

export function createStreamWatchdog(options: StreamWatchdogOptions): StreamWatchdog {
  const stallWarningMs = options.stallWarningMs ?? STREAM_STALL_WARNING_MS;
  const idleTimeoutMs = options.idleTimeoutMs ?? STREAM_IDLE_TIMEOUT_MS;
  const toolTimeoutMs = options.toolTimeoutMs ?? STREAM_TOOL_TIMEOUT_MS;

  let stallTimer: ReturnType<typeof setTimeout> | null = null;
  let timeoutTimer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;
  let timedOut = false;
  let stalled = false;

  const clearTimers = () => {
    if (stallTimer !== null) clearTimeout(stallTimer);
    if (timeoutTimer !== null) clearTimeout(timeoutTimer);
    stallTimer = null;
    timeoutTimer = null;
  };

  const touch = (phase: StreamWatchdogPhase = 'model'): boolean => {
    const wasStalled = stalled;
    stalled = false;
    clearTimers();
    if (stopped) return wasStalled;
    if (phase === 'model' && stallWarningMs > 0 && stallWarningMs < idleTimeoutMs) {
      stallTimer = setTimeout(() => {
        stallTimer = null;
        if (stopped) return;
        stalled = true;
        options.onStall?.();
      }, stallWarningMs);
    }
    const limit = phase === 'tool' ? toolTimeoutMs : idleTimeoutMs;
    if (limit > 0) {
      timeoutTimer = setTimeout(() => {
        timeoutTimer = null;
        if (stopped) return;
        timedOut = true;
        stopped = true;
        clearTimers();
        options.onTimeout();
      }, limit);
    }
    return wasStalled;
  };

  return {
    touch,
    stop: () => {
      stopped = true;
      clearTimers();
    },
    get timedOut() {
      return timedOut;
    },
    get stalled() {
      return stalled;
    },
  };
}
