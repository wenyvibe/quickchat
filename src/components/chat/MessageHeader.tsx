import React, { useState, useEffect, useRef } from 'react';
import type { Conversation, SystemPrompt, UUID } from '@/types/types';
import { isMobilePlatform } from '@/utils/platform';

interface TokenStats {
  totalTokens: number;
  totalInput: number;
  totalOutput: number;
}

interface MessageHeaderProps {
  conversation: Conversation;
  tokenStats: TokenStats;
  onRename: (newTitle: string) => void;
  onUpdateSystemPrompt: (prompt: string | null) => void;
  savedPrompts: SystemPrompt[];
  onSavePrompt: (title: string, content: string) => void;
  onDeletePrompt: (id: UUID) => void;
  /** 移动端：打开侧栏抽屉（桌面端不传，由 AppMenuBar 承载） */
  onToggleSidebar?: () => void;
}

function generateDefaultTitle(existingTitles: string[]): string {
  const base = 'Default Prompt';
  if (!existingTitles.includes(base)) return base;
  let maxNum = 0;
  const regex = /^Default Prompt(\d+)$/;
  for (const t of existingTitles) {
    const match = t.match(regex);
    if (match) {
      maxNum = Math.max(maxNum, parseInt(match[1], 10));
    }
  }
  return `${base}${maxNum + 1}`;
}

/**
 * C-2: MessageHeader
 * 对话区顶部栏，展示当前会话标题和模型标识。
 * 功能按钮：会话设置(系统提示词编辑)
 * 集成 Windows 风格窗口控制按钮。
 * 标题可点击编辑重命名。
 */
