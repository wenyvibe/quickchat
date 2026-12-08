import type { BlurTint } from 'expo-blur';
import type { ThemeMode } from '../types';

export interface AppTheme {
  mode: ThemeMode;
  isDark: boolean;

  // Surfaces
  bg: string;
  drawerBg: string;
  groupedBg: string;
  cardBg: string;
  drawerActiveItem: string;
  userBubbleBg: string;
  inputBg: string;
  pillMutedBg: string;
  backdrop: string;

  // Ink
  textPrimary: string;
  textHeading: string;
  textSecondary: string;
  textTertiary: string;
  textPlaceholder: string;
  iconPrimary: string;
  iconSecondary: string;
  iconMuted: string;

  // Brand / Editorial accents (Image 2 Kimi crisp blue)
  accentBlue: string;
  accentBlueSoft: string;
  primaryButtonBg: string;
  primaryButtonText: string;

  // Code & Markdown surfaces
  inlineCodeBg: string;
  inlineCodeText: string;
  codeBlockBg: string;
  codeBlockHeaderBg: string;
  codeBlockBorder: string;
  quoteBorder: string;
  quoteText: string;
  tableHeaderBg: string;
  tableRowAltBg: string;
  tableBorder: string;
  syntaxKeyword: string;
  syntaxString: string;
  syntaxComment: string;
  syntaxNumber: string;
  syntaxFunction: string;
  syntaxPunctuation: string;

  // Borders & Semantic
  border: string;
  hairline: string;
  danger: string;
  dangerSoft: string;
  success: string;

  // Frosted glass (毛玻璃)
  glassTint: BlurTint;
  glassIntensity: number;
  glassFillTop: string;
  glassFillBottom: string;
  glassStrongTop: string;
  glassStrongBottom: string;
  glassBorderInner: string;
  glassBorderOuter: string;
  glassShadow: string;
  glassShadowSoft: string;

  // Edge fade scrims behind floating glass pills
  scrimTop: readonly [string, string, string];
  scrimBottom: readonly [string, string, string];
  drawerScrimBottom: readonly [string, string, string];
}

export const LIGHT_THEME: AppTheme = {
  mode: 'light',
  isDark: false,

  bg: '#FFFFFF',
  drawerBg: '#F6F6F7',
  groupedBg: '#F4F4F6',
  cardBg: '#FFFFFF',
  drawerActiveItem: '#EAEAEF',
  userBubbleBg: '#F2F3F5',
  inputBg: '#F5F6F8',
  pillMutedBg: '#EFEFF2',
  backdrop: 'rgba(15, 18, 25, 0.22)',

  textPrimary: '#1C1C1E',
  textHeading: '#111113',
  textSecondary: '#4B5563',
  textTertiary: '#8E8E93',
  textPlaceholder: '#9CA3AF',
  iconPrimary: '#1C1C1E',
  iconSecondary: '#52525B',
  iconMuted: '#9CA3AF',

  accentBlue: '#2B7FFF',
  accentBlueSoft: 'rgba(43, 127, 255, 0.10)',
  primaryButtonBg: '#18181B',
  primaryButtonText: '#FFFFFF',

  inlineCodeBg: '#F2F3F5',
  inlineCodeText: '#383C42',
  codeBlockBg: '#F7F8FA',
  codeBlockHeaderBg: '#F0F2F5',
  codeBlockBorder: '#E8EAEE',
  quoteBorder: '#2B7FFF',
  quoteText: '#4B5563',
  tableHeaderBg: '#F7F8FA',
  tableRowAltBg: '#FAFAFC',
  tableBorder: '#E5E7EB',
  syntaxKeyword: '#2563EB',
  syntaxString: '#059669',
  syntaxComment: '#9CA3AF',
  syntaxNumber: '#D97706',
  syntaxFunction: '#7C3AED',
  syntaxPunctuation: '#6B7280',

  border: '#E5E7EB',
  hairline: 'rgba(0, 0, 0, 0.06)',
  danger: '#E5484D',
  dangerSoft: 'rgba(229, 72, 77, 0.10)',
  success: '#16A34A',

  glassTint: 'light',
  glassIntensity: 45,
  glassFillTop: 'rgba(255, 255, 255, 0.72)',
  glassFillBottom: 'rgba(248, 249, 251, 0.56)',
  glassStrongTop: 'rgba(255, 255, 255, 0.82)',
  glassStrongBottom: 'rgba(250, 250, 252, 0.68)',
  glassBorderInner: 'rgba(255, 255, 255, 0.92)',
  glassBorderOuter: 'rgba(0, 0, 0, 0.075)',
  glassShadow: '0 4px 18px rgba(0, 0, 0, 0.075), 0 1px 3px rgba(0, 0, 0, 0.045)',
  glassShadowSoft: '0 2px 12px rgba(0, 0, 0, 0.06), 0 1px 2px rgba(0, 0, 0, 0.035)',

  scrimTop: [
    'rgba(255, 255, 255, 0.88)',
    'rgba(255, 255, 255, 0.42)',
    'rgba(255, 255, 255, 0.0)',
  ] as const,
  scrimBottom: [
    'rgba(255, 255, 255, 0.0)',
    'rgba(255, 255, 255, 0.68)',
    'rgba(255, 255, 255, 0.96)',
  ] as const,
  drawerScrimBottom: [
    'rgba(246, 246, 247, 0.0)',
    'rgba(246, 246, 247, 0.76)',
    'rgba(246, 246, 247, 0.98)',
  ] as const,
};

