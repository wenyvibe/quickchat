import React, { useEffect, useRef, useState } from 'react';
import type { ModelConfig, UUID, FileAttachment } from '@/types/types';
import { ChatTextArea, type ChatTextAreaHandle } from './ChatTextArea';
import SendButton from './SendButton';
import ModelSelector from './ModelSelector';
import ThinkingLevelSelector from './ThinkingLevelSelector';
import SkillCommandPopup from './SkillCommandPopup';
import { useSkills } from '@/hooks/useSkills';
import type { SkillMeta } from '@/services/skills';
import { isCloudModeEnabled, uploadCloudAttachment } from '@/services/cloud';
import { readFileAsBase64, readFileAsText, isTextFile, isDocumentFile, parseDocument, serializeAttachments, formatFileSize, getFileIcon } from '@/utils/file';
import { shouldPreserveCurrentFocus } from '@/utils/focus';
import { isMobilePlatform } from '@/utils/platform';
import { mergeRestoredText, splitComposerDraft } from '@/utils/composerDraft';

interface ChatInputFooterProps {
  onSend: (content: string) => void;
  disabled: boolean;
  models: ModelConfig[];
  activeModelId: UUID;
  onModelSelect: (id: UUID) => void;
  /** 当前会话的 thinking_level（per-conversation） */
  thinkingLevel: string | null;
  onUpdateThinkingLevel: (level: string | null) => void;
  /** 当前模型支持的思考强度档位；null/空时隐藏选择器 */
  thinkingEfforts: string[] | null;
  /** 模型默认思考强度（未选择时的生效值） */
  defaultThinkingEffort?: string | null;
  /** 外部拖入的文件 */
  droppedFiles?: File[];
  /** 文件放下版本号（用于触发 useEffect 重新处理） */
  dropVersion?: number;
  /** 是否正在发送/生成中 */
  isSending?: boolean;
  /** 中断生成回调 */
  onStop?: () => void;
  /** 改变时尝试把焦点带回主输入框 */
  focusKey?: string;
  /** 发送失败撤回后需要回填的消息内容（id 变化时回填一次） */
  restoreDraft?: { id: number; content: string } | null;
  /** 回填完成回调（父级据此清除待回填内容，避免重复回填） */
  onRestoreDraftConsumed?: (id: number) => void;
}

