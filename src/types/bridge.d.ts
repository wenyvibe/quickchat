// Electron preload bridge global type

export interface QcBridgeVersions {
  chrome?: string;
  node?: string;
  electron?: string;
  [key: string]: string | undefined;
}

export interface QcClientStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface QcBridge {
  platform: string;
  versions: QcBridgeVersions;
  invoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T>;
  onEvent(event: string, callback: (payload: unknown) => void): () => void;
  storage?: QcClientStorage;
}

declare global {
  interface Window {
    __QC_BRIDGE__?: QcBridge;
  }
}

export { };
