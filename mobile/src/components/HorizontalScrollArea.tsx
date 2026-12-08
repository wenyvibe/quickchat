import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  StyleSheet,
  View,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { ScrollView as GHScrollView } from 'react-native-gesture-handler';
import { LinearGradient } from 'expo-linear-gradient';
import { useDrawerPanGesture } from './DrawerShell';

function colorWithAlpha(color: string, alpha: number): string {
  const hex = color.trim();
  if (hex.startsWith('#')) {
    const raw = hex.slice(1);
    const full =
      raw.length === 3
        ? raw
            .split('')
            .map((ch) => ch + ch)
            .join('')
        : raw.slice(0, 6);
    if (full.length === 6) {
      const r = parseInt(full.slice(0, 2), 16);
      const g = parseInt(full.slice(2, 4), 16);
      const b = parseInt(full.slice(4, 6), 16);
      if (!Number.isNaN(r) && !Number.isNaN(g) && !Number.isNaN(b)) {
        return `rgba(${r}, ${g}, ${b}, ${alpha})`;
      }
    }
  }
  return alpha === 0 ? 'rgba(0, 0, 0, 0)' : color;
}

export interface HorizontalScrollAreaProps {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  scrollStyle?: StyleProp<ViewStyle>;
  contentContainerStyle?: StyleProp<ViewStyle>;
  /**
   * Synchronous hint for whether content overflows horizontally (e.g. from deterministic
   * table layout math) before native onLayout/onContentSizeChange fire on the first frame.
   */
  scrollableHint?: boolean;
  /**
   * Background color of the scroll area. When provided, subtle left/right edge fade cues
   * appear automatically whenever more content is available off-screen.
   */
  fadeColor?: string;
  fadeWidth?: number;
  /**
   * When true, centers content horizontally if it fits within the viewport, and switches
   * cleanly to flex-start once content overflows so the left edge is never clipped.
   */
  centerWhenFits?: boolean;
  showsHorizontalScrollIndicator?: boolean;
  onLayout?: (e: LayoutChangeEvent) => void;
  onContentSizeChange?: (w: number, h: number) => void;
}

/**
 * Drawer-safe horizontal ScrollView wrapper for tables, code blocks, math blocks,
 * attachment strips, and chip rows.
 *
 * When content actually overflows horizontally, it attaches RNGH's native ScrollView
 * gesture with `block={drawerPanGesture}` so swiping left or right inside the widget
 * scrolls smoothly and never accidentally opens the sidebar drawer. When content fits
 * without scrolling, the horizontal gesture stays inactive so right-swiping the screen
 * still opens the drawer naturally.
 */
export const HorizontalScrollArea: React.FC<HorizontalScrollAreaProps> = ({
  children,
  style,
  scrollStyle,
  contentContainerStyle,
  scrollableHint,
  fadeColor,
  fadeWidth = 22,
  centerWhenFits = false,
  showsHorizontalScrollIndicator = false,
  onLayout,
  onContentSizeChange,
}) => {
  const drawerPanGesture = useDrawerPanGesture();
  const [viewportWidth, setViewportWidth] = useState(0);
  const [contentWidth, setContentWidth] = useState(0);
  const [fadeEdges, setFadeEdges] = useState<{ left: boolean; right: boolean }>({
    left: false,
    right: false,
  });

  const scrollXRef = useRef(0);

  const isScrollable =
    viewportWidth > 0 && contentWidth > 0
      ? contentWidth > viewportWidth + 2
      : Boolean(scrollableHint);

  const syncFadeEdges = useCallback(
    (x: number, vw: number, cw: number) => {
      if (!fadeColor) return;
      const overflow = cw > vw + 2;
      const nextLeft = overflow && x > 2;
      const nextRight = overflow && x < cw - vw - 2;
      setFadeEdges((prev) =>
        prev.left === nextLeft && prev.right === nextRight
          ? prev
          : { left: nextLeft, right: nextRight },
      );
    },
    [fadeColor],
  );

  useEffect(() => {
    syncFadeEdges(scrollXRef.current, viewportWidth, contentWidth);
  }, [viewportWidth, contentWidth, syncFadeEdges]);

  const handleLayout = useCallback(
    (e: LayoutChangeEvent) => {
      const nextWidth = e.nativeEvent.layout.width;
      setViewportWidth((prev) => (Math.abs(prev - nextWidth) < 0.5 ? prev : nextWidth));
      onLayout?.(e);
    },
    [onLayout],
  );

  const handleContentSizeChange = useCallback(
    (w: number, h: number) => {
      setContentWidth((prev) => (Math.abs(prev - w) < 0.5 ? prev : w));
      onContentSizeChange?.(w, h);
    },
    [onContentSizeChange],
  );

  const handleScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
      scrollXRef.current = contentOffset.x;
      syncFadeEdges(contentOffset.x, layoutMeasurement.width, contentSize.width);
    },
    [syncFadeEdges],
  );

  const leftFadeColors = useMemo<[string, string] | null>(
    () => (fadeColor ? [colorWithAlpha(fadeColor, 0.94), colorWithAlpha(fadeColor, 0)] : null),
    [fadeColor],
  );

  const rightFadeColors = useMemo<[string, string] | null>(
    () => (fadeColor ? [colorWithAlpha(fadeColor, 0), colorWithAlpha(fadeColor, 0.94)] : null),
    [fadeColor],
  );

  const resolvedContentStyle = useMemo<StyleProp<ViewStyle>>(() => {
    if (!centerWhenFits) return contentContainerStyle;
    return [
      contentContainerStyle,
      isScrollable ? styles.alignStartContent : styles.centeredContent,
    ];
  }, [centerWhenFits, contentContainerStyle, isScrollable]);

  return (
    <View style={[styles.wrap, style]}>
      <GHScrollView
        horizontal
        nestedScrollEnabled
        showsHorizontalScrollIndicator={showsHorizontalScrollIndicator}
        scrollEnabled={isScrollable}
        enabled={isScrollable}
        disallowInterruption
        block={isScrollable && drawerPanGesture ? drawerPanGesture : undefined}
        onLayout={handleLayout}
        onContentSizeChange={handleContentSizeChange}
        onScroll={fadeColor ? handleScroll : undefined}
        scrollEventThrottle={16}
        style={scrollStyle}
        contentContainerStyle={resolvedContentStyle}
      >
        {children}
      </GHScrollView>

      {leftFadeColors && fadeEdges.left ? (
        <LinearGradient
          pointerEvents="none"
          colors={leftFadeColors}
          start={{ x: 0, y: 0.5 }}
          end={{ x: 1, y: 0.5 }}
          style={[styles.edgeFade, styles.edgeLeft, { width: fadeWidth }]}
        />
      ) : null}

      {rightFadeColors && fadeEdges.right ? (
        <LinearGradient
          pointerEvents="none"
          colors={rightFadeColors}
          start={{ x: 0, y: 0.5 }}
          end={{ x: 1, y: 0.5 }}
          style={[styles.edgeFade, styles.edgeRight, { width: fadeWidth }]}
        />
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  wrap: {
    position: 'relative',
  },
  centeredContent: {
    minWidth: '100%',
    justifyContent: 'center',
  },
  alignStartContent: {
    justifyContent: 'flex-start',
  },
  edgeFade: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    zIndex: 2,
  },
  edgeLeft: {
    left: 0,
  },
  edgeRight: {
    right: 0,
  },
});
