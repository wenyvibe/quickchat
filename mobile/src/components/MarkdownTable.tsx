import React, { useCallback, useMemo, useState } from 'react';
import {
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type LayoutChangeEvent,
  type TextStyle,
} from 'react-native';
import { useAppTheme } from '../theme/ThemeContext';
import type { InlineNode } from '../utils/markdownParser';
import { computeTableLayout } from '../utils/tableLayout';
import { HorizontalScrollArea } from './HorizontalScrollArea';
import { renderInlineNodes } from './MarkdownInline';

interface MarkdownTableProps {
  headers: InlineNode[][];
  rows: InlineNode[][][];
  aligns: Array<'left' | 'center' | 'right'>;
  compact?: boolean;
  muted?: boolean;
  marginBottom?: number;
  blockKeyPrefix: string;
}

/**
 * Responsive, column-aligned Markdown table with drawer-safe horizontal scrolling.
 *
 * - Keeps outer rounded card frame fixed at the viewport edges so corners never clip
 *   when scrolling wide tables horizontally.
 * - Computes deterministic per-column widths shared by header and every row, guaranteeing
 *   exact vertical column alignment and proper left/center/right cell alignment.
 * - Fits comfortable 2–3 column tables cleanly within screen width; wide multi-column
 *   tables scroll smoothly inside HorizontalScrollArea without triggering DrawerShell.
 */
export const MarkdownTable: React.FC<MarkdownTableProps> = React.memo(
  ({
    headers,
    rows,
    aligns,
    compact = false,
    muted = false,
    marginBottom = 0,
    blockKeyPrefix,
  }) => {
    const { theme } = useAppTheme();
    const { width: windowWidth } = useWindowDimensions();
    // Initial estimate matches assistantRow horizontal padding (20 * 2) before onLayout refines it
    const fallbackWidth = Math.max(200, windowWidth - (compact ? 64 : 40));
    const [measuredWidth, setMeasuredWidth] = useState<number>(0);

    const handleViewportLayout = useCallback((e: LayoutChangeEvent) => {
      const next = e.nativeEvent.layout.width;
      if (next > 0) {
        setMeasuredWidth((prev) => (Math.abs(prev - next) < 0.5 ? prev : next));
      }
    }, []);

    const innerAvailableWidth = Math.max(160, measuredWidth > 0 ? measuredWidth : fallbackWidth);

    const layout = useMemo(
      () =>
        computeTableLayout({
          headers,
          rows,
          availableWidth: innerAvailableWidth,
          compact,
        }),
      [headers, rows, innerAvailableWidth, compact],
    );

    if (layout.colCount === 0) return null;

    const fontSize = compact ? 12.5 : 13.5;
    const lineHeight = compact ? 18.5 : 20.5;
    const padX = compact ? 10 : 12;
    const padY = compact ? 8 : 9.5;
    const headerPadY = compact ? 8.5 : 10;

    const colIndices = Array.from({ length: layout.colCount }, (_, i) => i);

    return (
      <View
        style={[
          styles.frame,
          {
            borderColor: theme.tableBorder,
            backgroundColor: theme.bg,
            marginBottom,
          },
        ]}
      >
        <HorizontalScrollArea
          scrollableHint={layout.needsScroll}
          fadeColor={theme.bg}
          fadeWidth={24}
          onLayout={handleViewportLayout}
        >
          <View style={{ width: layout.totalWidth }}>
            {/* Header Row */}
            <View
              style={[
                styles.row,
                {
                  backgroundColor: theme.tableHeaderBg,
                  borderBottomColor: theme.tableBorder,
                  borderBottomWidth: rows.length > 0 ? StyleSheet.hairlineWidth : 0,
                },
              ]}
            >
              {colIndices.map((cIdx) => {
                const align = aligns[cIdx] ?? 'left';
                const cell = headers[cIdx] ?? [];
                const headerTextStyle: TextStyle = {
                  fontSize,
                  lineHeight,
                  fontWeight: '600',
                  color: muted ? theme.textSecondary : theme.textHeading,
                  textAlign: align,
                };
                return (
                  <View
                    key={`th-${cIdx}`}
                    style={[
                      styles.cell,
                      {
                        width: layout.colWidths[cIdx],
                        paddingHorizontal: padX,
                        paddingVertical: headerPadY,
                      },
                      cIdx < layout.colCount - 1 && {
                        borderRightWidth: StyleSheet.hairlineWidth,
                        borderRightColor: theme.hairline,
                      },
                    ]}
                  >
                    <Text selectable style={[styles.cellText, headerTextStyle]}>
                      {renderInlineNodes(cell, theme, headerTextStyle, `${blockKeyPrefix}-th-${cIdx}`)}
                    </Text>
                  </View>
                );
              })}
            </View>

            {/* Body Rows */}
            {rows.map((row, rIdx) => {
              const isAlt = rIdx % 2 === 1;
              const isLastRow = rIdx === rows.length - 1;
              return (
                <View
                  key={`tr-${rIdx}`}
                  style={[
                    styles.row,
                    {
                      backgroundColor: isAlt ? theme.tableRowAltBg : theme.bg,
                      borderBottomColor: theme.hairline,
                      borderBottomWidth: isLastRow ? 0 : StyleSheet.hairlineWidth,
                    },
                  ]}
                >
                  {colIndices.map((cIdx) => {
                    const align = aligns[cIdx] ?? 'left';
                    const cell = row[cIdx] ?? [];
                    const cellTextStyle: TextStyle = {
                      fontSize,
                      lineHeight,
                      color: muted ? theme.textTertiary : theme.textPrimary,
                      textAlign: align,
                    };
                    return (
                      <View
                        key={`td-${cIdx}`}
                        style={[
                          styles.cell,
                          {
                            width: layout.colWidths[cIdx],
                            paddingHorizontal: padX,
                            paddingVertical: padY,
                          },
                          cIdx < layout.colCount - 1 && {
                            borderRightWidth: StyleSheet.hairlineWidth,
                            borderRightColor: theme.hairline,
                          },
                        ]}
                      >
                        <Text selectable style={[styles.cellText, cellTextStyle]}>
                          {renderInlineNodes(
                            cell,
                            theme,
                            cellTextStyle,
                            `${blockKeyPrefix}-td-${rIdx}-${cIdx}`,
                          )}
                        </Text>
                      </View>
                    );
                  })}
                </View>
              );
            })}
          </View>
        </HorizontalScrollArea>
      </View>
    );
  },
);

const styles = StyleSheet.create({
  frame: {
    width: '100%',
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'stretch',
  },
  cell: {
    justifyContent: 'flex-start',
  },
  cellText: {
    width: '100%',
  },
});
