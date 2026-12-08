import React, { useMemo } from 'react';
import {
  Image,
  Pressable,
  StyleSheet,
  Text,
  View,
  type TextStyle,
} from 'react-native';
import { useAppTheme } from '../theme/ThemeContext';
import { TYPOGRAPHY, type AppTheme } from '../theme/tokens';
import {
  parseMarkdown,
  type ListItemNode,
  type MarkdownBlockNode,
} from '../utils/markdownParser';
import { formatLatexToUnicode } from '../utils/math';
import { CodeBlock } from './CodeBlock';
import { HorizontalScrollArea } from './HorizontalScrollArea';
import { renderInlineNodes } from './MarkdownInline';
import { MarkdownTable } from './MarkdownTable';

interface MarkdownViewProps {
  content: string;
  compact?: boolean;
  muted?: boolean;
  onImagePress?: (url: string) => void;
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

    const renderBlock = (
      block: MarkdownBlockNode,
      idx: number,
      total: number,
      textStyle: TextStyle = baseTextStyle,
      keyPrefix = 'b',
    ): React.ReactNode => {
      const isLast = idx === total - 1;
      const paragraphMargin = isLast ? 0 : compact ? 8 : TYPOGRAPHY.paragraphGap;
      const blockKey = `${keyPrefix}-${idx}`;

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
              key={blockKey}
              selectable
              style={[
                headingStyle,
                {
                  marginTop: idx === 0 ? 0 : compact ? 12 : block.level <= 2 ? 20 : 15,
                  marginBottom: isLast ? 0 : compact ? 6 : 9,
                },
              ]}
            >
              {renderInlineNodes(block.inlines, theme, headingStyle, `h-${blockKey}`)}
            </Text>
          );
        }

        case 'paragraph':
          return (
            <Text
              key={blockKey}
              selectable
              style={[textStyle, { marginBottom: paragraphMargin }]}
            >
              {renderInlineNodes(block.inlines, theme, textStyle, `p-${blockKey}`)}
            </Text>
          );

        case 'list':
          return (
            <View key={blockKey} style={{ marginBottom: paragraphMargin }}>
              {block.items.map((item, itemIdx) => (
                <ListItemRow
                  key={`li-${blockKey}-${itemIdx}`}
                  item={item}
                  theme={theme}
                  baseTextStyle={textStyle}
                  isLast={itemIdx === block.items.length - 1}
                />
              ))}
            </View>
          );

        case 'code':
          return (
            <CodeBlock
              key={blockKey}
              language={block.language}
              code={block.code}
              compact={compact}
              marginBottom={paragraphMargin}
            />
          );

        case 'math_block':
          return (
            <View
              key={blockKey}
              style={[
                styles.mathBox,
                {
                  backgroundColor: theme.codeBlockBg,
                  borderColor: theme.codeBlockBorder,
                  marginBottom: paragraphMargin,
                },
              ]}
            >
              <HorizontalScrollArea
                centerWhenFits
                fadeColor={theme.codeBlockBg}
                fadeWidth={20}
                contentContainerStyle={styles.mathBoxContent}
              >
                <Text
                  selectable
                  style={{
                    fontSize: compact ? 14 : 16.5,
                    lineHeight: 26,
                    fontStyle: 'italic',
                    color: muted ? theme.textSecondary : theme.textHeading,
                    letterSpacing: 0.4,
                  }}
                >
                  {formatLatexToUnicode(block.tex)}
                </Text>
              </HorizontalScrollArea>
            </View>
          );

        case 'blockquote': {
          const quoteTextStyle: TextStyle = {
            ...textStyle,
            color: muted ? theme.textTertiary : theme.quoteText,
          };
          return (
            <View
              key={blockKey}
              style={[
                styles.blockquote,
                {
                  borderLeftColor: theme.quoteBorder,
                  marginBottom: paragraphMargin,
                },
              ]}
            >
              {block.blocks.map((child, childIdx) =>
                renderBlock(child, childIdx, block.blocks.length, quoteTextStyle, `${blockKey}-q`),
              )}
            </View>
          );
        }

        case 'table':
          return (
            <MarkdownTable
              key={blockKey}
              headers={block.headers}
              rows={block.rows}
              aligns={block.aligns}
              compact={compact}
              muted={muted}
              marginBottom={paragraphMargin}
              blockKeyPrefix={blockKey}
            />
          );

        case 'hr':
          return (
            <View
              key={blockKey}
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
              key={blockKey}
              onPress={() => onImagePress?.(block.url)}
              style={[
                styles.imageWrap,
                {
                  borderColor: theme.border,
                  marginBottom: paragraphMargin,
                },
              ]}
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
    overflow: 'hidden',
  },
  mathBoxContent: {
    paddingHorizontal: 16,
    paddingVertical: 12,
  },
  hr: {
    height: StyleSheet.hairlineWidth,
    width: '100%',
    marginTop: 2,
  },
  imageWrap: {
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    alignSelf: 'flex-start',
  },
  image: {
    width: 240,
    height: 180,
    borderRadius: 14,
  },
});
