import typography from '@tailwindcss/typography';

/** @type {import('tailwindcss').Config} */
export default {
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  darkMode: 'selector',
  theme: {
    extend: {
      boxShadow: {
        // Specific shadow variable for input hover/focus state
        'input-hover': '0 2px 12px -2px rgba(0, 0, 0, 0.08), 0 4px 24px -4px rgba(0, 0, 0, 0.04)',
        // Extremely restrained panel shadows for popups/dropdowns
        'panel': '0 4px 32px -4px rgba(0, 0, 0, 0.06)',
        'highlight': 'var(--highlight-shadow)',
        'highlight-strong': 'var(--highlight-strong-shadow)',
      },
      fontFamily: {
        sans: [
          'Inter',
          '-apple-system',
          'BlinkMacSystemFont',
          '"PingFang SC"',
          '"Hiragino Sans GB"',
          '"Noto Sans CJK SC"',
          '"Source Han Sans SC"',
          '"Microsoft YaHei"',
          '"Segoe UI"',
          'Roboto',
          'Helvetica',
          'Arial',
          'sans-serif',
        ],
        mono: [
          'ui-monospace',
          '"SF Mono"',
          'SFMono-Regular',
          '"JetBrains Mono"',
          '"Cascadia Code"',
          'Menlo',
          'Consolas',
          '"Noto Sans Mono CJK SC"',
          'monospace',
        ],
      }
    },
  },
  plugins: [typography],
}
