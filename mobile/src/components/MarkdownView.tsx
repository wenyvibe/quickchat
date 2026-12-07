import React, { useMemo } from 'react';
import {
  Image,
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type TextStyle,
} from 'react-native';
import { useAppTheme } from '../theme/ThemeContext';
import { TYPOGRAPHY, type AppTheme } from '../theme/tokens';
import {
  parseMarkdown,
  type InlineNode,
  type ListItemNode,
  type MarkdownBlockNode,
} from '../utils/markdownParser';
import { formatLatexToUnicode } from '../utils/math';
import { CodeBlock } from './CodeBlock';

const MONO_FONT = Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' });

interface MarkdownViewProps {
  content: string;
  compact?: boolean;
  muted?: boolean;
  onImagePress?: (url: string) => void;
}

function renderInlineNodes(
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
      case 'code':
        // Subtle padded inline pill matching reference Image 2 (`Authorization`, `SELECT * FROM ...`)
        // Wrapping naturally across lines while preserving soft cool-gray highlight.
        return (
          <Text
            key={key}
            style={{
              fontFamily: MONO_FONT,
              fontSize: Math.max(12.5, (baseStyle.fontSize ?? TYPOGRAPHY.bodySize) - 1.8),
              lineHeight: baseStyle.lineHeight ?? TYPOGRAPHY.bodyLineHeight,
              color: theme.inlineCodeText,
              backgroundColor: theme.inlineCodeBg,
              letterSpacing: 0,
            }}
          >
            {`\u00A0${node.text}\u00A0`}
          </Text>
        );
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

const ListItemRow: React.FC<{
  item: ListItemNode;
  theme: AppTheme;
  baseTextStyle: TextStyle;
  isLast: boolean;
}> = ({ item, theme, baseTextStyle, isLast }) => {
  const indent = item.depth * 18;
  const isCompact = (baseTextStyle.fontSize ?? TYPOGRAPHY.bodySize) < 15;
  const lineHeight = baseTextStyle.lineHeight ?? TYPOGRAPHY.bodyLineHeight;
  const dotTop = Math.round((lineHeight - 5.5) / 2) + 0.5;

  return (
    <View
      style={[
        styles.listItem,
        {
          marginLeft: indent,
          marginBottom: isLast ? 0 : isCompact ? 6 : TYPOGRAPHY.listItemGap,
        },
      ]}
    >
      {item.ordered ? (
        <Text
          style={[
            styles.orderedMarker,
            {
              color: theme.accentBlue,
              fontSize: baseTextStyle.fontSize,
              lineHeight,
            },
          ]}
        >
          {item.index}.
        </Text>
      ) : item.checked !== undefined ? (
        <View
          style={[
            styles.checkbox,
            {
              marginTop: Math.round((lineHeight - 15) / 2),
              borderColor: item.checked ? theme.accentBlue : theme.border,
              backgroundColor: item.checked ? theme.accentBlue : 'transparent',
            },
          ]}
        >
          {item.checked ? <Text style={styles.checkboxMark}>✓</Text> : null}
        </View>
      ) : (
        <View style={[styles.bulletGutter, { paddingTop: dotTop }]}>
          <View
            style={[
              styles.bulletDot,
              item.depth > 0
                ? {
                    backgroundColor: 'transparent',
                    borderWidth: 1.4,
                    borderColor: theme.accentBlue,
                  }
                : {
                    backgroundColor: theme.accentBlue,
                  },
            ]}
          />
        </View>
      )}
      <Text selectable style={[styles.listContent, baseTextStyle]}>
        {renderInlineNodes(item.inlines, theme, baseTextStyle, `li-${item.index}`)}
      </Text>
    </View>
  );
};

export const MarkdownView: React.FC<MarkdownViewProps> = React.memo(
  ({ content, compact = false, muted = false, onImagePress }) => {
    const { theme } = useAppTheme();
    const blocks = useMemo(() => parseMarkdown(content), [content]);

    const baseTextStyle = useMemo<TextStyle>(
      () => ({
        fontSize: compact ? 13.5 : TYPOGRAPHY.bodySize,
        lineHeight: compact ? 22 : TYPOGRAPHY.bodyLineHeight,
        letterSpacing: compact ? 0.1 : TYPOGRAPHY.bodyLetterSpacing,
        color: muted ? theme.textTertiary : theme.textPrimary,
      }),
      [compact, muted, theme],
    );

    const renderBlock = (block: MarkdownBlockNode, idx: number, total: number): React.ReactNode => {
      const isLast = idx === total - 1;
      const paragraphMargin = isLast ? 0 : compact ? 8 : TYPOGRAPHY.paragraphGap;

      switch (block.type) {
        case 'heading': {
          const size =
            block.level === 1
              ? compact ? 16 : TYPOGRAPHY.h1Size
              : block.level === 2
                ? compact ? 15 : TYPOGRAPHY.h2Size
                : compact ? 14 : TYPOGRAPHY.h3Size;
          const lh =
            block.level === 1
              ? compact ? 23 : TYPOGRAPHY.h1LineHeight
              : block.level === 2
                ? compact ? 22 : TYPOGRAPHY.h2LineHeight
                : compact ? 21 : TYPOGRAPHY.h3LineHeight;
          const headingStyle: TextStyle = {
            fontSize: size,
            lineHeight: lh,
            fontWeight: block.level <= 2 ? '700' : '600',
            color: muted ? theme.textSecondary : theme.textHeading,
            letterSpacing: -0.15,
          };
          return (
            <Text
              key={`b-${idx}`}
              selectable
              style={[
                headingStyle,
                {
                  marginTop: idx === 0 ? 0 : compact ? 12 : block.level <= 2 ? 20 : 15,
                  marginBottom: isLast ? 0 : compact ? 6 : 9,
                },
              ]}
            >
              {renderInlineNodes(block.inlines, theme, headingStyle, `h-${idx}`)}
            </Text>
          );
        }

        case 'paragraph':
          return (
            <Text
              key={`b-${idx}`}
              selectable
              style={[baseTextStyle, { marginBottom: paragraphMargin }]}
            >
              {renderInlineNodes(block.inlines, theme, baseTextStyle, `p-${idx}`)}
            </Text>
          );

        case 'list':
          return (
            <View key={`b-${idx}`} style={{ marginBottom: paragraphMargin }}>
              {block.items.map((item, itemIdx) => (
                <ListItemRow
                  key={`li-${idx}-${itemIdx}`}
                  item={item}
                  theme={theme}
                  baseTextStyle={baseTextStyle}
                  isLast={itemIdx === block.items.length - 1}
                />
              ))}
            </View>
          );

        case 'code':
          return <CodeBlock key={`b-${idx}`} language={block.language} code={block.code} />;

        case 'math_block':
          return (
            <ScrollView
              key={`b-${idx}`}
              horizontal
              showsHorizontalScrollIndicator={false}
              style={[
                styles.mathBox,
                {
                  backgroundColor: theme.codeBlockBg,
                  borderColor: theme.codeBlockBorder,
                  marginBottom: paragraphMargin,
                },
              ]}
              contentContainerStyle={styles.mathBoxContent}
            >
              <Text
                selectable
                style={{
                  fontSize: compact ? 14 : 16.5,
                  lineHeight: 26,
                  fontStyle: 'italic',
                  color: theme.textHeading,
                  letterSpacing: 0.4,
                }}
              >
                {formatLatexToUnicode(block.tex)}
              </Text>
            </ScrollView>
          );

        case 'blockquote':
          return (
            <View
              key={`b-${idx}`}
              style={[
                styles.blockquote,
                {
                  borderLeftColor: theme.quoteBorder,
                  marginBottom: paragraphMargin,
                },
              ]}
            >
              {block.blocks.map((child, childIdx) =>
                renderBlock(child, childIdx, block.blocks.length),
              )}
            </View>
          );

        case 'table':
          return (
            <ScrollView
              key={`b-${idx}`}
              horizontal
              showsHorizontalScrollIndicator={false}
              style={{ marginBottom: paragraphMargin }}
            >
              <View
                style={[
                  styles.table,
                  {
                    borderColor: theme.tableBorder,
                    backgroundColor: theme.bg,
                  },
                ]}
              >
                <View
                  style={[
                    styles.tableRow,
                    {
                      backgroundColor: theme.tableHeaderBg,
                      borderBottomColor: theme.tableBorder,
                    },
                  ]}
                >
                  {block.headers.map((cell, cIdx) => {
                    const headerTextStyle: TextStyle = {
                      fontSize: 13.5,
                      lineHeight: 20,
                      fontWeight: '600',
                      color: theme.textHeading,
                      textAlign: block.aligns[cIdx] ?? 'left',
                    };
                    return (
                      <View key={`th-${cIdx}`} style={styles.tableCell}>
                        <Text selectable style={headerTextStyle}>
                          {renderInlineNodes(cell, theme, headerTextStyle, `th-${idx}-${cIdx}`)}
                        </Text>
                      </View>
                    );
                  })}
                </View>
                {block.rows.map((row, rIdx) => (
                  <View
                    key={`tr-${rIdx}`}
                    style={[
                      styles.tableRow,
                      rIdx < block.rows.length - 1
                        ? { borderBottomColor: theme.tableBorder }
                        : { borderBottomWidth: 0 },
                    ]}
                  >
                    {row.map((cell, cIdx) => {
                      const cellTextStyle: TextStyle = {
                        fontSize: 13.5,
                        lineHeight: 20,
                        color: theme.textPrimary,
                        textAlign: block.aligns[cIdx] ?? 'left',
                      };
                      return (
                        <View key={`td-${cIdx}`} style={styles.tableCell}>
                          <Text selectable style={cellTextStyle}>
                            {renderInlineNodes(cell, theme, cellTextStyle, `td-${idx}-${rIdx}-${cIdx}`)}
                          </Text>
                        </View>
                      );
                    })}
                  </View>
                ))}
              </View>
            </ScrollView>
          );

        case 'hr':
          return (
            <View
              key={`b-${idx}`}
              style={[
                styles.hr,
                {
                  backgroundColor: theme.border,
                  marginBottom: paragraphMargin,
                },
              ]}
            />
          );

        case 'image':
          return (
            <Pressable
              key={`b-${idx}`}
              onPress={() => onImagePress?.(block.url)}
              style={[styles.imageWrap, { marginBottom: paragraphMargin }]}
            >
              <Image
                source={{ uri: block.url }}
                style={[styles.image, { backgroundColor: theme.codeBlockBg }]}
                resizeMode="cover"
              />
            </Pressable>
          );

        default:
          return null;
      }
    };

    return (
      <View style={styles.root}>
        {blocks.map((block, idx) => renderBlock(block, idx, blocks.length))}
      </View>
    );
  },
);

const styles = StyleSheet.create({
  root: {
    width: '100%',
  },
  listItem: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  orderedMarker: {
    minWidth: 26,
    paddingRight: 4,
    fontWeight: '600',
    fontVariant: ['tabular-nums'],
  },
  bulletGutter: {
    width: 22,
    alignItems: 'center',
    paddingRight: 4,
  },
  bulletDot: {
    width: 5.5,
    height: 5.5,
    borderRadius: 3,
  },
  checkbox: {
    width: 15,
    height: 15,
    borderRadius: 4,
    borderWidth: 1.5,
    marginRight: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  checkboxMark: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '700',
    lineHeight: 12,
  },
  listContent: {
    flex: 1,
  },
  blockquote: {
    borderLeftWidth: 3,
    paddingLeft: 14,
    paddingVertical: 2,
    marginTop: 2,
  },
  mathBox: {
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  mathBoxContent: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    minWidth: '100%',
    justifyContent: 'center',
  },
  table: {
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  tableRow: {
    flexDirection: 'row',
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  tableCell: {
    minWidth: 96,
    maxWidth: 220,
    paddingHorizontal: 12,
    paddingVertical: 9,
  },
  hr: {
    height: StyleSheet.hairlineWidth,
    width: '100%',
    marginTop: 6,
  },
  imageWrap: {
    borderRadius: 14,
    overflow: 'hidden',
    alignSelf: 'flex-start',
  },
  image: {
    width: 240,
    height: 180,
    borderRadius: 14,
  },
});