const ChatInputFooterImpl: React.FC<ChatInputFooterProps> = ({
  onSend,
  disabled,
  models,
  activeModelId,
  onModelSelect,
  thinkingLevel,
  onUpdateThinkingLevel,
  thinkingEfforts,
  defaultThinkingEffort,
  droppedFiles,
  dropVersion,
  isSending,
  onStop,
  focusKey,
  restoreDraft,
  onRestoreDraftConsumed,
}) => {
  const [content, setContent] = useState('');
  const [pendingImages, setPendingImages] = useState<string[]>([]);
  const [pendingFiles, setPendingFiles] = useState<FileAttachment[]>([]);
  const textareaRef = useRef<ChatTextAreaHandle>(null);
  const wasDisabledRef = useRef(disabled);

  // ── 斜杠命令（/skill）补全 ──
  const skills = useSkills();
  const [slashActiveIndex, setSlashActiveIndex] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState(false);
  // 仅当整个输入内容还是一个 / 前缀的命令 token（尚未输入空格）时弹出
  const slashQuery = /^\/([a-zA-Z0-9_-]*)$/.test(content) ? content.slice(1).toLowerCase() : null;
  const slashCandidates =
    slashQuery !== null && !slashDismissed
      ? skills
          .filter(s =>
            s.id.toLowerCase().includes(slashQuery) || s.name.toLowerCase().includes(slashQuery)
          )
          .slice(0, 8)
      : [];
  const showSlashPopup = slashCandidates.length > 0;
  const clampedSlashIndex = Math.min(slashActiveIndex, Math.max(slashCandidates.length - 1, 0));

  const handleSlashSelect = (skill: SkillMeta) => {
    setContent(`/${skill.id} `);
    setSlashActiveIndex(0);
    textareaRef.current?.focus({ preventScroll: true });
  };

  // 捕获阶段拦截按键：弹窗打开时 Enter/Tab/方向键优先作用于补全列表，不触发发送
  const handleKeyDownCapture = (e: React.KeyboardEvent) => {
    if (!showSlashPopup) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      setSlashActiveIndex(i => (i + 1) % slashCandidates.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      setSlashActiveIndex(i => (i - 1 + slashCandidates.length) % slashCandidates.length);
    } else if (e.key === 'Enter' || e.key === 'Tab') {
      e.preventDefault();
      e.stopPropagation();
      const skill = slashCandidates[clampedSlashIndex];
      if (skill) handleSlashSelect(skill);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setSlashDismissed(true);
    }
  };

  const focusInput = (force = false) => {
    if (disabled) return;
    // 移动端不自动聚焦输入框：程序化聚焦会唤起软键盘，干扰浏览/滚动
    if (isMobilePlatform) return;

    window.requestAnimationFrame(() => {
      const target = textareaRef.current?.element;
      if (!target || target.disabled) return;
      if (!force && shouldPreserveCurrentFocus(document.activeElement, target)) return;
      textareaRef.current?.focus({ preventScroll: true });
    });
  };

  useEffect(() => {
    focusInput();
  }, [focusKey]);

  // 发送失败（超时 / 网络 / 上游错误）后消息被撤回：把原内容拆回 文本 / 图片 / 附件 回填输入框
  const appliedRestoreIdRef = useRef<number | null>(null);
  useEffect(() => {
    if (!restoreDraft || appliedRestoreIdRef.current === restoreDraft.id) return;
    appliedRestoreIdRef.current = restoreDraft.id;
    const parts = splitComposerDraft<FileAttachment>(restoreDraft.content);
    setContent(prev => mergeRestoredText(parts.text, prev));
    if (parts.images.length > 0) {
      setPendingImages(prev => [...parts.images, ...prev]);
    }
    if (parts.attachments.length > 0) {
      setPendingFiles(prev => [...parts.attachments, ...prev]);
    }
    setSlashDismissed(true);
    onRestoreDraftConsumed?.(restoreDraft.id);
    focusInput(true);
  }, [restoreDraft]);

  useEffect(() => {
    if (wasDisabledRef.current && !disabled) {
      focusInput();
    }
    wasDisabledRef.current = disabled;
  }, [disabled]);

  // 统一的文件处理逻辑（拖拽和粘贴共用）
  const processFileList = async (files: File[]) => {
    const newImages: string[] = [];
    const newAttachments: FileAttachment[] = [];
    for (const file of files) {
      try {
        const data = await readFileAsBase64(file);

        // 图片文件走 pendingImages 流程（云端模式直传 R2，本地模式保留 base64）
        if (file.type.startsWith('image/')) {
          if (isCloudModeEnabled()) {
            try {
              const uploaded = await uploadCloudAttachment({
                name: file.name || 'image.png',
                type: file.type || 'image/png',
                data,
              });
              newImages.push(uploaded.url);
              continue;
            } catch (uploadErr) {
              console.warn('[FileUpload] 上传图片到 R2 失败，降级内嵌由服务端转存:', uploadErr);
            }
          }
          newImages.push(data);
          continue;
        }

        // 非图片文件走 pendingFiles 附件流程
        const attachment: FileAttachment = {
          id: crypto.randomUUID(),
          name: file.name,
          type: file.type || 'application/octet-stream',
          size: file.size,
          data,
        };
        if (isTextFile(file.type, file.name)) {
          try {
            attachment.textContent = await readFileAsText(file);
          } catch {
            // 文本读取失败则按二进制处理
          }
        } else if (isDocumentFile(file.name)) {
          try {
            const base64Pure = data.split(',')[1];
            const ext = file.name.split('.').pop() || '';
            console.log('[FileUpload] 开始解析文档:', file.name, 'ext=', ext);
            const parsedText = await parseDocument(base64Pure, ext);
            console.log('[FileUpload] 文档解析完成:', file.name, 'length=', parsedText.length);
            attachment.textContent = parsedText;
          } catch (e) {
            console.error('[FileUpload] 文档解析失败:', file.name, e);
            attachment.textContent = `[文档解析失败: ${e}]`;
          }
        }
        if (isCloudModeEnabled()) {
          try {
            const uploaded = await uploadCloudAttachment({
              id: attachment.id,
              name: attachment.name,
              type: attachment.type,
              data: attachment.data,
              textContent: attachment.textContent ?? null,
            });
            attachment.data = uploaded.url;
          } catch (uploadErr) {
            console.warn('[FileUpload] 上传附件到 R2 失败，降级由服务端转存:', uploadErr);
          }
        }
        newAttachments.push(attachment);
      } catch (e) {
        console.error('读取文件失败:', file.name, e);
      }
    }
    if (newImages.length > 0) {
      setPendingImages((prev) => [...prev, ...newImages]);
    }
    if (newAttachments.length > 0) {
      setPendingFiles((prev) => [...prev, ...newAttachments]);
    }
  };

  // 处理外部拖入的文件
  React.useEffect(() => {
    if (!droppedFiles || droppedFiles.length === 0) return;
    processFileList(droppedFiles);
  }, [droppedFiles, dropVersion]);

  // 处理输入框粘贴的文件（Windows 资源管理器 Ctrl+C → Ctrl+V）
  const handleFilePaste = (files: File[]) => {
    processFileList(files);
  };

  const handleSend = () => {
    const trimmed = content.trim();
    if ((!trimmed && pendingImages.length === 0 && pendingFiles.length === 0) || disabled) return;

    let finalContent = trimmed;
    if (pendingImages.length > 0) {
      const imageMarkdown = pendingImages.map((url) => `![image](${url})`).join('\n\n');
      finalContent = trimmed ? `${trimmed}\n\n${imageMarkdown}` : imageMarkdown;
    }
    if (pendingFiles.length > 0) {
      finalContent = finalContent + serializeAttachments(pendingFiles);
    }

    onSend(finalContent);
    setContent('');
    setPendingImages([]);
    setPendingFiles([]);
    focusInput(true);
  };

  const handleImagePaste = (imageDataUrl: string) => {
    if (!isCloudModeEnabled()) {
      setPendingImages((prev) => [...prev, imageDataUrl]);
      return;
    }
    void uploadCloudAttachment({
      name: `paste-${Date.now()}.png`,
      type: imageDataUrl.match(/^data:([^;]+);/)?.[1] ?? 'image/png',
      data: imageDataUrl,
    })
      .then((uploaded) => {
        setPendingImages((prev) => [...prev, uploaded.url]);
      })
      .catch(() => {
        setPendingImages((prev) => [...prev, imageDataUrl]);
      });
  };

  const removeImage = (index: number) => {
    setPendingImages((prev) => prev.filter((_, i) => i !== index));
  };

  const removeFile = (id: string) => {
    setPendingFiles((prev) => prev.filter((f) => f.id !== id));
  };

  const canSend = (!!content.trim() || pendingImages.length > 0 || pendingFiles.length > 0) && !disabled;

  return (
    <footer className="main-chat-footer relative bg-bg pt-1 pb-3">
      <div className="chat-column">
        <div
          onKeyDownCapture={handleKeyDownCapture}
          className="relative group overflow-visible bg-composer border border-composer-border shadow-composer rounded-2xl hover:border-composer-border-focus focus-within:border-composer-border-focus focus-within:shadow-composer-focus"
          style={{ transition: 'border-color 0.14s var(--ease-snappy), box-shadow 0.14s var(--ease-snappy)' }}
        >
          {/* 斜杠命令补全弹窗 */}
          {showSlashPopup && (
            <SkillCommandPopup
              skills={slashCandidates}
              activeIndex={clampedSlashIndex}
              onHover={setSlashActiveIndex}
              onSelect={handleSlashSelect}
            />
          )}

          {/* 图片预览区 */}
          {pendingImages.length > 0 && (
            <div className="flex gap-2 px-4 pt-3 pb-1 overflow-x-auto scrollbar-hide">
              {pendingImages.map((url, idx) => (
                <div key={`${url.slice(-20)}-${idx}`} className="relative flex-shrink-0 group/img">
                  <img
                    src={url}
                    alt="pasted"
                    className="h-16 w-16 object-cover rounded-xl border border-border"
                  />
                  <button
                    onClick={() => removeImage(idx)}
                    className="absolute -top-1.5 -right-1.5 w-5 h-5 bg-text-secondary text-bg rounded-full flex items-center justify-center text-[10px] opacity-0 group-hover/img:opacity-100 transition-opacity shadow-sm"
                    title="Remove image"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}

          {/* 文件附件预览区 */}
          {pendingFiles.length > 0 && (
            <div className="flex gap-2 px-4 pt-3 pb-1 overflow-x-auto scrollbar-hide">
              {pendingFiles.map((file) => (
                <div
                  key={file.id}
                  className="relative flex-shrink-0 group/file flex items-center gap-2 px-3 py-2 rounded-xl border border-border bg-surface/50 hover:bg-surface transition-colors"
                >
                  <FileIcon type={file.type} />
                  <div className="flex flex-col min-w-0">
                    <span className="text-xs text-text-primary font-medium truncate max-w-[120px]">
                      {file.name}
                    </span>
                    <span className="text-[10px] text-text-tertiary">
                      {formatFileSize(file.size)}
                    </span>
                  </div>
                  <button
                    onClick={() => removeFile(file.id)}
                    className="ml-1 w-5 h-5 bg-text-secondary text-bg rounded-full flex items-center justify-center text-[10px] opacity-0 group-hover/file:opacity-100 transition-opacity shadow-sm flex-shrink-0"
                    title="Remove file"
                  >
                    ×
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="px-4 pt-3">
            <ChatTextArea
              ref={textareaRef}
              value={content}
              onChange={(v) => {
                setContent(v);
                // 内容变化后重新允许弹出补全（Escape 仅临时关闭）
                setSlashDismissed(false);
                setSlashActiveIndex(0);
              }}
              onSubmit={handleSend}
              onImagePaste={handleImagePaste}
              onFilePaste={handleFilePaste}
              disabled={disabled}
              placeholder="Ask anything..."
            />
          </div>

          <div className="flex items-center justify-between gap-2 px-2.5 py-1.5">
            <div className="flex min-w-0 items-center gap-1">
              <ModelSelector
                models={models}
                activeModelId={activeModelId}
                onSelect={onModelSelect}
              />
              <ThinkingLevelSelector
                efforts={thinkingEfforts}
                thinkingLevel={thinkingLevel}
                defaultEffort={defaultThinkingEffort}
                onUpdateThinkingLevel={onUpdateThinkingLevel}
              />
            </div>

            <div className="flex items-center gap-3">
              <div className={`hidden sm:block transition-all duration-300 ${content.trim() || pendingImages.length > 0 ? 'opacity-40 translate-x-0' : 'opacity-0 translate-x-2'}`}>
                <span className="text-[10px] font-medium text-text-tertiary uppercase tracking-widest">
                  {content.length} chars
                </span>
              </div>
              {isSending ? (
                <button
                  type="button"
                  onClick={onStop}
                  className="relative flex size-8 items-center justify-center overflow-hidden rounded-full bg-text-primary text-bg hover:bg-text-secondary active:scale-90 shadow-send scale-100"
                  style={{ transitionTimingFunction: 'var(--ease-snappy)', transitionDuration: '0.25s' }}
                  aria-label="停止生成"
                  title="停止生成"
                >
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    viewBox="0 0 24 24"
                    fill="currentColor"
                    className="w-3 h-3"
                  >
                    <rect x="6" y="6" width="12" height="12" rx="1.5" />
                  </svg>
                </button>
              ) : (
                <SendButton
                  onClick={handleSend}
                  disabled={!canSend}
                />
              )}
            </div>
          </div>
        </div>
      </div>
    </footer>
  );
};

const FileIcon: React.FC<{ type: string }> = ({ type }) => {
  const icon = getFileIcon(type);
  const iconClass = "w-4 h-4 text-text-tertiary";
  switch (icon) {
    case 'image':
      return (
        <svg className={iconClass} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 15.75l5.159-5.159a2.25 2.25 0 013.182 0l5.159 5.159m-1.5-1.5l1.409-1.409a2.25 2.25 0 013.182 0l2.909 2.909m-18 3.75h16.5a2.25 2.25 0 002.25-2.25V6a2.25 2.25 0 00-2.25-2.25H3.75A2.25 2.25 0 001.5 6v12a2.25 2.25 0 002.25 2.25z" />
        </svg>
      );
    case 'pdf':
      return (
        <svg className={iconClass} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z" />
        </svg>
      );
    case 'doc':
      return (
        <svg className={iconClass} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z" />
        </svg>
      );
    case 'sheet':
      return (
        <svg className={iconClass} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M3.375 19.5h17.25m-17.25-4.5h17.25m-17.25-4.5h17.25M3.375 6h17.25M1.5 6.75v10.5a2.25 2.25 0 002.25 2.25h16.5a2.25 2.25 0 002.25-2.25V6.75a2.25 2.25 0 00-2.25-2.25H3.75a2.25 2.25 0 00-2.25 2.25z" />
        </svg>
      );
    case 'slide':
      return (
        <svg className={iconClass} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 3v11.25A2.25 2.25 0 006 16.5h2.25M3.75 3h-1.5m1.5 0h16.5m0 0h1.5m-1.5 0v11.25A2.25 2.25 0 0118 16.5h-2.25m-7.5 0h7.5m-7.5 0l-1 3m8.5-3l1 3m0 0l.5 1.5m-.5-1.5h-9.5m0 0l-.5 1.5" />
        </svg>
      );
    case 'archive':
      return (
        <svg className={iconClass} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M20.25 7.5l-.625 10.632a2.25 2.25 0 01-2.247 2.118H6.622a2.25 2.25 0 01-2.247-2.118L3.75 7.5M10 11.25h4M3.375 7.5h17.25c.621 0 1.125-.504 1.125-1.125v-1.5c0-.621-.504-1.125-1.125-1.125H3.375c-.621 0-1.125.504-1.125 1.125v1.5c0 .621.504 1.125 1.125 1.125z" />
        </svg>
      );
    case 'audio':
      return (
        <svg className={iconClass} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M19.114 5.636a9 9 0 010 12.728M16.463 8.288a5.25 5.25 0 010 7.424M6.75 8.25l4.72-4.72a.75.75 0 011.28.53v15.88a.75.75 0 01-1.28.53l-4.72-4.72H4.51c-.88 0-1.704-.507-1.938-1.354A9.01 9.01 0 012.25 12c0-.83.112-1.633.322-2.396C2.806 8.756 3.63 8.25 4.51 8.25H6.75z" />
        </svg>
      );
    case 'video':
      return (
        <svg className={iconClass} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M5.25 5.653c0-.856.917-1.398 1.667-.986l11.54 6.348a1.125 1.125 0 010 1.971l-11.54 6.347a1.125 1.125 0 01-1.667-.985V5.653z" />
        </svg>
      );
    default:
      return (
        <svg className={iconClass} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m0 12.75h7.5m-7.5 3H12M10.5 2.25H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z" />
        </svg>
      );
  }
};

// memo：流式输出期间各项 props 已稳定化（App 层 useStableCallback），
// 输入区（含模型/思考程度选择器）可整体跳过重渲染
export const ChatInputFooter = React.memo(ChatInputFooterImpl);
export default ChatInputFooter;
