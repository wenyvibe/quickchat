import React, { useEffect } from 'react';
import { Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import Animated, { useAnimatedStyle, useSharedValue, withSpring } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAppTheme } from '../theme/ThemeContext';

/** 被长按元素在窗口中的位置（measureInWindow 结果），pressY 为手指按下位置兜底 */
export interface ContextMenuAnchor {
  x: number;
  y: number;
  width: number;
  height: number;
  pressY?: number;
}

export interface ContextMenuOption {
  key: string;
  label: string;
  icon?: React.ReactNode;
  destructive?: boolean;
  onPress: () => void;
}

interface ContextMenuProps {
  visible: boolean;
  anchor: ContextMenuAnchor | null;
  /** 卡片与被长按元素左对齐（历史会话）或右对齐（用户消息气泡） */
  align?: 'left' | 'right';
  options: ContextMenuOption[];
  onClose: () => void;
}

const MENU_WIDTH = 196;
const ROW_HEIGHT = 46;
const MENU_PADDING = 6;
const GAP = 8;
const EDGE = 12;

export function computeContextMenuPosition(params: {
  anchor: ContextMenuAnchor;
  align: 'left' | 'right';
  menuHeight: number;
  windowWidth: number;
  windowHeight: number;
  topInset: number;
  bottomInset: number;
}): { top: number; left: number; placement: 'below' | 'above' | 'overlay' } {
  const { anchor, align, menuHeight, windowWidth, windowHeight, topInset, bottomInset } = params;
  const minTop = topInset + EDGE;
  const maxBottom = windowHeight - bottomInset - EDGE;
  const rawLeft = align === 'right' ? anchor.x + anchor.width - MENU_WIDTH : anchor.x;
  const left = Math.min(Math.max(rawLeft, EDGE), Math.max(EDGE, windowWidth - MENU_WIDTH - EDGE));

  const below = anchor.y + anchor.height + GAP;
  if (below + menuHeight <= maxBottom) return { top: below, left, placement: 'below' };
  const above = anchor.y - GAP - menuHeight;
  if (above >= minTop) return { top: above, left, placement: 'above' };
  // 元素比屏幕还高（长消息）：贴近手指按下位置
  const pressY = anchor.pressY ?? anchor.y + anchor.height / 2;
  const top = Math.min(Math.max(pressY + GAP, minTop), Math.max(minTop, maxBottom - menuHeight));
  return { top, left, placement: 'overlay' };
}

/**
 * 长按上下文菜单：卡片直接出现在被长按元素正下方（空间不足时翻到上方），
 * 替代原来的底部抽屉。以应用根节点内的绝对定位层渲染，坐标与 measureInWindow 一致。
 */
export const ContextMenu: React.FC<ContextMenuProps> = ({
  visible,
  anchor,
  align = 'left',
  options,
  onClose,
}) => {
  const { theme } = useAppTheme();
  const insets = useSafeAreaInsets();
  const { width: windowWidth, height: windowHeight } = useWindowDimensions();
  const progress = useSharedValue(0);

  const menuHeight = options.length * ROW_HEIGHT + MENU_PADDING * 2;
  const position = anchor
    ? computeContextMenuPosition({
        anchor,
        align,
        menuHeight,
        windowWidth,
        windowHeight,
        topInset: insets.top,
        bottomInset: insets.bottom,
      })
    : null;
  const fromAbove = position?.placement === 'above';

  useEffect(() => {
    if (visible) {
      progress.value = 0;
      progress.value = withSpring(1, { damping: 24, stiffness: 340, mass: 0.6 });
    }
  }, [visible, anchor, progress]);

  const animStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [
      { translateY: (1 - progress.value) * (fromAbove ? 6 : -6) },
      { scale: 0.94 + progress.value * 0.06 },
    ],
  }));

  if (!visible || !position) return null;

  return (
    <View style={styles.root} pointerEvents="box-none">
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="关闭菜单" />
      <Animated.View
        style={[
          styles.card,
          {
            top: position.top,
            left: position.left,
            backgroundColor: theme.cardBg,
            borderColor: theme.hairline,
            transformOrigin: `${align === 'right' ? 'right' : 'left'} ${fromAbove ? 'bottom' : 'top'}`,
          },
          animStyle,
        ]}
      >
        {options.map((opt, idx) => (
          <Pressable
            key={opt.key}
            onPress={() => {
              onClose();
              opt.onPress();
            }}
            style={({ pressed }) => [
              styles.row,
              idx < options.length - 1 && {
                borderBottomWidth: StyleSheet.hairlineWidth,
                borderBottomColor: theme.hairline,
              },
              pressed && { backgroundColor: theme.pillMutedBg },
            ]}
          >
            {opt.icon ? <View style={styles.iconSlot}>{opt.icon}</View> : null}
            <Text
              numberOfLines={1}
              style={[styles.label, { color: opt.destructive ? theme.danger : theme.textPrimary }]}
            >
              {opt.label}
            </Text>
          </Pressable>
        ))}
      </Animated.View>
    </View>
  );
};

const styles = StyleSheet.create({
  root: {
    ...StyleSheet.absoluteFill,
    zIndex: 200,
    elevation: 200,
  },
  card: {
    position: 'absolute',
    width: MENU_WIDTH,
    paddingVertical: MENU_PADDING,
    paddingHorizontal: 6,
    borderRadius: 16,
    borderWidth: StyleSheet.hairlineWidth,
    shadowColor: '#000',
    shadowOpacity: 0.16,
    shadowRadius: 18,
    shadowOffset: { width: 0, height: 8 },
    elevation: 12,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    height: ROW_HEIGHT,
    paddingHorizontal: 12,
    borderRadius: 11,
    gap: 10,
  },
  iconSlot: {
    width: 20,
    alignItems: 'center',
  },
  label: {
    flex: 1,
    fontSize: 15,
  },
});
