import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { Components } from 'react-markdown';
import type { MessageActivity, MessageStatus } from '@/types/types';
import { splitMarkdownBlocks, MarkdownBlock } from './markdown-blocks';
import { normalizeStreamingMarkdown } from '@/utils/markdown';
import { extractFallbackThinkingSummary, formatThinkingDuration } from '@/utils/thinkingSummary';
import { invoke } from '@/services/bridge';

// =============================================================================
// ThinkingBlock — 思考与工具调用过程（默认隐藏，单行状态 + 向下展开限高卡片）
// =============================================================================
// 1. 思考/工具进行中（isLive）：默认折叠隐藏思考与工具细节，仅展示一行
//    Grok-bot 风格圆形小圆脸动态动画 + 简要状态描述（如「正在思考中」「正在搜索网页」）。
// 2. 完成态：单行展示开心的完成小圆脸 + 思考内容一行概括（如「方案分析和成本概览」）。
// 3. 点击这一行描述：从该行向下平滑展开一个限高（max-h-[280px]）卡片，
//    卡片内呈现完整思考与工具调用过程，可滚动查看。
// =============================================================================

export type BotFaceState = 'thinking' | 'tool' | 'done' | 'error';

interface ThinkingBlockProps {
  /** 合并后的思考与工具调用记录（Markdown 文本） */
  reasoning: string;
  /** 是否处于思考或工具调用进行中 */
  isLive: boolean;
  /** 当前实时活动（thinking / tool） */
  activity?: MessageActivity | null;
  /** 后台生成并持久化的思考一行概括 */
  summary?: string | null;
  /** 思考阶段耗时（毫秒） */
  durationMs?: number | null;
  /** 消息状态（用于区分正常完成与异常结束的表情） */
  status?: MessageStatus;
}

const ChevronIcon: React.FC<{ className?: string }> = ({ className }) => (
  <svg
    className={className}
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M6 9l6 6 6-6" />
  </svg>
);

/**
 * 极简球形双眼神态小圆脸（纯 2 只眼睛表达，无嘴、无外环）：
 * - thinking: 大幅度 3D 球面转动（右上/左上张望 + 边缘透视压缩）+ 弹性起伏 + 眨眼与单眼思考眯眼
 * - tool: 高频左右探查摆动 + 快速 3D 扫视双眼 + 发现目标上扬
 * - done: 弹性跃起落定 + 纯双眼弯弯微笑（◠ ◠）
 * - error: 轻柔摇头 + 纯双眼微垂致意表情（/ \）
 */
export const BotFace: React.FC<{ state: BotFaceState; className?: string }> = React.memo(
  ({ state, className = 'w-[22px] h-[22px]' }) => {
    const rawId = useId();
    const clipId = `qc-bot-clip-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
    const isThinking = state === 'thinking';
    const isTool = state === 'tool';
    const isDone = state === 'done';
    const isError = state === 'error';
    const isLive = isThinking || isTool;

    const headClass = isThinking
      ? 'qc-bot-head-think'
      : isTool
        ? 'qc-bot-head-tool'
        : isDone
          ? 'qc-bot-happy-pop'
          : 'qc-bot-error-shake';

    return (
      <svg
        className={`qc-bot-face ${className} flex-shrink-0 overflow-visible`}
        viewBox="0 0 24 24"
        aria-hidden="true"
      >
        <defs>
          <clipPath id={clipId}>
            <circle cx="12" cy="12" r="10" />
          </clipPath>
        </defs>

        <g className={headClass}>
          <circle
            cx="12"
            cy="12"
            r="10"
            fill="var(--color-text-primary)"
            opacity={isLive ? 0.98 : isDone ? 0.92 : 0.64}
          />

          <g clipPath={`url(#${clipId})`}>
            {isThinking && (
              <g className="qc-bot-eyes-think">
                <rect
                  className="qc-bot-eye-think-left"
                  x="7.3"
                  y="8.8"
                  width="3.0"
                  height="5.6"
                  rx="1.5"
                  fill="var(--color-bg)"
                />
                <rect
                  className="qc-bot-eye-think-right"
                  x="13.7"
                  y="8.8"
                  width="3.0"
                  height="5.6"
                  rx="1.5"
                  fill="var(--color-bg)"
                />
              </g>
            )}

            {isTool && (
              <g className="qc-bot-eyes-tool">
                <rect
                  className="qc-bot-eye-tool-left"
                  x="7.3"
                  y="9.0"
                  width="3.0"
                  height="5.2"
                  rx="1.5"
                  fill="var(--color-bg)"
                />
                <rect
                  className="qc-bot-eye-tool-right"
                  x="13.7"
                  y="9.0"
                  width="3.0"
                  height="5.2"
                  rx="1.5"
                  fill="var(--color-bg)"
                />
              </g>
            )}

            {isDone && (
              <g className="qc-bot-smile-eyes">
                <path
                  d="M5.4 13.2 Q7.6 7.4 9.8 13.2"
                  fill="none"
                  stroke="var(--color-bg)"
                  strokeWidth="2.35"
                  strokeLinecap="round"
                />
                <path
                  d="M14.2 13.2 Q16.4 7.4 18.6 13.2"
                  fill="none"
                  stroke="var(--color-bg)"
                  strokeWidth="2.35"
                  strokeLinecap="round"
                />
              </g>
            )}

            {isError && (
              <g className="qc-bot-error-eyes">
                <rect
                  x="5.9"
                  y="11.0"
                  width="4.0"
                  height="2.0"
                  rx="1.0"
                  fill="var(--color-bg)"
                  transform="rotate(-16 7.9 12.0)"
                />
                <rect
                  x="14.1"
                  y="11.0"
                  width="4.0"
                  height="2.0"
                  rx="1.0"
                  fill="var(--color-bg)"
                  transform="rotate(16 16.1 12.0)"
                />
              </g>
            )}
          </g>
        </g>
      </svg>
    );
  },
);
BotFace.displayName = 'BotFace';

