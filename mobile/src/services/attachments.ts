import * as ImagePicker from 'expo-image-picker';
import * as DocumentPicker from 'expo-document-picker';
import { File as ExpoFile } from 'expo-file-system';
import type { FileAttachment } from '../types';
import { createUuid } from '../utils/uuid';
import { uploadAttachmentApi } from './cloud';

const ATTACHMENTS_REGEX = /<!--\s*attachments:(\[[\s\S]*?\])\s*-->/;

const TEXT_EXTS = new Set([
  'txt', 'py', 'c', 'cpp', 'h', 'hpp', 'js', 'ts', 'jsx', 'tsx',
  'java', 'go', 'rs', 'swift', 'kt', 'rb', 'php', 'sh', 'bash',
  'zsh', 'sql', 'md', 'markdown', 'csv', 'log', 'yaml', 'yml',
  'toml', 'ini', 'cfg', 'json', 'xml', 'html', 'htm', 'css', 'scss',
]);

export function isTextFile(type: string, name: string): boolean {
  if (type.startsWith('text/')) return true;
  if (type === 'application/json' || type === 'application/javascript' || type === 'application/xml') {
    return true;
  }
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  return TEXT_EXTS.has(ext);
}

export function serializeAttachments(attachments: FileAttachment[]): string {
  if (attachments.length === 0) return '';
  return `\n\n<!-- attachments:${JSON.stringify(attachments)} -->`;
}

export function parseAttachments(content: string): {
  text: string;
  attachments: FileAttachment[];
} {
  const match = content.match(ATTACHMENTS_REGEX);
  if (!match) return { text: content, attachments: [] };
  try {
    const attachments = JSON.parse(match[1]) as FileAttachment[];
    const text = content.replace(ATTACHMENTS_REGEX, '').trimEnd();
    return { text, attachments: Array.isArray(attachments) ? attachments : [] };
  } catch {
    return { text: content, attachments: [] };
  }
}

export async function pickImageAttachment(fromCamera: boolean): Promise<{
  previewUri: string;
  remoteUrl: string;
} | null> {
  if (fromCamera) {
    const perm = await ImagePicker.requestCameraPermissionsAsync();
    if (!perm.granted) throw new Error('未授予相机权限');
  } else {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) throw new Error('未授予相册权限');
  }

  const result = fromCamera
    ? await ImagePicker.launchCameraAsync({
        mediaTypes: ['images'],
        quality: 0.82,
        base64: true,
      })
    : await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        quality: 0.82,
        base64: true,
      });

  if (result.canceled || !result.assets?.length) return null;
  const asset = result.assets[0];
  const mime = asset.mimeType || 'image/jpeg';
  const base64 = asset.base64 ?? (await new ExpoFile(asset.uri).base64());
  const dataUrl = `data:${mime};base64,${base64}`;
  const name = asset.fileName || `photo-${Date.now()}.jpg`;

  try {
    const uploaded = await uploadAttachmentApi({ name, type: mime, data: dataUrl });
    return { previewUri: asset.uri, remoteUrl: uploaded.url };
  } catch {
    return { previewUri: asset.uri, remoteUrl: dataUrl };
  }
}

export async function pickFileAttachment(): Promise<FileAttachment | null> {
  const result = await DocumentPicker.getDocumentAsync({
    copyToCacheDirectory: true,
    multiple: false,
  });
  if (result.canceled || !result.assets?.length) return null;
  const asset = result.assets[0];
  const name = asset.name || 'file';
  const mime = asset.mimeType || 'application/octet-stream';
  const file = new ExpoFile(asset.uri);
  const base64 = await file.base64();
  const dataUrl = `data:${mime};base64,${base64}`;

  let textContent: string | undefined;
  if (isTextFile(mime, name)) {
    try {
      textContent = await file.text();
    } catch {
      // Binary fallback
    }
  }

  const attachment: FileAttachment = {
    id: createUuid(),
    name,
    type: mime,
    size: asset.size ?? 0,
    data: dataUrl,
    ...(textContent !== undefined ? { textContent } : {}),
  };

  try {
    const uploaded = await uploadAttachmentApi({
      id: attachment.id,
      name: attachment.name,
      type: attachment.type,
      data: dataUrl,
      textContent: textContent ?? null,
    });
    attachment.data = uploaded.url;
  } catch {
    // Fallback to inline data if R2 upload fails
  }

  return attachment;
}
