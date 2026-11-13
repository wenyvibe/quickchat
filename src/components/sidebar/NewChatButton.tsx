import React from 'react';

interface NewChatButtonProps {
  onClick: () => void;
  isActive: boolean;
}

const NewChatButton: React.FC<NewChatButtonProps> = ({ onClick, isActive }) => {
  return (
    <button
      type="button"
      onClick={onClick}
      className="sidebar-nav-button"
      aria-label="新对话"
      aria-current={isActive ? 'page' : undefined}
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
        <path d="M12 20h9" />
        <path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z" />
      </svg>
      <span className="whitespace-nowrap">新对话</span>
    </button>
  );
};

export default NewChatButton;
