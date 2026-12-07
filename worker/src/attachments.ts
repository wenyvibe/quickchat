// =============================================================================
// Quick-Chat Worker — Cloudflare R2 附件存储与签名解析
// =============================================================================
// 1. 客户端上传图片/文件 → 存入 R2 (`ATTACHMENTS`)，元数据写入 D1 `attachments`
// 2. D1 消息正文只存轻量引用 `qc-attachment://<id>`（彻底规避 D1 1MB 单行限制）
// 3. 返回消息给客户端时，动态替换为带 HMAC-SHA256 签名的短时可渲染 URL
// 4. 调用上游 Vision 模型时，Worker 直接经 R2 Binding 读回二进制并转 data URL
// =============================================================================

import { buildSignedAttachmentPath, DEFAULT_ATTACHMENT_URL_TTL_MS } from './auth.js';
import { getAttachmentRecord, saveAttachmentRecord } from './db.js';
import type { AttachmentRecord, AttachmentResponse, Message } from './types.js';

export const ATTACHMENT_SCHEME = 'qc-attachment://';
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024; // 25 MB 单文件上限

const INLINE_DATA_IMAGE_REGEX = /!\[([^\]]*)\]\((data:(image\/[a-zA-Z0-9.+-]+);base64,([A-Za-z0-9+/=]+))\)/g;
const ATTACHMENT_IMAGE_REF_REGEX = /!\[([^\]]*)\]\(qc-attachment:\/\/([a-zA-Z0-9_-]+)\)/g;
const ATTACHMENTS_COMMENT_REGEX = /<!--\s*attachments:(\[[\s\S]*?\])\s*-->/;

export function sanitizeFilename(name: string): string {
  const base = name.trim().replace(/[/\\]/g, '_').replace(/[^\w.\-\u4e00-\u9fa5]/g, '_');
  return base.slice(0, 120) || 'file';
}

