import React, { createContext, useContext, useEffect, useMemo } from 'react';
import {
  Keyboard,
  Pressable,
  StyleSheet,
  useWindowDimensions,
  View,
} from 'react-native';
import {
  GestureDetector,
  usePanGesture,
  type PanGesture,
} from 'react-native-gesture-handler';
import Animated, {
  Extrapolation,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { useAppTheme } from '../theme/ThemeContext';

const SPRING_CONFIG = {
  damping: 26,
  stiffness: 260,
  mass: 0.85,
};

const EXPAND_SPRING_CONFIG = {
  damping: 30,
  stiffness: 290,
  mass: 0.85,
};

const DrawerGestureContext = createContext<PanGesture | null>(null);

/**
 * Exposes the outer DrawerShell pan gesture so horizontally scrollable child widgets
 * (tables, code blocks, math blocks, chip strips) can natively block it while scrolling.
 */
export function useDrawerPanGesture(): PanGesture | null {
  return useContext(DrawerGestureContext);
}

interface DrawerShellProps {
  isOpen: boolean;
  isExpanded?: boolean;
  onOpenChange: (open: boolean) => void;
  gestureEnabled?: boolean;
  drawerContent: React.ReactNode;
  children: React.ReactNode;
}

/**
 * Full-screen swipeable sliding drawer:
 * - Swiping right anywhere on the main screen smoothly pulls open the sidebar.
 * - Swiping left or tapping the exposed rounded right edge closes it.
 * - Setting `isExpanded` smoothly expands the sidebar to full screen width (e.g. for search).
 */
export const DrawerShell: React.FC<DrawerShellProps> = ({
  isOpen,
  isExpanded = false,
  onOpenChange,
  gestureEnabled = true,
  drawerContent,
  children,
}) => {
  const { theme } = useAppTheme();
  const { width: screenWidth } = useWindowDimensions();
  const drawerWidth = Math.min(Math.round(screenWidth * 0.84), 340);

  const progress = useSharedValue(isOpen ? 1 : 0);
  const expandProgress = useSharedValue(isExpanded ? 1 : 0);
  const startProgress = useSharedValue(0);
  const didUpdate = useSharedValue(false);

  useEffect(() => {
    if (isOpen) {
      Keyboard.dismiss();
    }
    progress.value = withSpring(isOpen ? 1 : 0, SPRING_CONFIG);
  }, [isOpen, progress]);

  useEffect(() => {
    expandProgress.value = withSpring(isExpanded ? 1 : 0, EXPAND_SPRING_CONFIG);
  }, [isExpanded, expandProgress]);

  // Directional activation + opposite-direction failure:
  // - When closed: only deliberate rightward swipes (+20dp) open the drawer; any leftward
  //   swipe (-10dp) or vertical scroll (±12dp) immediately fails so reversing direction
  //   during a horizontal scroll never pulls open the sidebar.
  // - When open: leftward swipes (-16dp) close the drawer; rightward/vertical fail.
  // - Disabled while expanded to full screen (e.g. sidebar search mode).
  const panConfig = useMemo(
    () => ({
      enabled: gestureEnabled && !isExpanded,
      activeOffsetX: (isOpen ? [-16, 9999] : [-9999, 20]) as [number, number],
      failOffsetX: (isOpen ? [-9999, 12] : [-10, 9999]) as [number, number],
      failOffsetY: [-12, 12] as [number, number],
      onActivate: () => {
        'worklet';
        startProgress.value = progress.value;
        didUpdate.value = false;
      },
      onUpdate: (e: { translationX: number }) => {
        'worklet';
        didUpdate.value = true;
        const next = startProgress.value + e.translationX / drawerWidth;
        progress.value = Math.max(0, Math.min(1, next));
      },
      onDeactivate: (e: { velocityX: number; canceled: boolean }) => {
        'worklet';
        if (e.canceled || !didUpdate.value) {
          progress.value = withSpring(isOpen ? 1 : 0, SPRING_CONFIG);
          return;
        }
        const shouldOpen =
          e.velocityX > 420 || (e.velocityX > -420 && progress.value > 0.34);
        progress.value = withSpring(shouldOpen ? 1 : 0, SPRING_CONFIG);
        runOnJS(onOpenChange)(shouldOpen);
      },
    }),
    [gestureEnabled, isExpanded, isOpen, drawerWidth, onOpenChange, progress, startProgress, didUpdate],
  );

  const panGesture = usePanGesture(panConfig);

  const drawerAnimStyle = useAnimatedStyle(() => {
    const currentWidth = interpolate(
      expandProgress.value,
      [0, 1],
      [drawerWidth, screenWidth],
      Extrapolation.CLAMP,
    );
    return {
      width: currentWidth,
      transform: [
        {
          translateX: interpolate(progress.value, [0, 1], [-28, 0], Extrapolation.CLAMP),
        },
      ],
      opacity: interpolate(progress.value, [0, 0.2, 1], [0.75, 1, 1], Extrapolation.CLAMP),
    };
  });

  const mainAnimStyle = useAnimatedStyle(() => {
    const targetX = interpolate(
      expandProgress.value,
      [0, 1],
      [drawerWidth, screenWidth],
      Extrapolation.CLAMP,
    );
    const radius = interpolate(progress.value, [0, 1], [0, 28], Extrapolation.CLAMP);
    return {
      transform: [
        {
          translateX: interpolate(progress.value, [0, 1], [0, targetX], Extrapolation.CLAMP),
        },
      ],
      borderTopLeftRadius: radius,
      borderBottomLeftRadius: radius,
    };
  });

  const veilAnimStyle = useAnimatedStyle(() => ({
    opacity: interpolate(progress.value, [0, 1], [0, 1], Extrapolation.CLAMP),
  }));

  return (
    <DrawerGestureContext.Provider value={panGesture}>
      <GestureDetector gesture={panGesture}>
        <View style={[styles.container, { backgroundColor: theme.drawerBg }]}>
          {/* Left Drawer (expands smoothly to screenWidth when isExpanded is true) */}
          <Animated.View style={[styles.drawer, drawerAnimStyle]}>
            {drawerContent}
          </Animated.View>

          {/* Main Pane that slides right with rounded corner card appearance */}
          <Animated.View
            style={[
              styles.mainPane,
              {
                backgroundColor: theme.bg,
                boxShadow: isOpen && !isExpanded ? '-8px 0 28px rgba(0, 0, 0, 0.08)' : undefined,
              },
              mainAnimStyle,
            ]}
          >
            <View style={styles.mainInner}>{children}</View>

            {isOpen && !isExpanded ? (
              <Animated.View style={[styles.veil, veilAnimStyle]}>
                <Pressable
                  style={[
                    StyleSheet.absoluteFill,
                    {
                      backgroundColor: theme.isDark
                        ? 'rgba(0,0,0,0.28)'
                        : 'rgba(255,255,255,0.42)',
                    },
                  ]}
                  onPress={() => onOpenChange(false)}
                />
              </Animated.View>
            ) : null}
          </Animated.View>
        </View>
      </GestureDetector>
    </DrawerGestureContext.Provider>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    overflow: 'hidden',
  },
  drawer: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 0,
  },
  mainPane: {
    flex: 1,
    overflow: 'hidden',
  },
  mainInner: {
    flex: 1,
  },
  veil: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 50,
  },
});
