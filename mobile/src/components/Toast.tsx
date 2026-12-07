import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAppTheme } from '../theme/ThemeContext';

export interface ToastMessage {
  id: number;
  text: string;
  kind?: 'info' | 'error' | 'success';
}

export const Toast: React.FC<{ toast: ToastMessage | null }> = ({ toast }) => {
  const { theme } = useAppTheme();
  const insets = useSafeAreaInsets();

  if (!toast) return null;

  const textColor =
    toast.kind === 'error'
      ? theme.danger
      : toast.kind === 'success'
        ? theme.success
        : theme.textPrimary;

  return (
    <View
      pointerEvents="none"
      style={[styles.wrap, { top: insets.top + 60 }]}
    >
      <View
        style={[
          styles.pill,
          {
            backgroundColor: theme.cardBg,
            borderColor: theme.glassBorderOuter,
            boxShadow: theme.glassShadow,
          },
        ]}
      >
        <Text numberOfLines={2} style={[styles.text, { color: textColor }]}>
          {toast.text}
        </Text>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: 24,
    right: 24,
    zIndex: 100,
    alignItems: 'center',
  },
  pill: {
    paddingHorizontal: 16,
    paddingVertical: 9,
    borderRadius: 20,
    borderWidth: StyleSheet.hairlineWidth,
    maxWidth: '92%',
  },
  text: {
    fontSize: 13.5,
    fontWeight: '500',
    textAlign: 'center',
  },
});
