// =============================================================================
// Quick-Chat Worker — 个人单用户鉴权与附件短时签名（Web Crypto）
// =============================================================================
// 使用 SHA-256 + crypto.subtle.timingSafeEqual 做常量时间比对，避免时序侧信道；
// 附件下载/<img> 渲染使用 HMAC-SHA256 签名 URL，避免在 URL 中泄露主 AUTH_TOKEN。
// =============================================================================

const encoder = new TextEncoder();

export const DEFAULT_ATTACHMENT_URL_TTL_MS = 24 * 60 * 60 * 1000;

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

export async function timingSafeEqualString(a: string, b: string): Promise<boolean> {
  const [hashA, hashB] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(a)),
    crypto.subtle.digest('SHA-256', encoder.encode(b)),
  ]);
  return crypto.subtle.timingSafeEqual(hashA, hashB);
}

export function extractBearerToken(request: Request): string | null {
  const header = request.headers.get('Authorization');
  if (!header) return null;
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() || null;
}

export async function verifyBearerRequest(request: Request, expectedToken: string | undefined): Promise<boolean> {
  const expected = expectedToken?.trim();
  if (!expected) return false;
  const provided = extractBearerToken(request);
  if (!provided) return false;
  return timingSafeEqualString(provided, expected);
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
}

export async function signAttachmentParams(
  attachmentId: string,
  secret: string,
  expiresAtMs: number,
): Promise<string> {
  const key = await importHmacKey(secret);
  const payload = `${attachmentId}:${expiresAtMs}`;
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(payload));
  return bytesToHex(new Uint8Array(signature));
}

export async function buildSignedAttachmentPath(
  attachmentId: string,
  secret: string,
  ttlMs = DEFAULT_ATTACHMENT_URL_TTL_MS,
  now = Date.now(),
): Promise<string> {
  const exp = now + ttlMs;
  const sig = await signAttachmentParams(attachmentId, secret, exp);
  return `/api/attachments/${encodeURIComponent(attachmentId)}?exp=${exp}&sig=${sig}`;
}

export async function verifyAttachmentSignature(
  attachmentId: string,
  expRaw: string | undefined,
  sigRaw: string | undefined,
  secret: string | undefined,
  now = Date.now(),
): Promise<boolean> {
  const trimmedSecret = secret?.trim();
  if (!trimmedSecret || !expRaw || !sigRaw) return false;
  if (!/^\d+$/.test(expRaw)) return false;

  const expiresAtMs = Number(expRaw);
  if (!Number.isSafeInteger(expiresAtMs) || expiresAtMs <= now) {
    return false;
  }

  const expectedSig = await signAttachmentParams(attachmentId, trimmedSecret, expiresAtMs);
  return timingSafeEqualString(sigRaw.toLowerCase(), expectedSig);
}
