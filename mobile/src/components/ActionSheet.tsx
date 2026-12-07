import React from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Check } from 'lucide-react-native';
import { useAppTheme } from '../theme/ThemeContext';

export interface SheetOption {
  key: string;
  label: string;
  icon?: React.ReactNode;
  selected?: boolean;
  destructive?: boolean;
  onPress: () => void;
}

interface ActionSheetProps {
  visible: boolean;
  title?: string;
  options: SheetOption[];
  onClose: () => void;
}

export const ActionSheet: React.FC<ActionSheetProps> = ({
  visible,
  title,
  options,
  onClose,
}) => {
  const { theme } = useAppTheme();
  const insets = useSafeAreaInsets();

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <View style={styles.root}>
        <Pressable
          style={[StyleSheet.absoluteFill, { backgroundColor: theme.backdrop }]}
          onPress={onClose}
        />
        <View
          style={[
            styles.sheet,
            {
              backgroundColor: theme.cardBg,
              borderColor: theme.hairline,
              paddingBottom: Math.max(insets.bottom, 16) + 8,
            },
          ]}
        >
          <View style={[styles.handle, { backgroundColor: theme.border }]} />
          {title ? (
            <Text style={[styles.title, { color: theme.textTertiary }]}>{title}</Text>
          ) : null}

          <ScrollView style={styles.list} bounces={false}>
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
                  <Check size={18} color={theme.accentBlue} strokeWidth={2.4} />
                ) : null}
              </Pressable>
            ))}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  root: {
    flex: 1,
    justifyContent: 'flex-end',
  },
  sheet: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingTop: 10,
    maxHeight: '72%',
  },
  handle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    alignSelf: 'center',
    marginBottom: 12,
  },
  title: {
    fontSize: 13,
    fontWeight: '500',
    paddingHorizontal: 22,
    paddingBottom: 8,
  },
  list: {
    paddingHorizontal: 10,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 52,
    paddingHorizontal: 14,
    borderRadius: 14,
    gap: 12,
  },
  iconSlot: {
    width: 22,
    alignItems: 'center',
  },
  label: {
    flex: 1,
    fontSize: 16,
  },
});