/** 兼容导出：无思考正文时的纯动画状态行 */
export const ThinkingIndicator: React.FC<{ label?: string; kind?: 'thinking' | 'tool' }> = ({
  label = '正在思考中',
  kind = 'thinking',
}) => (
  <div className="inline-flex max-w-full items-center gap-2 py-1 select-none">
    <BotFace state={kind} />
    <span className="thinking-shimmer-text truncate text-[13px] font-medium tracking-wide">
      {label}
    </span>
  </div>
);

const ThinkingMarkdown: React.FC<{ reasoning: string; isLive: boolean }> = React.memo(({ reasoning, isLive }) => {
  const normalized = useMemo(() => normalizeStreamingMarkdown(reasoning), [reasoning]);
  const blocks = useMemo(
    () => (isLive ? splitMarkdownBlocks(normalized) : [normalized]),
    [normalized, isLive],
  );
  const components = useMemo<Components>(
    () => ({
      code({ className, children, ...props }) {
        return (
          <code
            className={`${className || ''} text-text-secondary bg-surface-hover border border-border px-1.5 py-0.5 rounded-[4px] font-medium text-[0.875em]`}
            {...props}
          >
            {children}
          </code>
        );
      },
      a({ href, children, ...props }) {
        const isExternal = href && (href.startsWith('http://') || href.startsWith('https://'));
        return (
          <a
            href={href}
            {...props}
            onClick={(e) => {
              if (!isExternal) return;
              e.preventDefault();
              invoke('opener:open', { url: href }).catch(() => window.open(href, '_blank'));
            }}
            className="cursor-pointer underline underline-offset-4 transition-colors"
          >
            {children}
          </a>
        );
      },
    }),
    [],
  );

  return (
    <div className="qc-markdown prose prose-sm min-w-0 max-w-full dark:prose-invert leading-[1.65] prose-p:my-1.5 prose-p:text-text-tertiary prose-strong:text-text-secondary prose-strong:font-medium prose-headings:text-text-secondary prose-headings:font-semibold prose-headings:mt-3 prose-headings:mb-1.5 prose-h1:text-[1.05em] prose-h2:text-[1.02em] prose-h3:text-[1em] prose-a:text-text-secondary hover:prose-a:text-text-primary prose-code:text-text-secondary prose-code:bg-surface-hover prose-code:border prose-code:border-border prose-code:px-1.5 prose-code:py-0.5 prose-code:rounded-[4px] prose-code:font-medium prose-code:before:content-none prose-code:after:content-none prose-pre:bg-surface prose-pre:rounded-md prose-pre:border prose-pre:border-border prose-pre:text-text-tertiary prose-pre:p-3 prose-blockquote:my-2 prose-blockquote:border-l-border-hover prose-blockquote:bg-surface/80 prose-blockquote:py-1.5 prose-blockquote:px-3 prose-blockquote:text-text-secondary prose-ul:my-1.5 prose-ol:my-1.5 prose-ul:pl-4 prose-ol:pl-4 prose-li:my-0.5 prose-li:text-text-tertiary prose-li:marker:text-accent prose-hr:border-border">
      {blocks.map((block, index) => (
        <MarkdownBlock key={`thinking-${index}`} content={block} components={components} />
      ))}
    </div>
  );
});
ThinkingMarkdown.displayName = 'ThinkingMarkdown';

