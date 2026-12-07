import React, { createContext, useContext, useEffect, useState, type ComponentRef, type RefObject } from 'react';
import {
  Platform,
  Pressable,
  StyleSheet,
  View,
  type PressableProps,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { BlurView, BlurTargetView } from 'expo-blur';
import { LinearGradient } from 'expo-linear-gradient';
import { useAppTheme } from '../theme/ThemeContext';

export type BlurTargetRef = RefObject<ComponentRef<typeof View> | null>;

const BlurTargetContext = createContext<BlurTargetRef | undefined>(undefined);

export const BlurTargetProvider = BlurTargetContext.Provider;

export { BlurTargetView };

export function useBlurTarget(): BlurTargetRef | undefined {
  return useContext(BlurTargetContext);
}

interface GlassSurfaceProps {
  children?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  contentStyle?: StyleProp<ViewStyle>;
  borderRadius?: number;
  intensity?: number;
  strong?: boolean;
  softShadow?: boolean;
  autoHeight?: boolean;
  blurTarget?: BlurTargetRef;
}

/**
 * Translucent frosted-glass container (毛玻璃) tuned for Android (Dimezis BlurView via
 * Android RenderNode) and iOS. Combines live backdrop blur, vertical glass sheen,
 * inner specular rim, hairline outer separation, and soft ambient shadow.
 */
export const GlassSurface: React.FC<GlassSurfaceProps> = ({
  children,
  style,
  contentStyle,
  borderRadius = 22,
  intensity,
  strong = false,
  softShadow = false,
  autoHeight = false,
  blurTarget,
}) => {
  const { theme } = useAppTheme();
  const contextTarget = useBlurTarget();
  const resolvedTarget = blurTarget ?? contextTarget;

  // Ensure Android BlurView binds if BlurTargetView ref attaches on the same commit frame.
  const [, setHydrated] = useState(false);
  useEffect(() => {
    if (Platform.OS === 'android' && resolvedTarget?.current) {
      setHydrated(true);
    }
  }, [resolvedTarget]);

  const blurIntensity = intensity ?? theme.glassIntensity;
  const canUseAndroidBlur = Platform.OS === 'android' && Boolean(resolvedTarget);
  const fillColors: [string, string] = strong
    ? [theme.glassStrongTop, theme.glassStrongBottom]
    : [theme.glassFillTop, theme.glassFillBottom];

  return (
    <View
      style={[
        styles.outer,
        {
          borderRadius,
          borderColor: theme.glassBorderOuter,
          boxShadow: softShadow ? theme.glassShadowSoft : theme.glassShadow,
        },
        style,
      ]}
    >
      <View style={[styles.clip, !autoHeight && styles.flex1, { borderRadius }]}>
        {(Platform.OS === 'ios' || canUseAndroidBlur) && (
          <BlurView
            blurTarget={resolvedTarget}
            blurMethod={Platform.OS === 'android' ? 'dimezisBlurView' : undefined}
            intensity={blurIntensity}
            blurReductionFactor={3}
            tint={theme.glassTint}
            style={[StyleSheet.absoluteFill, { borderRadius }]}
          />
        )}
        <LinearGradient
          colors={fillColors}
          start={{ x: 0.5, y: 0 }}
          end={{ x: 0.5, y: 1 }}
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, { borderRadius }]}
        />
        <View
          pointerEvents="none"
          style={[
            StyleSheet.absoluteFill,
            styles.innerRim,
            {
              borderRadius,
              borderColor: theme.glassBorderInner,
            },
          ]}
        />
        <View style={[!autoHeight && styles.flex1, contentStyle]}>{children}</View>
      </View>
    </View>
  );
};

interface GlassIconButtonProps extends Omit<PressableProps, 'style' | 'children'> {
  size?: number;
  strong?: boolean;
  style?: StyleProp<ViewStyle>;
  children: React.ReactNode;
}

export const GlassIconButton: React.FC<GlassIconButtonProps> = ({
  size = 42,
  strong = false,
  style,
  children,
  disabled,
  ...pressableProps
}) => {
  const radius = size / 2;
  return (
    <Pressable
      {...pressableProps}
      disabled={disabled}
      hitSlop={6}
      style={({ pressed }) => [
        {
          width: size,
          height: size,
          borderRadius: radius,
          opacity: disabled ? 0.45 : pressed ? 0.85 : 1,
          transform: [{ scale: pressed ? 0.94 : 1 }],
        },
        style,
      ]}
    >
      <GlassSurface
        borderRadius={radius}
        strong={strong}
        style={{ width: size, height: size }}
        contentStyle={styles.centerContent}
      >
        {children}
      </GlassSurface>
    </Pressable>
  );
};

const styles = StyleSheet.create({
  outer: {
    borderWidth: StyleSheet.hairlineWidth,
    backgroundColor: 'transparent',
  },
  clip: {
    overflow: 'hidden',
  },
  flex1: {
    flex: 1,
  },
  innerRim: {
    borderWidth: 1,
  },
  centerContent: {
    alignItems: 'center',
    justifyContent: 'center',
  },
});
