import React, { useEffect } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type ViewStyle,
} from 'react-native';
import Animated, {
  useAnimatedStyle,
  useSharedValue,
  withSpring,
} from 'react-native-reanimated';
import { Check } from 'lucide-react-native';
import { useAppTheme } from '../theme/ThemeContext';
import { GlassSurface } from './GlassSurface';

export interface DropdownOption {
  key: string;
  label: string;
  icon?: React.ReactNode;
  selected?: boolean;
  destructive?: boolean;
  onPress: () => void;
}

interface DropdownPanelProps {
  visible: boolean;
  anchorStyle: ViewStyle;
  onClose: () => void;
  children: React.ReactNode;
  maxHeight?: number;
  borderRadius?: number;
  fromBottom?: boolean;
}

/**
 * In-tree anchored frosted-glass popover panel expanding directly underneath a top-bar
 * control (or above a bottom control). Rendering in-tree preserves live Android
 * BlurTargetView frosted glass blur directly over the chat canvas.
 */
export const DropdownPanel: React.FC<DropdownPanelProps> = ({
  visible,
  anchorStyle,
  onClose,
  children,
  maxHeight = 360,
  borderRadius = 18,
  fromBottom = false,
}) => {
  const progress = useSharedValue(0);

  useEffect(() => {
    if (visible) {
      progress.value = 0;
      progress.value = withSpring(1, { damping: 24, stiffness: 320, mass: 0.7 });
    }
  }, [visible, progress]);

  const animStyle = useAnimatedStyle(() => ({
    opacity: progress.value,
    transform: [
      { translateY: (1 - progress.value) * (fromBottom ? 8 : -8) },
      { scale: 0.96 + progress.value * 0.04 },
    ],
  }));

  if (!visible) return null;

  return (
    <View style={styles.root} pointerEvents="box-none">
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
      <Animated.View
        style={[
          styles.panelWrap,
          anchorStyle,
          { maxHeight },
          animStyle,
        ]}
      >
        <GlassSurface
          borderRadius={borderRadius}
          strong
          autoHeight
          style={styles.glassOuter}
          contentStyle={styles.glassInner}
        >
          {children}
        </GlassSurface>
      </Animated.View>
    </View>
  );
};

interface DropdownOptionListProps {
  options: DropdownOption[];
  onClose: () => void;
  maxHeight?: number;
}

export const DropdownOptionList: React.FC<DropdownOptionListProps> = ({
  options,
  onClose,
  maxHeight = 320,
}) => {
  const { theme } = useAppTheme();

  return (
    <ScrollView
      style={{ maxHeight }}
      bounces={false}
      showsVerticalScrollIndicator={false}
      contentContainerStyle={styles.listContent}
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
            style={[
              styles.label,
              {
                color: opt.destructive ? theme.danger : theme.textPrimary,
                fontWeight: opt.selected ? '600' : '400',
              },
            ]}
          >
            {opt.label}
          </Text>
          {opt.selected ? (
            <Check size={16} color={theme.accentBlue} strokeWidth={2.5} />
          ) : null}
        </Pressable>
      ))}
    </ScrollView>
  );
};

const styles = StyleSheet.create({
  root: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 80,
  },
  panelWrap: {
    position: 'absolute',
  },
  glassOuter: {
    width: '100%',
  },
  glassInner: {
    flex: 0,
  },
  listContent: {
    paddingVertical: 5,
    paddingHorizontal: 6,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 44,
    paddingHorizontal: 12,
    borderRadius: 12,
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