export const ThinkingBlock: React.FC<ThinkingBlockProps> = ({
  reasoning,
  isLive,
  activity,
  summary,
  durationMs,
  status,
}) => {
  // 无论思考中还是完成态，默认均隐藏详细思考与工具过程，仅在用户主动点击后展开卡片
  const [expanded, setExpanded] = useState(false);
  const hasContent = reasoning.trim().length > 0;
  const canExpand = hasContent;

  // 折叠状态下不挂载思考正文的 Markdown 渲染，首次展开后再常驻
  const [hasMountedContent, setHasMountedContent] = useState(false);
  useEffect(() => {
    if (expanded && hasContent) setHasMountedContent(true);
  }, [expanded, hasContent]);

  // 思考卡片限高滚动：用户主动展开且仍处于流式思考时贴底跟随最新内容
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
  };

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !isLive || !expanded) return;
    if (stickToBottomRef.current) el.scrollTop = el.scrollHeight;
  }, [reasoning, isLive, expanded]);

  const fallbackSummary = useMemo(
    () => (hasContent ? extractFallbackThinkingSummary(reasoning) : null),
    [hasContent, reasoning],
  );

  const faceState: BotFaceState = isLive
    ? activity?.kind === 'tool'
      ? 'tool'
      : 'thinking'
    : status === 'error'
      ? 'error'
      : 'done';

  const displayLabel = isLive
    ? activity?.label?.trim() || '正在思考中'
    : summary?.trim() || fallbackSummary || '已完成思考分析';

  const durationLabel = durationMs != null ? formatThinkingDuration(durationMs) : null;

  const toggle = () => {
    if (!canExpand) return;
    setExpanded((prev) => !prev);
  };

  const rowInner = (
    <>
      <BotFace
        state={faceState}
        className="w-[22px] h-[22px] group-hover/thinking:scale-110"
      />
      <span
        className={`min-w-0 truncate text-[13px] font-medium leading-5 ${
          isLive
            ? 'thinking-shimmer-text tracking-wide'
            : 'text-text-secondary group-hover/thinking:text-text-primary transition-colors'
        }`}
      >
        {displayLabel}
      </span>
      {canExpand && (
        <ChevronIcon
          className={`w-3.5 h-3.5 flex-shrink-0 text-text-muted transition-transform duration-200 ${
            expanded ? 'rotate-180 text-text-secondary' : ''
          }`}
        />
      )}
    </>
  );

  return (
    <div className="w-full min-w-0 max-w-full">
      {canExpand ? (
        <button
          type="button"
          onClick={toggle}
          aria-expanded={expanded}
          className="group/thinking inline-flex max-w-full items-center gap-2 rounded-lg px-2 py-1 -mx-2 text-left transition-colors hover:bg-surface active:scale-[0.99] select-none cursor-pointer"
        >
          {rowInner}
        </button>
      ) : (
        <div className="inline-flex max-w-full items-center gap-2 px-2 py-1 -mx-2 select-none">
          {rowInner}
        </div>
      )}

      {canExpand && (
        <div
          className={`grid transition-[grid-template-rows,opacity] duration-250 ${
            expanded ? 'grid-rows-[1fr] opacity-100' : 'grid-rows-[0fr] opacity-0 pointer-events-none'
          }`}
          style={{ transitionTimingFunction: 'var(--ease-snappy)' }}
        >
          <div className="min-h-0 overflow-hidden">
            <div
              className={`mt-1.5 mb-1 overflow-hidden rounded-xl border border-border bg-panel/75 shadow-[var(--highlight-shadow)] origin-top transition-[transform,opacity] duration-250 ${
                expanded ? 'translate-y-0 scale-y-100 opacity-100' : '-translate-y-2 scale-y-95 opacity-0'
              }`}
              style={{ transitionTimingFunction: 'var(--ease-snappy)' }}
            >
              <div className="flex items-center justify-between gap-2 border-b border-border/70 px-3.5 py-2 text-[11.5px] text-text-muted select-none">
                <span className="font-medium text-text-tertiary">思考与工具过程</span>
                {durationLabel && <span>用时 {durationLabel}</span>}
              </div>
              <div
                ref={scrollRef}
                onScroll={handleScroll}
                className="custom-scrollbar max-h-[280px] overflow-y-auto overscroll-contain px-3.5 py-2.5 text-[13px] text-text-tertiary"
              >
                {hasMountedContent && <ThinkingMarkdown reasoning={reasoning} isLive={isLive} />}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default ThinkingBlock;