// Minimal functional dark theme (light theme is the primary design target)
export const DARK_THEME: AppTheme = {
  mode: 'dark',
  isDark: true,

  bg: '#121214',
  drawerBg: '#18181B',
  groupedBg: '#121214',
  cardBg: '#1D1D21',
  drawerActiveItem: '#28282E',
  userBubbleBg: '#25252B',
  inputBg: '#202026',
  pillMutedBg: '#27272D',
  backdrop: 'rgba(0, 0, 0, 0.52)',

  textPrimary: '#ECECEF',
  textHeading: '#FAFAFA',
  textSecondary: '#A1A1AA',
  textTertiary: '#71717A',
  textPlaceholder: '#71717A',
  iconPrimary: '#F4F4F5',
  iconSecondary: '#A1A1AA',
  iconMuted: '#71717A',

  accentBlue: '#4D94FF',
  accentBlueSoft: 'rgba(77, 148, 255, 0.16)',
  primaryButtonBg: '#F4F4F5',
  primaryButtonText: '#111113',

  inlineCodeBg: '#26262C',
  inlineCodeText: '#D4D4D8',
  codeBlockBg: '#19191E',
  codeBlockHeaderBg: '#212127',
  codeBlockBorder: '#2C2C34',
  quoteBorder: '#4D94FF',
  quoteText: '#A1A1AA',
  tableHeaderBg: '#1E1E24',
  tableRowAltBg: '#16161A',
  tableBorder: '#2C2C34',
  syntaxKeyword: '#60A5FA',
  syntaxString: '#34D399',
  syntaxComment: '#71717A',
  syntaxNumber: '#FBBF24',
  syntaxFunction: '#A78BFA',
  syntaxPunctuation: '#9CA3AF',

  border: '#2C2C34',
  hairline: 'rgba(255, 255, 255, 0.08)',
  danger: '#F87171',
  dangerSoft: 'rgba(248, 113, 113, 0.16)',
  success: '#4ADE80',

  glassTint: 'dark',
  glassIntensity: 42,
  glassFillTop: 'rgba(38, 38, 44, 0.72)',
  glassFillBottom: 'rgba(28, 28, 33, 0.62)',
  glassStrongTop: 'rgba(40, 40, 46, 0.84)',
  glassStrongBottom: 'rgba(30, 30, 35, 0.74)',
  glassBorderInner: 'rgba(255, 255, 255, 0.12)',
  glassBorderOuter: 'rgba(255, 255, 255, 0.09)',
  glassShadow: '0 4px 18px rgba(0, 0, 0, 0.36), 0 1px 3px rgba(0, 0, 0, 0.24)',
  glassShadowSoft: '0 2px 12px rgba(0, 0, 0, 0.28)',

  scrimTop: [
    'rgba(18, 18, 20, 0.88)',
    'rgba(18, 18, 20, 0.42)',
    'rgba(18, 18, 20, 0.0)',
  ] as const,
  scrimBottom: [
    'rgba(18, 18, 20, 0.0)',
    'rgba(18, 18, 20, 0.70)',
    'rgba(18, 18, 20, 0.96)',
  ] as const,
  drawerScrimBottom: [
    'rgba(24, 24, 27, 0.0)',
    'rgba(24, 24, 27, 0.76)',
    'rgba(24, 24, 27, 0.98)',
  ] as const,
};

export const TYPOGRAPHY = {
  bodySize: 16,
  bodyLineHeight: 28,
  bodyLetterSpacing: 0.2,
  paragraphGap: 14,
  listItemGap: 10,
  inlineCodeSize: 14,
  codeBlockSize: 13.5,
  codeBlockLineHeight: 21,
  h1Size: 21,
  h1LineHeight: 30,
  h2Size: 18.5,
  h2LineHeight: 27,
  h3Size: 16.5,
  h3LineHeight: 25,
} as const;
