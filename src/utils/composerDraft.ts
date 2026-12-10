// =============================================================================
// 发送失败回填：把已序列化的消息内容拆回输入框的 文本 / 图片 / 附件
// =============================================================================

const ATTACHMENTS_COMMENT_REGEX = /<!--\s*attachments:(\[[\s\S]*?\])\s*-->/;
const COMPOSER_IMAGE_REGEX = /!\[image\]\(([^)\s]+)\)/g;

export interface ComposerDraftParts<A> {
  text: string;
  images: string[];
  attachments: A[];
}

export function splitComposerDraft<A = unknown>(content: string): ComposerDraftParts<A> {
  let rest = content ?? '';
  let attachments: A[] = [];
  const attMatch = rest.match(ATTACHMENTS_COMMENT_REGEX);
  if (attMatch) {
    try {
      const parsed = JSON.parse(attMatch[1]) as unknown;
      if (Array.isArray(parsed)) {
        attachments = parsed as A[];
        rest = rest.replace(ATTACHMENTS_COMMENT_REGEX, '');
      }
    } catch {
      // 附件元数据损坏时原样保留为文本
    }
  }
  const images: string[] = [];
  rest = rest.replace(COMPOSER_IMAGE_REGEX, (_m, url: string) => {
    images.push(url);
    return '';
  });
  const text = rest.replace(/\n{3,}/g, '\n\n').trim();
  return { text, images, attachments };
}

/** 回填文本时不覆盖用户在失败前后新输入的内容 */
export function mergeRestoredText(restored: string, current: string): string {
  if (!restored) return current;
  if (!current.trim()) return restored;
  return `${restored}\n${current}`;
}
