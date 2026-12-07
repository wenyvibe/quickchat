import React from 'react';
import { StyleSheet, type StyleProp, type ViewStyle } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useAppTheme } from '../theme/ThemeContext';

interface EdgeScrimProps {
  position: 'top' | 'bottom' | 'drawerBottom';
  height: number;
  style?: StyleProp<ViewStyle>;
}

/**
 * Soft vertical gradient fog behind floating glass bars so scrolling prose fades
 * smoothly as it passes behind translucent frosted-glass pills.
 */
export const EdgeScrim: React.FC<EdgeScrimProps> = ({ position, height, style }) => {
  const { theme } = useAppTheme();
  const colors =
    position === 'top'
      ? theme.scrimTop
      : position === 'drawerBottom'
        ? theme.drawerScrimBottom
        : theme.scrimBottom;

  return (
    <LinearGradient
      colors={[...colors]}
      locations={[0, 0.55, 1]}
      pointerEvents="none"
      style={[
        styles.base,
        position === 'top' ? styles.top : styles.bottom,
        { height },
        style,
      ]}
    />
  );
};

const styles = StyleSheet.create({
  base: {
    position: 'absolute',
    left: 0,
    right: 0,
  },
  top: {
    top: 0,
  },
  bottom: {
    bottom: 0,
  },
});