const MessageHeaderImpl: React.FC<MessageHeaderProps> = ({
  conversation,
  tokenStats,
  onRename,
  onUpdateSystemPrompt,
  savedPrompts,
  onSavePrompt,
  onDeletePrompt,
  onToggleSidebar,
}) => {
  // ── 标题编辑状态 ──
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [editTitle, setEditTitle] = useState(conversation.title);
  const titleInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setEditTitle(conversation.title);
  }, [conversation.title]);

  useEffect(() => {
    if (isEditingTitle && titleInputRef.current) {
      titleInputRef.current.focus();
      titleInputRef.current.select();
    }
  }, [isEditingTitle]);

  const handleTitleClick = () => {
    setEditTitle(conversation.title);
    setIsEditingTitle(true);
  };

  const commitTitle = () => {
    setIsEditingTitle(false);
    const trimmed = editTitle.trim();
    if (trimmed && trimmed !== conversation.title) {
      onRename(trimmed);
    } else {
      setEditTitle(conversation.title);
    }
  };

  const handleTitleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitTitle();
    } else if (e.key === 'Escape') {
      setIsEditingTitle(false);
      setEditTitle(conversation.title);
    }
  };

  // ── 系统提示词弹窗状态 ──
  const [showSystemPromptModal, setShowSystemPromptModal] = useState(false);
  const [systemPromptDraft, setSystemPromptDraft] = useState(conversation.system_prompt || '');
  const [saveTitleDraft, setSaveTitleDraft] = useState('');
  const [selectedPresetId, setSelectedPresetId] = useState('');
  const promptTextareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    setSystemPromptDraft(conversation.system_prompt || '');
  }, [conversation.system_prompt]);

  useEffect(() => {
    if (showSystemPromptModal && promptTextareaRef.current) {
      promptTextareaRef.current.focus();
    }
  }, [showSystemPromptModal]);

  const handleSaveSystemPrompt = () => {
    const trimmed = systemPromptDraft.trim();
    onUpdateSystemPrompt(trimmed || null);
    setShowSystemPromptModal(false);
  };

  const handleSelectPreset = (id: string) => {
    setSelectedPresetId(id);
    if (!id) return;
    const preset = savedPrompts.find(p => p.id === id);
    if (preset) {
      setSystemPromptDraft(preset.content);
    }
  };

  const handleSavePreset = () => {
    const title = saveTitleDraft.trim() || generateDefaultTitle(savedPrompts.map(p => p.title));
    onSavePrompt(title, systemPromptDraft);
    setSaveTitleDraft('');
  };

  const handleDeletePreset = (id: UUID, e: React.MouseEvent) => {
    e.stopPropagation();
    onDeletePrompt(id);
    if (selectedPresetId === id) {
      setSelectedPresetId('');
    }
  };

  return (
    <>
      <header
        className={`sticky top-0 z-30 min-h-[56px] items-center w-full border-b border-border/70 select-none ${
          // sticky 顶栏压在滚动内容上：Chromium 下 backdrop-filter 开销可控，
          // 全平台统一使用半透明底 + 毛玻璃（窗口底色不透明，见 App.css）
          'bg-bg/72 backdrop-blur-xl'
        } ${
          // 移动端：三列 Grid（侧栏开关 | 居中标题 | 平衡占位）；桌面端维持左右布局
          isMobilePlatform
            ? 'grid grid-cols-[auto_minmax(0,1fr)_auto]'
            : 'flex justify-between'
        }`}
        style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
      >
        {/* 左侧（仅移动端）: 侧栏开关，替代被移除的 AppMenuBar 入口 */}
        {isMobilePlatform && onToggleSidebar && (
          <div className="flex items-center pl-1">
            <button
              onClick={onToggleSidebar}
              className="flex h-9 w-9 items-center justify-center rounded-md text-text-tertiary hover:bg-surface hover:text-text-primary active:bg-surface transition-colors"
              aria-label="打开侧栏"
            >
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
                <rect x="4" y="4" width="19" height="19" rx="3" />
                <path d="M9 5v14" />
              </svg>
            </button>
          </div>
        )}

        {/* 标题 (可点击编辑) + 模型标识 —— 移动端整体居中 */}
        <div
          className={`flex flex-col gap-0.5 min-w-0 py-2.5 ${
            isMobilePlatform ? 'items-center px-2 text-center' : 'pl-5'
          }`}
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
        >
          {isEditingTitle ? (
            <input
              ref={titleInputRef}
              value={editTitle}
              onChange={(e) => setEditTitle(e.target.value)}
              onBlur={commitTitle}
              onKeyDown={handleTitleKeyDown}
              className="text-[15px] font-semibold text-text-primary tracking-tight leading-tight bg-transparent border-b-2 border-border outline-none px-0 py-0 w-full max-w-xs"
              maxLength={100}
            />
          ) : (
            <h1
              onClick={handleTitleClick}
              className="text-[15px] font-semibold text-text-primary truncate tracking-tight leading-tight cursor-pointer hover:text-text-secondary transition-colors"
              title="点击修改标题"
            >
              {conversation.title || '新对话'}
            </h1>
          )}
          <div className="flex items-center gap-2">
            {conversation.system_prompt ? (
              <button
                onClick={() => setShowSystemPromptModal(true)}
                className="text-[9px] bg-surface text-text-tertiary hover:text-text-secondary px-1.5 py-0.5 rounded-md font-medium transition-colors cursor-pointer border border-border hover:border-border-hover"
                title="编辑系统提示词"
              >
                系统提示词
              </button>
            ) : (
              <button
                onClick={() => setShowSystemPromptModal(true)}
                className="text-[9px] text-text-muted hover:text-text-tertiary transition-colors cursor-pointer"
                title="添加系统提示词"
              >
                + 添加系统提示词
              </button>
            )}
            <div className="flex items-center gap-1.5 text-[10px] font-medium text-text-tertiary">
              {tokenStats.totalInput > 0 && (
                <span className="flex items-center gap-0.5" title="累计输入 Token">
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 19V5"/><path d="M5 12l7-7 7 7"/>
                  </svg>
                  {tokenStats.totalInput.toLocaleString()}
                </span>
              )}
              {tokenStats.totalOutput > 0 && (
                <span className="flex items-center gap-0.5" title="累计输出 Token">
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M12 5v14"/><path d="M5 12l7 7 7-7"/>
                  </svg>
                  {tokenStats.totalOutput.toLocaleString()}
                </span>
              )}
              {tokenStats.totalTokens > 0 && (
                <span className="text-text-tertiary" title="累计总 Token">
                  ∑ {tokenStats.totalTokens.toLocaleString()}
                </span>
              )}
            </div>
          </div>
        </div>

        {/* 右侧: 桌面端留白（窗口按钮由 AppMenuBar 承载）；移动端平衡占位，保证标题绝对居中 */}
        {isMobilePlatform ? (
          <div className="w-9" aria-hidden="true" />
        ) : (
          <div
            className="flex items-center h-full pr-4"
            style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
          >
          </div>
        )}
      </header>

      {/* ════════════════════════════════════════════════════════════════════════
          系统提示词编辑弹窗 — 使用 absolute 定位于主区域内部
         ════════════════════════════════════════════════════════════════════════ */}
      {showSystemPromptModal && (
        <div
          role="dialog"
          aria-modal="true"
          className="absolute inset-0 z-[100] flex items-center justify-center bg-black/40 backdrop-blur-sm"
          onClick={() => setShowSystemPromptModal(false)}
        >
          <div
            className="bg-bg-elevated backdrop-blur-xl border border-border shadow-highlight rounded-xl w-full max-w-lg mx-4 animate-in fade-in zoom-in-95 duration-200 max-h-[85vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            {/* 弹窗头部 */}
            <div className="flex items-center justify-between px-6 py-4 border-b border-border flex-shrink-0">
          <div className={`flex items-center gap-2 ${isMobilePlatform ? 'flex-wrap justify-center' : ''}`}>
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="text-text-secondary">
                  <path d="M12 20h9" /><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z" />
                </svg>
                <h2 className="text-base font-bold text-text-primary">系统提示词</h2>
              </div>
              <button
                onClick={() => setShowSystemPromptModal(false)}
                className="p-1.5 text-text-tertiary hover:text-text-secondary hover:bg-surface rounded-lg transition-colors cursor-pointer"
              >
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M18 6 6 18" /><path d="m6 6 12 12" />
                </svg>
              </button>
            </div>

            {/* 弹窗内容 */}
            <div className="px-6 py-4 overflow-y-auto">
              {/* 已保存预设选择 */}
              {savedPrompts.length > 0 && (
                <div className="mb-4">
                  <label className="block text-xs font-medium text-text-secondary mb-1.5">
                    选择已保存的提示词
                  </label>
                  <div className="relative">
                    <select
                      value={selectedPresetId}
                      onChange={(e) => handleSelectPreset(e.target.value)}
                      className="w-full bg-surface text-text-secondary text-sm px-3 py-2.5 rounded-lg border border-border focus:border-border-hover outline-none transition-all duration-200 appearance-none cursor-pointer"
                    >
                      <option value="">-- 选择预设 --</option>
                      {savedPrompts.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.title}
                        </option>
                      ))}
                    </select>
                    <svg className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 text-text-tertiary pointer-events-none" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                      <path d="m6 9 6 6 6-6" />
                    </svg>
                  </div>
                  {savedPrompts.length > 0 && selectedPresetId && (
                    <div className="flex flex-wrap gap-2 mt-2">
                      {savedPrompts.map((p) => (
                        <button
                          key={p.id}
                          onClick={() => handleSelectPreset(p.id)}
                          className={`group flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs border transition-all cursor-pointer ${
                            selectedPresetId === p.id
                              ? 'bg-accent text-on-accent border-accent'
                              : 'bg-surface text-text-secondary border-border hover:border-border-hover'
                          }`}
                        >
                          <span>{p.title}</span>
                          <span
                            onClick={(e) => handleDeletePreset(p.id, e)}
                            className={`w-4 h-4 rounded-full flex items-center justify-center text-[10px] opacity-0 group-hover:opacity-100 transition-opacity ${
                              selectedPresetId === p.id ? 'hover:bg-white/20' : 'hover:bg-surface-hover'
                            }`}
                            title="删除预设"
                          >
                            ×
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              <p className="text-xs text-text-tertiary mb-3">
                设置系统提示词来定义 AI 的行为方式。留空则使用默认行为。
              </p>
              <textarea
                ref={promptTextareaRef}
                value={systemPromptDraft}
                onChange={(e) => setSystemPromptDraft(e.target.value)}
                placeholder="例如：你是一个专业的编程助手，请用中文回复..."
                rows={6}
                className="w-full bg-surface text-text-secondary text-sm placeholder:text-text-muted px-4 py-3 rounded-lg border border-border focus:border-border-hover outline-none transition-all duration-200 resize-none"
              />
              <div className="flex items-center justify-between mt-1">
                <span className="text-[10px] text-text-muted">{systemPromptDraft.length} 字符</span>
              </div>

              {/* 保存为新预设 */}
              <div className="mt-4 pt-4 border-t border-border">
                <label className="block text-xs font-medium text-text-secondary mb-1.5">
                  保存为新预设
                </label>
                <div className="flex gap-2">
                  <input
                    type="text"
                    value={saveTitleDraft}
                    onChange={(e) => setSaveTitleDraft(e.target.value)}
                    placeholder={`留空则使用 "${generateDefaultTitle(savedPrompts.map(p => p.title))}"`}
                    className="flex-1 bg-surface text-text-secondary text-sm placeholder:text-text-muted px-3 py-2 rounded-lg border border-border focus:border-border-hover focus:shadow-input-hover outline-none transition-all duration-200"
                  />
                  <button
                    onClick={handleSavePreset}
                    disabled={!systemPromptDraft.trim()}
                    className="px-4 py-2 text-sm font-medium text-text-primary bg-surface hover:bg-surface-hover disabled:opacity-40 disabled:cursor-not-allowed rounded-lg transition-colors cursor-pointer border border-border"
                  >
                    保存
                  </button>
                </div>
                <p className="text-[10px] text-text-muted mt-1">
                  使用相同标题会覆盖已有预设
                </p>
              </div>
            </div>

            {/* 弹窗底部 */}
            <div className="flex items-center justify-end gap-2 px-6 py-4 border-t border-border flex-shrink-0">
              {conversation.system_prompt && (
                <button
                  onClick={() => {
                    setSystemPromptDraft('');
                    onUpdateSystemPrompt(null);
                    setShowSystemPromptModal(false);
                  }}
                  className="px-4 py-2 text-sm text-danger hover:bg-red-500/10 rounded-lg transition-colors cursor-pointer"
                >
                  清除
                </button>
              )}
              <button
                onClick={() => setShowSystemPromptModal(false)}
                className="px-4 py-2 text-sm text-text-tertiary hover:text-text-secondary hover:bg-surface rounded-lg transition-colors cursor-pointer"
              >
                取消
              </button>
              <button
                onClick={handleSaveSystemPrompt}
                className="px-5 py-2 text-sm font-semibold text-on-accent bg-accent hover:bg-accent-hover rounded-lg transition-colors cursor-pointer"
              >
                应用
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};

// memo：流式输出期间 tokenStats/回调已稳定化，头部栏可整体跳过重渲染
export const MessageHeader = React.memo(MessageHeaderImpl);
