// =============================================================================
// Quick-Chat Worker — D1 敏感凭据加密（Web Crypto AES-256-GCM）
// =============================================================================
// 当 Worker 配置了 ENCRYPTION_KEY Secret 时，model_configs.api_key 与
// app_settings.tavily_api_key 均以 `enc:v1:<iv_b64>.<ct_b64>` 密文落库；
// 未配置 ENCRYPTION_KEY 时降级为明文（便于本地开发），解密时自动兼容两种格式。
// =============================================================================

const ENCRYPTED_PREFIX = 'enc:v1:';
const IV_BYTES = 12;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function fromBase64(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function deriveAesKey(secret: string): Promise<CryptoKey> {
  const rawKey = await crypto.subtle.digest('SHA-256', encoder.encode(secret));
  return crypto.subtle.importKey('raw', rawKey, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export function isEncryptedSecret(value: string): boolean {
  return value.startsWith(ENCRYPTED_PREFIX);
}

export async function encryptSecret(plaintext: string, encryptionKey?: string): Promise<string> {
  const trimmed = plaintext.trim();
  if (!trimmed) return '';
  if (isEncryptedSecret(trimmed)) return trimmed;

  const keyMaterial = encryptionKey?.trim();
  if (!keyMaterial) return trimmed;

  const iv = new Uint8Array(IV_BYTES);
  crypto.getRandomValues(iv);
  const key = await deriveAesKey(keyMaterial);
  const cipherBuffer = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    encoder.encode(trimmed),
  );
  return `${ENCRYPTED_PREFIX}${toBase64(iv)}.${toBase64(new Uint8Array(cipherBuffer))}`;
}

export async function decryptSecret(stored: string, encryptionKey?: string): Promise<string> {
  if (!stored) return '';
  if (!isEncryptedSecret(stored)) return stored;

  const keyMaterial = encryptionKey?.trim();
  if (!keyMaterial) {
    throw new Error('服务端未配置 ENCRYPTION_KEY，无法解密存储的凭据');
  }

  const payload = stored.slice(ENCRYPTED_PREFIX.length);
  const dotIdx = payload.indexOf('.');
  if (dotIdx <= 0) {
    throw new Error('密文格式无效');
  }
  const iv = fromBase64(payload.slice(0, dotIdx));
  const ciphertext = fromBase64(payload.slice(dotIdx + 1));
  const key = await deriveAesKey(keyMaterial);
  const plainBuffer = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv },
    key,
    ciphertext,
  );
  return decoder.decode(plainBuffer);
}

export function maskSecret(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return '';
  if (trimmed.length > 10) return `${trimmed.slice(0, 6)}…${trimmed.slice(-4)}`;
  if (trimmed.length > 4) return `${trimmed.slice(0, 2)}…${trimmed.slice(-2)}`;
  return '•••';
}
