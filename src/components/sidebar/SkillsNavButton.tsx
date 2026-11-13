import React from 'react';

interface SkillsNavButtonProps {
  onClick: () => void;
  isActive?: boolean;
}

/**
 * B-2.5: SkillsNavButton
 * 位于「新对话」与「搜索」之间的 Skill 管理入口，与 NewChatButton 保持同一视觉语言。
 */
const SkillsNavButton: React.FC<SkillsNavButtonProps> = ({ onClick, isActive = false }) => {
  return (
    <button
      type="button"
      onClick={onClick}
      className="sidebar-nav-button"
      aria-label="Skills"
      aria-current={isActive ? 'page' : undefined}
      title="Skills"
    >
      <svg
        width="16"
        height="16"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.9"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="shrink-0"
      >
        <path d="M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z" />
        <path d="M19 15l.9 2.1L22 18l-2.1.9L19 21l-.9-2.1L16 18l2.1-.9L19 15Z" />
      </svg>
      <span className="whitespace-nowrap">Skills</span>
    </button>
  );
};

export default SkillsNavButton;
