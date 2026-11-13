import React from 'react';

interface SendButtonProps {
  onClick: () => void;
  disabled: boolean;
}

/**
 * SendButton
 * 小圆圈里的向上箭头：
 * - 平时：弱化的描边和箭头
 * - 激活（有内容时）：随主题反色的圆形按钮
 */
const SendButton: React.FC<SendButtonProps> = ({ onClick, disabled }) => {
  return (
    <button
      id="chat-send-button"
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`
        relative flex items-center justify-center overflow-hidden
        size-8 shrink-0 rounded-full transition-all
        ${disabled
          ? 'bg-surface-hover text-text-secondary cursor-not-allowed opacity-45 shadow-none'
          : 'bg-text-primary text-bg hover:bg-text-secondary active:scale-90 shadow-send'
        }
      `}
      style={{ transitionTimingFunction: 'var(--ease-snappy)', transitionDuration: '0.25s' }}
      aria-label="Send message"
    >
      <svg
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.5"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="w-3.5 h-3.5"
      >
        <path d="m5 12 7-7 7 7" />
        <path d="M12 19V5" />
      </svg>
    </button>
  );
};

export default SendButton;