function base64ToBytes(base64: string): Uint8Array {
  const pure = base64.includes(',') ? base64.slice(base64.indexOf(',') + 1) : base64;
  const binary = atob(pure.replace(/\s+/g, ''));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

function mimeToExt(mime: string): string {
  const sub = mime.split('/')[1]?.toLowerCase() ?? 'bin';
  if (sub === 'jpeg') return 'jpg';
  if (sub === 'svg+xml') return 'svg';
  return sub.replace(/[^a-z0-9]/g, '') || 'bin';
}

export async function storeAttachmentBytes(params: {
  db: D1Database;
  bucket: R2Bucket;
  origin: string;
  authSecret: string;
  id?: string;
  name: string;
  mimeType: string;
  bytes: Uint8Array;
  conversationId?: string | null;
  messageId?: string | null;
  textContent?: string | null;
}): Promise<AttachmentResponse> {
  if (params.bytes.byteLength > MAX_UPLOAD_BYTES) {
    throw new Error(`附件大小超过限制（最大 ${Math.round(MAX_UPLOAD_BYTES / 1024 / 1024)} MB）`);
  }

  const id = params.id?.trim() || crypto.randomUUID();
  const safeName = sanitizeFilename(params.name);
  const r2Key = `attachments/${id}/${safeName}`;
  const now = Date.now();

  await params.bucket.put(r2Key, params.bytes, {
    httpMetadata: {
      contentType: params.mimeType || 'application/octet-stream',
    },
    customMetadata: {
      attachmentId: id,
      originalName: safeName,
    },
  });

  const record: AttachmentRecord = {
    id,
    conversation_id: params.conversationId ?? null,
    message_id: params.messageId ?? null,
    name: params.name,
    mime_type: params.mimeType || 'application/octet-stream',
    size: params.bytes.byteLength,
    r2_key: r2Key,
    text_content: params.textContent ?? null,
    created_at: now,
  };
  await saveAttachmentRecord(params.db, record);

  const signedPath = await buildSignedAttachmentPath(id, params.authSecret, DEFAULT_ATTACHMENT_URL_TTL_MS, now);
  return {
    id,
    name: record.name,
    type: record.mime_type,
    size: record.size,
    url: `${params.origin}${signedPath}`,
    ref: `${ATTACHMENT_SCHEME}${id}`,
    ...(record.text_content !== null ? { textContent: record.text_content } : {}),
    created_at: now,
  };
}

/**
 * 把消息正文中内嵌的 base64 图片及 `<!-- attachments:[...] -->` 中的大体积 data URL
 * 自动转存到 R2，替换为 `qc-attachment://<id>` 轻量引用，防止撑爆 D1 行上限。
 */
export async function offloadInlineAttachmentsToR2(params: {
  db: D1Database;
  bucket: R2Bucket;
  origin: string;
  authSecret: string;
  content: string;
  conversationId?: string | null;
  messageId?: string | null;
}): Promise<{ content: string; createdIds: string[] }> {
  let nextContent = params.content;
  const createdIds: string[] = [];

  // 1. 替换 Markdown 内嵌的 data:image/...;base64,...
  INLINE_DATA_IMAGE_REGEX.lastIndex = 0;
  const imageMatches = Array.from(nextContent.matchAll(INLINE_DATA_IMAGE_REGEX));
  for (const match of imageMatches) {
    const [fullMatch, altText, _dataUrl, mimeType, b64] = match;
    try {
      const bytes = base64ToBytes(b64);
      const uploaded = await storeAttachmentBytes({
        db: params.db,
        bucket: params.bucket,
        origin: params.origin,
        authSecret: params.authSecret,
        name: `image.${mimeToExt(mimeType)}`,
        mimeType,
        bytes,
        conversationId: params.conversationId,
        messageId: params.messageId ?? null,
      });
      createdIds.push(uploaded.id);
      nextContent = nextContent.replace(fullMatch, `![${altText}](${uploaded.ref})`);
    } catch (err) {
      console.error(
        JSON.stringify({
          message: 'offload inline image to R2 failed',
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
  }

  // 2. 替换 <!-- attachments:[...] --> 中带有 base64 data URL 的文件附件
  const attMatch = nextContent.match(ATTACHMENTS_COMMENT_REGEX);
  if (attMatch) {
    try {
      const parsed = JSON.parse(attMatch[1]);
      if (Array.isArray(parsed)) {
        let changed = false;
        const updated = [];
        for (const item of parsed) {
          if (
            item &&
            typeof item === 'object' &&
            typeof item.data === 'string' &&
            item.data.startsWith('data:')
          ) {
            const bytes = base64ToBytes(item.data);
            const uploaded = await storeAttachmentBytes({
              db: params.db,
              bucket: params.bucket,
              origin: params.origin,
              authSecret: params.authSecret,
              id: typeof item.id === 'string' ? item.id : undefined,
              name: typeof item.name === 'string' ? item.name : 'attachment',
              mimeType: typeof item.type === 'string' ? item.type : 'application/octet-stream',
              bytes,
              conversationId: params.conversationId,
              messageId: params.messageId ?? null,
              textContent: typeof item.textContent === 'string' ? item.textContent : null,
            });
            createdIds.push(uploaded.id);
            changed = true;
            updated.push({
              ...item,
              id: uploaded.id,
              data: uploaded.ref,
            });
          } else {
            updated.push(item);
          }
        }
        if (changed) {
          nextContent = nextContent.replace(
            ATTACHMENTS_COMMENT_REGEX,
            `<!-- attachments:${JSON.stringify(updated)} -->`,
          );
        }
      }
    } catch (err) {
      console.error(
        JSON.stringify({
          message: 'offload inline attachment comment failed',
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
  }

  return { content: nextContent, createdIds };
}

/**
 * 返回给客户端展示前：将正文里的 `qc-attachment://<id>` 解析为带短时签名的可访问 URL，
 * 使 `<img src>` 与附件下载在桌面端、Web 和移动端均可直接工作。
 */
export async function hydrateContentForClient(
  content: string,
  origin: string,
  authSecret: string,
): Promise<string> {
  if (!content.includes(ATTACHMENT_SCHEME)) return content;

  const urlCache = new Map<string, string>();
  const getSignedUrl = async (id: string): Promise<string> => {
    let url = urlCache.get(id);
    if (!url) {
      const path = await buildSignedAttachmentPath(id, authSecret);
      url = `${origin}${path}`;
      urlCache.set(id, url);
    }
    return url;
  };

  let hydrated = content;

  // 1. Markdown 图片引用
  ATTACHMENT_IMAGE_REF_REGEX.lastIndex = 0;
  const imgRefs = Array.from(hydrated.matchAll(ATTACHMENT_IMAGE_REF_REGEX));
  for (const match of imgRefs) {
    const [fullMatch, alt, id] = match;
    const signedUrl = await getSignedUrl(id);
    hydrated = hydrated.replace(fullMatch, `![${alt}](${signedUrl})`);
  }

  // 2. 附件元数据注释中的 data / url 字段
  const attMatch = hydrated.match(ATTACHMENTS_COMMENT_REGEX);
  if (attMatch) {
    try {
      const parsed = JSON.parse(attMatch[1]);
      if (Array.isArray(parsed)) {
        let changed = false;
        const nextArr = [];
        for (const item of parsed) {
          if (item && typeof item === 'object' && typeof item.data === 'string' && item.data.startsWith(ATTACHMENT_SCHEME)) {
            const id = item.data.slice(ATTACHMENT_SCHEME.length);
            const signedUrl = await getSignedUrl(id);
            changed = true;
            nextArr.push({ ...item, attachmentId: id, data: signedUrl });
          } else {
            nextArr.push(item);
          }
        }
        if (changed) {
          hydrated = hydrated.replace(
            ATTACHMENTS_COMMENT_REGEX,
            `<!-- attachments:${JSON.stringify(nextArr)} -->`,
          );
        }
      }
    } catch {
      // 忽略解析异常
    }
  }

  return hydrated;
}

export async function hydrateMessagesForClient(
  messages: Message[],
  origin: string,
  authSecret: string,
): Promise<Message[]> {
  return Promise.all(
    messages.map(async (m) => ({
      ...m,
      content: await hydrateContentForClient(m.content, origin, authSecret),
    })),
  );
}

/**
 * 将 `qc-attachment://<id>` 或本 Worker 的 `/api/attachments/<id>` URL 直接从 R2 读取为
 * `data:<mime>;base64,...`，供上游多模态 Vision 模型可靠消费（无需公开 R2 桶）。
 */
export async function resolveImageUrlForLlm(
  db: D1Database,
  bucket: R2Bucket,
  imageUrl: string,
): Promise<string> {
  let attachmentId: string | null = null;
  if (imageUrl.startsWith(ATTACHMENT_SCHEME)) {
    attachmentId = imageUrl.slice(ATTACHMENT_SCHEME.length).trim();
  } else {
    const pathMatch = imageUrl.match(/\/api\/attachments\/([a-zA-Z0-9_-]+)(?:\?|$)/);
    if (pathMatch) {
      attachmentId = pathMatch[1];
    }
  }

  if (!attachmentId) return imageUrl;

  const record = await getAttachmentRecord(db, attachmentId);
  if (!record) return imageUrl;

  const object = await bucket.get(record.r2_key);
  if (!object) return imageUrl;

  const buffer = await object.arrayBuffer();
  const base64 = bytesToBase64(new Uint8Array(buffer));
  const mime = record.mime_type || object.httpMetadata?.contentType || 'image/png';
  return `data:${mime};base64,${base64}`;
}

/**
 * 客户端将已签名的附件 URL 重新提交回服务端写库时，归一化回稳定的 `qc-attachment://<id>`，
 * 确保 D1 永久存储不含会过期的签名参数。
 */
export function normalizeSignedUrlsToAttachmentRefs(content: string): string {
  // 1. Markdown 图片：![alt](https://.../api/attachments/<id>?exp=...&sig=...)
  let normalized = content.replace(
    /!\[([^\]]*)\]\((?:https?:\/\/[^)\s]+)?\/api\/attachments\/([a-zA-Z0-9_-]+)(?:\?[^)\s]*)?\)/g,
    '![$1](qc-attachment://$2)',
  );

  // 2. 附件注释内的签名 URL
  const attMatch = normalized.match(ATTACHMENTS_COMMENT_REGEX);
  if (attMatch) {
    try {
      const parsed = JSON.parse(attMatch[1]);
      if (Array.isArray(parsed)) {
        let changed = false;
        const nextArr = parsed.map((item) => {
          if (item && typeof item === 'object' && typeof item.data === 'string') {
            const m = item.data.match(/\/api\/attachments\/([a-zA-Z0-9_-]+)(?:\?|$)/);
            if (m) {
              changed = true;
              const { attachmentId: _omit, ...rest } = item;
              return { ...rest, data: `${ATTACHMENT_SCHEME}${m[1]}` };
            }
          }
          return item;
        });
        if (changed) {
          normalized = normalized.replace(
            ATTACHMENTS_COMMENT_REGEX,
            `<!-- attachments:${JSON.stringify(nextArr)} -->`,
          );
        }
      }
    } catch {
      // ignore
    }
  }

  return normalized;
}
