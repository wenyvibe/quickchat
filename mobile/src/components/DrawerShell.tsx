import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
} from 'react';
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
  cancelAnimation,
  Extrapolation,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { useAppTheme } from '../theme/ThemeContext';

// Critically damped springs (zeta ≈ 1.0, overshootClamping: true):
// Smooth acceleration from rest (no teleport jump), readable mid-travel glide,
// silky deceleration without bounce, and continuous handoff of real finger velocity.
const DRAWER_OPEN_SPRING = {
  stiffness: 160,
  damping: 25.5,
  mass: 1,
  overshootClamping: true,
};

const DRAWER_CLOSE_SPRING = {
  stiffness: 195,
  damping: 28,
  mass: 1,
  overshootClamping: true,
};

const DRAWER_EXPAND_SPRING = {
  stiffness: 180,
  damping: 27,
  mass: 1,
  overshootClamping: true,
};

// Momentum projection window (seconds) for deciding open vs close on gesture release.
const MOMENTUM_PROJECTION_SECONDS = 0.16;
const MAX_RELEASE_VELOCITY = 8;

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
  const anchorTranslationX = useSharedValue(0);
  const didUpdate = useSharedValue(false);
  const isOpenRef = useRef(isOpen);
  isOpenRef.current = isOpen;
  const didMountOpenRef = useRef(false);
  const didMountExpandRef = useRef(false);
  const gestureSettledOpenRef = useRef<boolean | null>(null);

  const handleGestureSettle = useCallback(
    (shouldOpen: boolean) => {
      if (shouldOpen !== isOpenRef.current) {
        gestureSettledOpenRef.current = shouldOpen;
      }
      onOpenChange(shouldOpen);
    },
    [onOpenChange],
  );

  useEffect(() => {
    if (!didMountOpenRef.current) {
      didMountOpenRef.current = true;
      return;
    }
    if (isOpen) {
      Keyboard.dismiss();
    }
    if (gestureSettledOpenRef.current === isOpen) {
      gestureSettledOpenRef.current = null;
      return;
    }
    gestureSettledOpenRef.current = null;
    progress.value = withSpring(
      isOpen ? 1 : 0,
      isOpen ? DRAWER_OPEN_SPRING : DRAWER_CLOSE_SPRING,
    );
  }, [isOpen, progress]);

  useEffect(() => {
    if (!didMountExpandRef.current) {
      didMountExpandRef.current = true;
      return;
    }
    expandProgress.value = withSpring(isExpanded ? 1 : 0, DRAWER_EXPAND_SPRING);
  }, [isExpanded, expandProgress]);

  // Directional activation + opposite-direction failure:
  // - Lower 12dp activation offset + generous ±18dp vertical tolerance fits natural thumb arcs
  //   while still letting vertical chat/list scrolls and opposite horizontal scrolls fail cleanly.
  // - Anchoring translationX on the first update removes any initial snap/jump on drag start.
  // - Disabled while expanded to full screen (e.g. sidebar search mode).
  const panConfig = useMemo(
    () => ({
      enabled: gestureEnabled && !isExpanded,
      activeOffsetX: (isOpen ? [-12, 9999] : [-9999, 12]) as [number, number],
      failOffsetX: (isOpen ? [-9999, 10] : [-10, 9999]) as [number, number],
      failOffsetY: [-18, 18] as [number, number],
      onActivate: () => {
        'worklet';
        cancelAnimation(progress);
        startProgress.value = progress.value;
        anchorTranslationX.value = 0;
        didUpdate.value = false;
      },
      onUpdate: (e: { translationX: number; changeX: number }) => {
        'worklet';
        if (!didUpdate.value) {
          didUpdate.value = true;
          anchorTranslationX.value = e.translationX - e.changeX;
        }
        const deltaX = e.translationX - anchorTranslationX.value;
        const next = startProgress.value + deltaX / drawerWidth;
        progress.value = Math.max(0, Math.min(1, next));
      },
      onDeactivate: (e: { velocityX: number; canceled: boolean }) => {
        'worklet';
        if (e.canceled || !didUpdate.value) {
          const target = isOpen ? 1 : 0;
          if (Math.abs(target - progress.value) < 0.001) {
            progress.value = target;
            return;
          }
          progress.value = withSpring(
            target,
            isOpen ? DRAWER_OPEN_SPRING : DRAWER_CLOSE_SPRING,
          );
          return;
        }
        const velocity = Math.max(
          -MAX_RELEASE_VELOCITY,
          Math.min(MAX_RELEASE_VELOCITY, e.velocityX / drawerWidth),
        );
        const projected = progress.value + velocity * MOMENTUM_PROJECTION_SECONDS;
        const shouldOpen = projected > 0.5;
        const target = shouldOpen ? 1 : 0;
        if (Math.abs(target - progress.value) < 0.001) {
          progress.value = target;
        } else {
          const baseSpring = shouldOpen ? DRAWER_OPEN_SPRING : DRAWER_CLOSE_SPRING;
          progress.value = withSpring(target, {
            ...baseSpring,
            velocity,
          });
        }
        runOnJS(handleGestureSettle)(shouldOpen);
      },
    }),
    [
      gestureEnabled,
      isExpanded,
      isOpen,
      drawerWidth,
      handleGestureSettle,
      progress,
      startProgress,
      anchorTranslationX,
      didUpdate,
    ],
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
    opacity:
      interpolate(progress.value, [0, 1], [0, 1], Extrapolation.CLAMP) *
      interpolate(expandProgress.value, [0, 1], [1, 0], Extrapolation.CLAMP),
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

            <Animated.View
              pointerEvents={isOpen && !isExpanded ? 'auto' : 'none'}
              accessibilityElementsHidden={!isOpen || isExpanded}
              importantForAccessibility={
                isOpen && !isExpanded ? 'auto' : 'no-hide-descendants'
              }
              style={[styles.veil, veilAnimStyle]}
            >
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
