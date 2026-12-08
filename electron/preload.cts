import { contextBridge, ipcRenderer, type IpcRendererEvent } from "electron";

function invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  return ipcRenderer.invoke("qc:invoke", cmd, args);
}

function onEvent(event: string, callback: (payload: unknown) => void): () => void {
  const channel = `qc:event:${event}`;
  const listener = (_event: IpcRendererEvent, payload: unknown) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

function loadClientSettingsSnapshot(): Record<string, string> {
  try {
    const data = ipcRenderer.sendSync("qc:client-settings:get-all");
    if (data && typeof data === "object" && !Array.isArray(data)) {
      return { ...(data as Record<string, string>) };
    }
  } catch {
    // 忽略主进程桥不可用时的异常
  }
  return {};
}

const clientSettingsCache: Record<string, string> = loadClientSettingsSnapshot();

const storage = {
  getItem(key: string): string | null {
    const k = String(key);
    return Object.prototype.hasOwnProperty.call(clientSettingsCache, k)
      ? clientSettingsCache[k]
      : null;
  },
  setItem(key: string, value: string): void {
    const k = String(key);
    const v = String(value);
    clientSettingsCache[k] = v;
    try {
      ipcRenderer.sendSync("qc:client-settings:set", k, v);
    } catch {
      // 内存缓存已更新，避免阻塞当前会话
    }
  },
  removeItem(key: string): void {
    const k = String(key);
    delete clientSettingsCache[k];
    try {
      ipcRenderer.sendSync("qc:client-settings:remove", k);
    } catch {
      // 内存缓存已更新，避免阻塞当前会话
    }
  },
};

contextBridge.exposeInMainWorld("__QC_BRIDGE__", {
  platform: process.platform,
  versions: process.versions,
  invoke,
  onEvent,
  storage,
});
