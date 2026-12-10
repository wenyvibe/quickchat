import React, { Suspense, lazy, useState, useMemo, useRef, useCallback } from 'react';
import type { Conversation, Message, ModelConfig, SystemPrompt, UUID } from '@/types/types';
import { MessageHeader } from './MessageHeader';
import { useAutoFocusChatInput } from '@/hooks/useAutoFocusChatInput';
import { useStableCallback } from '@/hooks/useStableCallback';

interface TokenStats {
  totalTokens: number;
  totalInput: number;
  totalOutput: number;
}
import type { MessageListHandle } from './MessageList';
import { EmptyState } from './EmptyState';
import { ChatInputFooter } from './ChatInputFooter';
import { parseAttachments } from '@/utils/file';

const MessageList = lazy(() => import('./MessageList'));

interface MainChatAreaProps {
  conversation: Conversation | null;
  messages: Message[];
  isLoadingMessages: boolean;
  isLoadingMore?: boolean;
  onSendMessage: (content: string) => void;
  onLoadMore: () => void;
  hasMore: boolean;
  /** AI 模型配置列表 */
  models: ModelConfig[];
  /** 当前选中的模型 ID */
  activeModelId: UUID;
  /** 切换模型回调 */
  onModelSelect: (id: UUID) => void;
  /** 是否正在发送消息 (用于禁用输入) */
  isSending: boolean;
  /** 重命名会话回调 */
  onRenameConversation: (id: UUID, newTitle: string) => void;
  /** 更新系统提示词回调 */
  onUpdateSystemPrompt: (prompt: string | null) => void;
  /** 当前会话的 thinking_level（per-conversation） */
  thinkingLevel: string | null;
  /** 更新思考程度回调（per-conversation） */
  onUpdateThinkingLevel: (level: string | null) => void;
  /** 当前模型支持的思考强度档位；null/空时隐藏选择器 */
  thinkingEfforts: string[] | null;
  /** 模型默认思考强度（未选择时的生效值） */
  defaultThinkingEffort?: string | null;
  /** 已保存的系统提示词预设列表 */
  systemPrompts: SystemPrompt[];
  /** 保存系统提示词预设 */
  onSaveSystemPromptPreset: (title: string, content: string) => void;
  /** 删除系统提示词预设 */
  onDeleteSystemPromptPreset: (id: UUID) => void;
  /** 删除单条消息 */
  onDeleteMessage: (id: UUID) => void;
  /** 文件拖拽放下 */
  onFileDrop?: (files: File[]) => void;
  /** 中断 AI 生成 */
  onStopGeneration?: () => void;
  /** 发送失败撤回后回填输入框的内容 */
  restoreDraft?: { id: number; content: string } | null;
  onRestoreDraftConsumed?: (id: number) => void;
  /** 移动端：打开侧栏抽屉（显示在对话头部左侧） */
  onToggleSidebar?: () => void;
}

/**
 * 根据当前活跃的全局消息索引，返回对应的高亮 user 消息在 userMessages 中的索引
 */
function getActiveUserIndex(allMessages: Message[], activeIdx: number): number {
  const userIndices = allMessages
    .map((m, i) => (m.role === 'user' ? i : -1))
    .filter((i) => i !== -1);
  let target = -1;
  for (let i = 0; i < userIndices.length; i++) {
    if (userIndices[i] <= activeIdx) {
      target = i;
    } else {
      break;
    }
  }
  return target;
}

/**
 * C-1: MainChatArea
 * 主对话区容器，组合 Header + MessageList/EmptyState + InputFooter。
 * 新增：右侧消息区域中间固定导航条（DeepSeek 风格，默认仅显示短横线，悬浮展开信息）。
 */
