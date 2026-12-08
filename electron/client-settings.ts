// =============================================================================
// Quick-Chat — Electron 主进程客户端设置持久化（client-settings.json）
// =============================================================================
// 将原本仅存放在渲染进程 localStorage 的桌面端本地配置（云端连接配置、主题、
// 全局快捷键、图片解析模型、侧边栏宽度等）持久化到 userData/client-settings.json。
//
// 相比 Chromium localStorage（LevelDB 单写锁、按 origin 隔离、异步延迟刷盘）：
//   1. 不持有长生命周期文件锁，即便存在遗留进程或跨 dev/打包 origin 切换也能可靠落盘；
//   2. 写入采用“读盘合并 + 同目录临时文件 fsync + 原子 rename”，避免进程异常退出丢配置；
//   3. 独立于 SQLite app_settings，不随云端迁移导出，也不包含在 dev:fresh 清库范围内。
// =============================================================================

import fs from "node:fs";
import path from "node:path";

const SETTINGS_FILENAME = "client-settings.json";

let settingsDir = "";

export function setClientSettingsDir(dir: string): void {
  settingsDir = dir;
}

export function clientSettingsPath(): string {
  if (!settingsDir) return "";
  return path.join(settingsDir, SETTINGS_FILENAME);
}

function readStoreFromDisk(filePath: string): Record<string, string> {
  if (!filePath) return {};
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const result: Record<string, string> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "string") {
        result[k] = v;
      }
    }
    return result;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | null)?.code;
    if (code !== "ENOENT") {
      console.warn("[client-settings] 读取客户端配置失败，使用空配置回退:", error);
    }
    return {};
  }
}

function renameWithRetry(tmpPath: string, targetPath: string): void {
  let lastError: unknown;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      fs.renameSync(tmpPath, targetPath);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException | null)?.code;
      lastError = error;
      if (code !== "EPERM" && code !== "EBUSY") {
        throw error;
      }
    }
  }
  throw lastError;
}

function writeStoreAtomically(filePath: string, data: Record<string, string>): void {
  if (!filePath) {
    throw new Error("clientSettingsDir 未初始化");
  }
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });

  const suffix = `${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 8)}`;
  const tmpPath = `${filePath}.${suffix}.tmp`;
  const payload = `${JSON.stringify(data, null, 2)}\n`;

  let fd: number | null = null;
  try {
    fd = fs.openSync(tmpPath, "w", 0o600);
    fs.writeFileSync(fd, payload, "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;

    renameWithRetry(tmpPath, filePath);

    if (process.platform !== "win32") {
      try {
        fs.chmodSync(filePath, 0o600);
      } catch {
        // 忽略不支持 chmod 的文件系统
      }
    }
  } catch (error) {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {
        // 忽略关闭失败
      }
    }
    try {
      fs.rmSync(tmpPath, { force: true });
    } catch {
      // 忽略临时文件清理失败
    }
    throw error;
  }
}

export function getAllClientSettings(): Record<string, string> {
  return readStoreFromDisk(clientSettingsPath());
}

export function getClientSetting(key: string): string | null {
  const store = getAllClientSettings();
  return Object.prototype.hasOwnProperty.call(store, key) ? store[key] : null;
}

export function setClientSetting(key: string, value: string): void {
  const filePath = clientSettingsPath();
  if (!filePath) return;
  const store = readStoreFromDisk(filePath);
  if (Object.prototype.hasOwnProperty.call(store, key) && store[key] === value) {
    return;
  }
  store[key] = value;
  writeStoreAtomically(filePath, store);
}

export function removeClientSetting(key: string): void {
  const filePath = clientSettingsPath();
  if (!filePath) return;
  const store = readStoreFromDisk(filePath);
  if (!Object.prototype.hasOwnProperty.call(store, key)) {
    return;
  }
  delete store[key];
  writeStoreAtomically(filePath, store);
}
