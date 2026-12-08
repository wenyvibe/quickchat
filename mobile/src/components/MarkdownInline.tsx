import React from 'react';
import { Linking, Platform, Text, type TextStyle } from 'react-native';
import { TYPOGRAPHY, type AppTheme } from '../theme/tokens';
import type { InlineNode } from '../utils/markdownParser';
import { formatLatexToUnicode } from '../utils/math';

export const MONO_FONT = Platform.select({
  ios: 'Menlo',
  android: 'monospace',
  default: 'monospace',
});

export function renderInlineNodes(
  nodes: InlineNode[],
  theme: AppTheme,
  baseStyle: TextStyle,
  keyPrefix: string,
): React.ReactNode[] {
  return nodes.map((node, idx) => {
    const key = `${keyPrefix}-${idx}`;
    switch (node.type) {
      case 'text':
        return (
          <Text key={key} style={baseStyle}>
            {node.text}
          </Text>
        );
      case 'strong':
        return (
          <Text
            key={key}
            style={[
              baseStyle,
              {
                fontWeight: '700',
                color: theme.textHeading,
              },
            ]}
          >
            {renderInlineNodes(
              node.children,
              theme,
              { ...baseStyle, fontWeight: '700', color: theme.textHeading },
              key,
            )}
          </Text>
        );
      case 'em':
        return (
          <Text key={key} style={[baseStyle, { fontStyle: 'italic' }]}>
            {renderInlineNodes(node.children, theme, { ...baseStyle, fontStyle: 'italic' }, key)}
          </Text>
        );
      case 'strike':
        return (
          <Text
            key={key}
            style={[baseStyle, { textDecorationLine: 'line-through', color: theme.textTertiary }]}
          >
            {renderInlineNodes(
              node.children,
              theme,
              { ...baseStyle, textDecorationLine: 'line-through', color: theme.textTertiary },
              key,
            )}
          </Text>
        );
      case 'code': {
        const baseFontSize = baseStyle.fontSize ?? TYPOGRAPHY.bodySize;
        return (
          <Text
            key={key}
            style={{
              fontFamily: MONO_FONT,
              fontSize: Math.max(11.5, baseFontSize - 1.5),
              lineHeight: baseStyle.lineHeight ?? TYPOGRAPHY.bodyLineHeight,
              color: theme.inlineCodeText,
              backgroundColor: theme.inlineCodeBg,
              letterSpacing: 0,
            }}
          >
            {`\u00A0${node.text}\u00A0`}
          </Text>
        );
      }
      case 'math':
        return (
          <Text
            key={key}
            style={[
              baseStyle,
              {
                fontStyle: 'italic',
                color: theme.textHeading,
                letterSpacing: 0.3,
              },
            ]}
          >
            {formatLatexToUnicode(node.tex)}
          </Text>
        );
      case 'link':
        return (
          <Text
            key={key}
            style={[
              baseStyle,
              {
                color: theme.accentBlue,
              },
            ]}
            onPress={() => {
              if (node.url.startsWith('http://') || node.url.startsWith('https://')) {
                Linking.openURL(node.url).catch(() => {});
              }
            }}
          >
            {renderInlineNodes(node.label, theme, { ...baseStyle, color: theme.accentBlue }, key)}
          </Text>
        );
      case 'image':
        return (
          <Text key={key} style={[baseStyle, { color: theme.accentBlue }]}>
            {node.alt || '[图片]'}
          </Text>
        );
      default:
        return null;
    }
  });
}
