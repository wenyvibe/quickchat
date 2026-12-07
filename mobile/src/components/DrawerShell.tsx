import React, { useEffect } from 'react';
import {
  Dimensions,
  Keyboard,
  Pressable,
  StyleSheet,
  View,
} from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated, {
  Extrapolation,
  interpolate,
  runOnJS,
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { useAppTheme } from '../theme/ThemeContext';

const SCREEN_WIDTH = Dimensions.get('window').width;
const DRAWER_WIDTH = Math.min(Math.round(SCREEN_WIDTH * 0.84), 340);

const SPRING_CONFIG = {
  damping: 26,
  stiffness: 260,
  mass: 0.85,
};

interface DrawerShellProps {
  isOpen: boolean;
  onOpenChange: (open: boolean) => void;
  gestureEnabled?: boolean;
  drawerContent: React.ReactNode;
  children: React.ReactNode;
}

/**
 * Full-screen swipeable sliding drawer matching reference Image 1:
 * Swiping right anywhere on the main screen smoothly pulls open the sidebar;
 * swiping left or tapping the exposed rounded right edge closes it.
 */
export const DrawerShell: React.FC<DrawerShellProps> = ({
  isOpen,
  onOpenChange,
  gestureEnabled = true,
  drawerContent,
  children,
}) => {
  const { theme } = useAppTheme();
  const progress = useSharedValue(isOpen ? 1 : 0);
  const startProgress = useSharedValue(0);

  useEffect(() => {
    if (isOpen) {
      Keyboard.dismiss();
    }
    progress.value = withSpring(isOpen ? 1 : 0, SPRING_CONFIG);
  }, [isOpen, progress]);

  // Directional activation: when closed, only rightward swipes activate so leftward horizontal
  // scrolls (code blocks, tables) stay unaffected; when open, leftward swipes close the drawer.
  const panGesture = Gesture.Pan()
    .enabled(gestureEnabled)
    .activeOffsetX(isOpen ? [-16, 9999] : [-9999, 16])
    .failOffsetY([-14, 14])
    .onStart(() => {
      startProgress.value = progress.value;
    })
    .onUpdate((e) => {
      const next = startProgress.value + e.translationX / DRAWER_WIDTH;
      progress.value = Math.max(0, Math.min(1, next));
    })
    .onEnd((e) => {
      const shouldOpen =
        e.velocityX > 420 || (e.velocityX > -420 && progress.value > 0.34);
      progress.value = withSpring(shouldOpen ? 1 : 0, SPRING_CONFIG);
      runOnJS(onOpenChange)(shouldOpen);
    });

  const drawerAnimStyle = useAnimatedStyle(() => ({
    transform: [
      {
        translateX: interpolate(progress.value, [0, 1], [-28, 0], Extrapolation.CLAMP),
      },
    ],
    opacity: interpolate(progress.value, [0, 0.2, 1], [0.75, 1, 1], Extrapolation.CLAMP),
  }));

  const mainAnimStyle = useAnimatedStyle(() => {
    const radius = interpolate(progress.value, [0, 1], [0, 28], Extrapolation.CLAMP);
    return {
      transform: [
        {
          translateX: interpolate(progress.value, [0, 1], [0, DRAWER_WIDTH], Extrapolation.CLAMP),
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
    <GestureDetector gesture={panGesture}>
      <View style={[styles.container, { backgroundColor: theme.drawerBg }]}>
        {/* Left Drawer */}
        <Animated.View style={[styles.drawer, { width: DRAWER_WIDTH }, drawerAnimStyle]}>
          {drawerContent}
        </Animated.View>

        {/* Main Pane that slides right with rounded corner card appearance */}
        <Animated.View
          style={[
            styles.mainPane,
            {
              backgroundColor: theme.bg,
              boxShadow: isOpen ? '-8px 0 28px rgba(0, 0, 0, 0.08)' : undefined,
            },
            mainAnimStyle,
          ]}
        >
          <View style={styles.mainInner}>{children}</View>

          {isOpen ? (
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