export const MainChatArea: React.FC<MainChatAreaProps> = ({
  conversation,
  messages,
  isLoadingMessages,
  isLoadingMore = false,
  onSendMessage,
  onLoadMore,
  hasMore,
  models,
  activeModelId,
  onModelSelect,
  isSending,
  onRenameConversation,
  onUpdateSystemPrompt,
  thinkingLevel,
  onUpdateThinkingLevel,
  thinkingEfforts,
  defaultThinkingEffort,
  systemPrompts,
  onSaveSystemPromptPreset,
  onDeleteSystemPromptPreset,
   onDeleteMessage,
   onFileDrop,
   onStopGeneration,
   restoreDraft,
   onRestoreDraftConsumed,
   onToggleSidebar,
 }) => {
  const showNoMessages = conversation && messages.length === 0 && !isLoadingMessages;
  const showLoadingMessages = conversation && messages.length === 0 && isLoadingMessages;

  // 全局键盘自动聚焦：用户按下任意可打印字符时自动聚焦聊天输入框，
  // 但若当前焦点在其他文本输入（搜索框、设置里的 input 等）或模态遮罩打开时不抢占。
  useAutoFocusChatInput();

  const inputFocusKey = conversation
    ? `${conversation.id}:${isLoadingMessages ? 'loading' : 'ready'}:${messages.length === 0 ? 'empty' : 'messages'}`
    : 'no-conversation';

  // ── 右侧导航条状态 ──
  const messageListRef = useRef<MessageListHandle>(null);
  const [isNavHovered, setIsNavHovered] = useState(false);
  const [activeMessageIndex, setActiveMessageIndex] = useState(0);

  // ── 滚动状态 ──
  const [scrollState, setScrollState] = useState({ isNearBottom: true, isAutoScrollEnabled: false });

  // ── 拖拽上传状态 ──
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [droppedFiles, setDroppedFiles] = useState<File[]>([]);
  const [dropVersion, setDropVersion] = useState(0);
  const dragCounterRef = useRef(0);

  const hasFiles = useCallback((dt: DataTransfer): boolean => {
    const types = dt.types;
    if (typeof types.includes === 'function') {
      return types.includes('Files');
    }
    // DOMStringList fallback
    for (let i = 0; i < types.length; i++) {
      if (types[i] === 'Files') return true;
    }
    return false;
  }, []);

  const handleDragEnter = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    if (!hasFiles(e.dataTransfer)) return;
    dragCounterRef.current += 1;
    setIsDraggingOver(true);
  }, [hasFiles]);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    if (hasFiles(e.dataTransfer)) {
      e.dataTransfer.dropEffect = 'copy';
    }
  }, [hasFiles]);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current -= 1;
    if (dragCounterRef.current <= 0) {
      dragCounterRef.current = 0;
      setIsDraggingOver(false);
    }
  }, []);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    dragCounterRef.current = 0;
    setIsDraggingOver(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length > 0) {
      setDroppedFiles(files);
      setDropVersion((v) => v + 1);
      onFileDrop?.(files);
    }
  }, [onFileDrop]);

  // 保持 userMessages 引用稳定：流式期间 messages 每次刷新都换引用，
  // 但 user 消息对象本身不变，逐一比较引用即可复用旧数组，让下游 memo 保持有效。
  const userMessagesCacheRef = useRef<Message[]>([]);
  const userMessages = useMemo(() => {
    const next = messages.filter((m) => m.role === 'user');
    const prev = userMessagesCacheRef.current;
    if (prev.length === next.length && next.every((m, i) => m === prev[i])) {
      return prev;
    }
    userMessagesCacheRef.current = next;
    return next;
  }, [messages]);

  // 导航条预览文本：只在 user 消息内容真正变化时重算，
  // 避免滚动定位/hover 展开时对每条消息重跑 parseAttachments 和正则。
  const navPreviews = useMemo(
    () =>
      userMessages.map((msg) => {
        const { text: textWithoutAttachments, attachments } = parseAttachments(msg.content);
        return (
          textWithoutAttachments
            .replace(/!\[.*?\]\(.*?\)/g, '[图片]')
            .replace(/\n/g, ' ')
            .slice(0, 18) || (attachments.length > 0 ? '[文件]' : '[空消息]')
        );
      }),
    [userMessages]
  );
  const activeUserIndex = useMemo(
    () => getActiveUserIndex(messages, activeMessageIndex),
    [messages, activeMessageIndex]
  );

  const showNavPanel = userMessages.length >= 2;

  // ── 当前对话累计 Token 统计 ──
  // 依赖压缩为 token 相关字段的签名：流式期间 messages 每次刷新都换引用，
  // 但 token 数值只在消息完成时变化，签名不变即可让 memo 化的头部跳过重渲染。
  const tokenStatsKey = messages.reduce(
    (key, m) => `${key}|${m.token_count ?? ''}/${m.input_tokens ?? ''}/${m.output_tokens ?? ''}`,
    ''
  );
  const tokenStats: TokenStats = useMemo(() => {
    let totalTokens = 0;
    let totalInput = 0;
    let totalOutput = 0;
    for (const msg of messages) {
      if (msg.token_count != null) totalTokens += msg.token_count;
      if (msg.input_tokens != null) totalInput += msg.input_tokens;
      if (msg.output_tokens != null) totalOutput += msg.output_tokens;
    }
    return { totalTokens, totalInput, totalOutput };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tokenStatsKey]);

  // 稳定的重命名转发：避免内联箭头函数让 memo 化的 MessageHeader 每轮都重渲染
  const handleRenameTitle = useStableCallback((newTitle: string) => {
    if (conversation) onRenameConversation(conversation.id, newTitle);
  });

  const handleNavClick = (userIdx: number) => {
    let userCount = 0;
    let globalIdx = -1;
    for (let i = 0; i < messages.length; i++) {
      if (messages[i].role === 'user') {
        if (userCount === userIdx) {
          globalIdx = i;
          break;
        }
        userCount++;
      }
    }
    if (globalIdx !== -1) {
      messageListRef.current?.scrollToMessage(globalIdx);
    }
  };

  if (!conversation) {
    return (
      <div className="main-chat-area relative flex flex-col h-full w-full overflow-hidden bg-bg items-center justify-center">
        <div className="w-8 h-8 border-2 border-border border-t-accent rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div
      className="main-chat-area relative flex flex-col h-full w-full overflow-hidden bg-bg"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {/* 顶部导航与状态栏 */}
      <MessageHeader
        conversation={conversation}
        tokenStats={tokenStats}
        onRename={handleRenameTitle}
        onUpdateSystemPrompt={onUpdateSystemPrompt}
        savedPrompts={systemPrompts}
        onSavePrompt={onSaveSystemPromptPreset}
        onDeletePrompt={onDeleteSystemPromptPreset}
        onToggleSidebar={onToggleSidebar}
      />

      {/* 消息展示核心区 */}
      <main className="flex-1 relative overflow-hidden flex flex-col min-h-0">
            {showNoMessages || showLoadingMessages ? (
              <div className="flex-1 flex flex-col items-center justify-center px-4 pb-12">
                {showLoadingMessages ? (
                  <div className="flex flex-col items-center gap-3 text-text-tertiary">
                    <div className="w-8 h-8 border-2 border-border border-t-accent rounded-full animate-spin" />
                    <span className="text-sm">正在加载消息...</span>
                  </div>
                ) : (
                  <EmptyState conversationId={conversation.id} />
                )}
                <div className="w-full max-w-2xl mt-8">
                  <ChatInputFooter
                    onSend={onSendMessage}
                    disabled={isSending || isLoadingMessages}
                    models={models}
                    activeModelId={activeModelId}
                    onModelSelect={onModelSelect}
                    thinkingLevel={thinkingLevel}
                    onUpdateThinkingLevel={onUpdateThinkingLevel}
                    thinkingEfforts={thinkingEfforts}
                    defaultThinkingEffort={defaultThinkingEffort}
                    droppedFiles={droppedFiles}
                    dropVersion={dropVersion}
                    isSending={isSending}
                    onStop={onStopGeneration}
                    restoreDraft={restoreDraft}
                    onRestoreDraftConsumed={onRestoreDraftConsumed}
                    focusKey={inputFocusKey}
                  />
                </div>
              </div>
            ) : (
              <>
                {/* 消息列表区域（导航条固定在内部右侧中间） */}
                <div className="flex-1 relative min-h-0 flex flex-col">
                  {/* ── 右侧中间固定导航条（DeepSeek 风格）── */}
                  {showNavPanel && (
                    <div
                      className="quick-jump-nav absolute right-0 md:right-1 top-1/2 -translate-y-1/2 z-20 flex flex-col items-center py-3 overflow-hidden custom-scrollbar"
                      style={{
                        width: isNavHovered ? 192 : 20,
                        maxHeight: 'min(64vh, 420px)',
                        overflowX: 'hidden',
                        overflowY: isNavHovered ? 'auto' : 'hidden',
                        overscrollBehavior: 'contain',
                        backgroundColor: isNavHovered ? 'var(--quick-jump-expanded-bg)' : 'transparent',
                        // Chromium 全平台支持 backdrop-filter：悬浮导航条毛玻璃
                        // 由内部元素承担（窗口本身保持不透明底色，见 App.css）
                        backdropFilter: isNavHovered ? 'blur(28px) saturate(1.35)' : 'none',
                        WebkitBackdropFilter: isNavHovered ? 'blur(28px) saturate(1.35)' : 'none',
                        borderRadius: isNavHovered ? '12px 0 0 12px' : 0,
                        borderWidth: '1px 0 1px 1px',
                        borderStyle: 'solid',
                        borderColor: isNavHovered ? 'var(--color-border)' : 'transparent',
                        boxShadow: isNavHovered ? '0 16px 48px rgba(0,0,0,0.32)' : 'none',
                        outline: 'none',
                        transition: [
                          'width 0.28s var(--ease-snappy)',
                          'background-color 0.18s ease',
                          'backdrop-filter 0.18s ease',
                          'border-color 0.18s ease',
                          'border-radius 0.2s var(--ease-snappy)',
                          'box-shadow 0.2s ease',
                        ].join(', '),
                      }}
                      onMouseEnter={() => setIsNavHovered(true)}
                      onMouseLeave={() => setIsNavHovered(false)}
                      onWheel={(e) => { if (isNavHovered) e.stopPropagation(); }}
                    >
                      <div className="flex flex-col items-center w-full">
                        {userMessages.map((msg, idx) => {
                          const isActive = idx === activeUserIndex;
                          const preview = navPreviews[idx];
                          return (
                            <button
                              key={msg.id}
                              onClick={() => handleNavClick(idx)}
                              className="group relative w-full overflow-hidden rounded-md border border-transparent px-2 py-1.5 text-left outline-none cursor-pointer focus:outline-none focus-visible:outline-none focus-visible:ring-0"
                              aria-label={`跳转到第 ${idx + 1} 条用户消息`}
                              title={isNavHovered ? undefined : msg.content.slice(0, 100)}
                            >
                              <span
                                aria-hidden="true"
                                className={`absolute inset-y-0 left-1 right-1 rounded-md transition-[opacity,transform] duration-200 ${isActive
                                    ? 'translate-x-0 opacity-0'
                                    : '-translate-x-4 opacity-0 group-hover:translate-x-0'
                                  }`}
                                style={{ transitionTimingFunction: 'var(--ease-snappy)' }}
                              />
                              <span className="relative z-10 flex w-full items-center gap-2 transition-transform duration-200 ease-out group-hover:translate-x-1">
                                {/* 短横线标记 */}
                                <span
                                  className={`h-[2px] shrink-0 rounded-full transition-transform group-hover:scale-x-125 ${isActive
                                      ? 'bg-accent'
                                      : 'bg-border group-hover:bg-border-hover'
                                    }`}
                                  style={{
                                    width: isNavHovered ? 16 : 12,
                                    transformOrigin: 'left center',
                                    transition: 'width 0.2s var(--ease-snappy), background-color 0.15s var(--ease-snappy), transform 0.2s var(--ease-snappy)',
                                  }}
                                />
                                {/* 悬浮后显示的文字 */}
                                <span
                                  aria-hidden={!isNavHovered}
                                  className={`min-w-0 flex-1 whitespace-nowrap truncate text-xs text-left transition-[max-width,opacity,transform,color] duration-200 ${isActive
                                      ? 'text-accent font-medium'
                                      : 'text-text-secondary group-hover:text-text-primary'
                                    }`}
                                  style={{
                                    maxWidth: isNavHovered ? 144 : 0,
                                    opacity: isNavHovered ? 1 : 0,
                                    transform: isNavHovered ? 'translateX(0)' : 'translateX(-6px)',
                                    transitionDelay: isNavHovered ? `${40 + Math.min(idx * 12, 120)}ms` : '0ms',
                                    transitionTimingFunction: 'var(--ease-snappy)',
                                  }}
                                >
                                  {preview || '[空消息]'}
                                </span>
                              </span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  <Suspense
                    fallback={
                      <div className="flex-1 flex items-center justify-center text-text-tertiary">
                        <div className="w-7 h-7 border-2 border-border border-t-accent rounded-full animate-spin" />
                      </div>
                    }
                  >
                    <MessageList
                      ref={messageListRef}
                      messages={messages}
                      onLoadMore={onLoadMore}
                      hasMore={hasMore}
                      isLoadingMore={isLoadingMore}
                      onDeleteMessage={onDeleteMessage}
                      onActiveIndexChange={setActiveMessageIndex}
                      onScrollStateChange={setScrollState}
                    />
                  </Suspense>

                  {/* 固定跳转至底部按钮（居中悬浮在输入框上方，避免遮挡右侧代码块） */}
                  {!scrollState.isNearBottom && (
                    <button
                      onClick={() => messageListRef.current?.enableAutoScroll()}
                      className={`absolute bottom-3 left-1/2 -translate-x-1/2 z-30 flex items-center justify-center w-8 h-8 rounded-full border shadow-composer transition-all duration-300 animate-in fade-in zoom-in-95 cursor-pointer ${scrollState.isAutoScrollEnabled
                          ? 'bg-accent text-on-accent border-accent'
                          : 'bg-bg-elevated/95 text-text-secondary border-border hover:bg-panel-strong hover:text-text-primary'
                        }`}
                      title={scrollState.isAutoScrollEnabled ? '已开启自动追踪底部' : '跳转至最底部'}
                    >
                      <svg
                        className={`w-3.5 h-3.5 transition-transform duration-300 ${scrollState.isAutoScrollEnabled ? 'animate-bounce' : ''}`}
                        fill="none"
                        viewBox="0 0 24 24"
                        stroke="currentColor"
                        strokeWidth={2}
                      >
                        <path strokeLinecap="round" strokeLinejoin="round" d="M19 14l-7 7m0 0l-7-7m7 7V3" />
                      </svg>
                    </button>
                  )}
                </div>

                {/* 输入框区域 */}
                <ChatInputFooter
                  onSend={onSendMessage}
                  disabled={isSending || isLoadingMessages}
                  models={models}
                  activeModelId={activeModelId}
                  onModelSelect={onModelSelect}
                  thinkingLevel={thinkingLevel}
                  onUpdateThinkingLevel={onUpdateThinkingLevel}
                  thinkingEfforts={thinkingEfforts}
                  defaultThinkingEffort={defaultThinkingEffort}
                  droppedFiles={droppedFiles}
                  dropVersion={dropVersion}
                  isSending={isSending}
                  onStop={onStopGeneration}
                  restoreDraft={restoreDraft}
                  onRestoreDraftConsumed={onRestoreDraftConsumed}
                  focusKey={inputFocusKey}
                />

                {/* 拖拽上传遮罩 */}
                {isDraggingOver && (
                  <div className="absolute inset-0 z-50 bg-bg/80 backdrop-blur-sm flex items-center justify-center animate-in fade-in duration-150 pointer-events-none">
                    <div className="flex flex-col items-center gap-4 px-8 py-6 rounded-2xl border-2 border-dashed border-accent bg-bg-elevated/90 shadow-2xl">
                      <svg className="w-10 h-10 text-accent" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M12 16.5V9.75m0 0l-3 3m3-3l3 3M2.25 12c0-5.385 4.365-9.75 9.75-9.75s9.75 4.365 9.75 9.75-4.365 9.75-9.75 9.75S2.25 17.385 2.25 12z" />
                      </svg>
                      <span className="text-sm font-medium text-text-primary">释放以上传文件</span>
                    </div>
                  </div>
                )}
              </>
            )}
          </main>
    </div>
  );
};

export default MainChatArea;
