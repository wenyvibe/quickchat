// =============================================================================
// Quick-Chat — 客户端本地设置存储（Electron 主进程持久化 + localStorage 兼容）
// =============================================================================
// 桌面端（Electron）优先读写主进程 userData/client-settings.json（经 preload 桥
// 同步暴露），不受 Chromium LevelDB 锁冲突、跨 origin 切换或异常退出未刷盘影响；
// 首次读取到旧版 localStorage 数据时自动回迁到主进程文件。纯浏览器/测试环境回退
// localStorage。
// =============================================================================

function getBridgeStorage() {
  return typeof window !== 'undefined' ? window.__QC_BRIDGE__?.storage : undefined;
}

export function getClientItem(key: string): string | null {
  const bridgeStorage = getBridgeStorage();
  if (bridgeStorage) {
    try {
      const stored = bridgeStorage.getItem(key);
      if (stored !== null) return stored;
    } catch {
      // 忽略桥存储异常，回退 localStorage
    }
  }

  let legacy: string | null = null;
  try {
    if (typeof localStorage !== 'undefined') {
      legacy = localStorage.getItem(key);
    }
  } catch {
    return null;
  }

  if (legacy !== null && bridgeStorage) {
    try {
      bridgeStorage.setItem(key, legacy);
    } catch {
      // 忽略自动回迁失败
    }
  }
  return legacy;
}

export function setClientItem(key: string, value: string): void {
  const bridgeStorage = getBridgeStorage();
  if (bridgeStorage) {
    try {
      bridgeStorage.setItem(key, value);
    } catch (error) {
      console.warn(`[clientStorage] 写入桌面持久化设置失败 (${key}):`, error);
    }
  }

  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, value);
    }
  } catch {
    // localStorage 不可用时不影响桌面主进程持久化
  }
}

export function removeClientItem(key: string): void {
  const bridgeStorage = getBridgeStorage();
  if (bridgeStorage) {
    try {
      bridgeStorage.removeItem(key);
    } catch (error) {
      console.warn(`[clientStorage] 删除桌面持久化设置失败 (${key}):`, error);
    }
  }

  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(key);
    }
  } catch {
    // 忽略 localStorage 删除异常
  }
}
