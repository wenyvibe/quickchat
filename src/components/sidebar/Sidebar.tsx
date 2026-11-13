import React from 'react';
import type { ConversationSummary, UUID } from '@/types/types';
import NewChatButton from './NewChatButton';
import SkillsNavButton from './SkillsNavButton';
import SearchBar from './SearchBar';
import ConversationList from './ConversationList';

interface SidebarProps {
  conversations: ConversationSummary[];
  activeConversationId: UUID | null;
  isNewChatActive: boolean;
  onSelectConversation: (id: UUID) => void;
  onCreateConversation: () => void;
  onDeleteConversation: (id: UUID) => void;
  onPinConversation?: (id: UUID) => void;
  onSearchChange: (query: string) => void;
  isLoading: boolean;
  /** 会话搜索是否正在执行 */
  isSearching?: boolean;
  /** 当前搜索关键词 */
  searchQuery: string;
  /** 打开模型设置 */
  onOpenSettings?: () => void;
  /** 打开 Skill 管理界面 */
  onOpenSkills?: () => void;
  /** Skill 管理界面是否正在显示 */
  isSkillsActive?: boolean;
  theme?: string;
  onToggleTheme?: () => void;
}

/**
 * B-1: Sidebar
 * 
 * 核心职责：
 * 侧边栏容器组件，作为 AppLayout 的左侧面板。
 * 组合了拖拽区域、新建按钮、搜索功能和对话历史列表。
 * 
 * 设计规范：
 * - 背景色：sidebar (次级背景，随主题切换)
 * - 边框：右侧 border-r border-border
 * - 交互：select-none 禁止文本选中，优化原生应用感
 */
const Sidebar: React.FC<SidebarProps> = ({
  conversations,
  activeConversationId,
  isNewChatActive,
  onSelectConversation,
  onCreateConversation,
  onDeleteConversation,
  onPinConversation,
  onSearchChange,
  isLoading,
  isSearching = false,
  searchQuery,
  onOpenSettings,
  onOpenSkills,
  isSkillsActive = false,
  theme,
  onToggleTheme,
}) => {
  return (
    <aside className="relative flex flex-col h-full w-full overflow-hidden select-none">
      {/* 操作与搜索区域 — 整体作为拖拽区，内部按钮/搜索框可交互 */}
      <div
        className="relative flex shrink-0 flex-col gap-1.5 px-3 pt-4 pb-1"
        style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
      >
        {/* B-2: 新建对话按钮 */}
        <div style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
          <NewChatButton onClick={onCreateConversation} isActive={isNewChatActive} />
        </div>

        {/* B-2.5: Skill 管理入口 */}
        {onOpenSkills && (
          <div style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
            <SkillsNavButton onClick={onOpenSkills} isActive={isSkillsActive} />
          </div>
        )}

        {/* B-3: 搜索框 */}
        <div style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
          <SearchBar onSearch={onSearchChange} query={searchQuery} />
        </div>

        {/* 搜索结果统计 */}
        {searchQuery.trim() && (
          <div className="flex items-center justify-between px-2 py-1.5 mb-1" style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
            <span className="text-[11px] text-text-tertiary font-medium">
              {isSearching
                ? '搜索中...'
                : conversations.length > 0
                  ? `找到 ${conversations.length} 个结果`
                  : '无匹配结果'}
            </span>
            <button
              onClick={() => onSearchChange('')}
              className="text-[11px] text-text-muted hover:text-text-primary font-semibold transition-colors cursor-pointer"
            >
              清除
            </button>
          </div>
        )}
      </div>

      {/* 3. 会话列表区域 (B-4) */}
      <div className="flex-1 min-h-0 overflow-hidden mt-3">
        <ConversationList
          conversations={conversations}
          activeId={activeConversationId}
          onSelect={onSelectConversation}
          onDelete={onDeleteConversation}
          onPin={onPinConversation}
          isLoading={isLoading}
        />
      </div>

      {/* 4. 底部设置与主题切换 */}
      <div className="flex shrink-0 items-center gap-2 border-t border-border px-3 py-2.5">
        {onOpenSettings && (
          <button
            onClick={onOpenSettings}
            className="flex items-center justify-center w-8 h-8 rounded-md text-text-secondary hover:text-text-primary hover:bg-surface transition-all cursor-pointer"
            title="模型设置"
            aria-label="模型设置"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 0 1 0 2.83 2 2 0 0 1-2.83 0l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-2 2 2 2 0 0 1-2-2v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 0 1-2.83 0 2 2 0 0 1 0-2.83l-.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1-2-2 2 2 0 0 1 2-2h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 0 1 0-2.83 2 2 0 0 1 2.83 0l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 2-2 2 2 0 0 1 2 2v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 0 1 2.83 0 2 2 0 0 1 0 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 2 2 2 2 0 0 1-2 2h-.09a1.65 1.65 0 0 0-1.51 1Z" />
            </svg>
          </button>
        )}
        {onToggleTheme && (
          <button
            type="button"
            onClick={onToggleTheme}
            className="ml-auto flex h-8 w-8 items-center justify-center rounded-md text-text-secondary transition-colors hover:bg-surface hover:text-text-primary cursor-pointer"
            title={theme === 'dark' ? '切换到浅色模式' : '切换到深色模式'}
            aria-label={theme === 'dark' ? '切换到浅色模式' : '切换到深色模式'}
          >
            {theme === 'dark' ? (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round">
                <circle cx="12" cy="12" r="4" />
                <path d="M12 2v2m0 16v2M2 12h2m16 0h2M4.93 4.93l1.42 1.42m11.3 11.3 1.42 1.42M4.93 19.07l1.42-1.42m11.3-11.3 1.42-1.42" />
              </svg>
            ) : (
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                <path d="M20.9 13A9 9 0 0 1 11 3.1 9 9 0 1 0 20.9 13Z" />
              </svg>
            )}
          </button>
        )}
      </div>
    </aside>
  );
};

// memo：流式输出期间 App 高频重渲染，但侧栏数据（conversations 等）不变，
// 配合 App 层稳定化的回调 props，让整个会话列表跳过重渲染。
export default React.memo(Sidebar);
