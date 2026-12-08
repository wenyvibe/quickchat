import React, { useEffect, useRef, useState, type ComponentRef } from 'react';
import { Keyboard, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useKeyboardInset } from '../hooks/useKeyboardInset';
import { useAppTheme } from '../theme/ThemeContext';

interface RenameModalProps {
  visible: boolean;
  initialTitle: string;
  onClose: () => void;
  onConfirm: (nextTitle: string) => void;
}

/**
 * In-tree rename dialog overlay that tracks the live keyboard inset so the input
 * card always remains cleanly centered above the soft keyboard on Android & iOS.
 */
export const RenameModal: React.FC<RenameModalProps> = ({
  visible,
  initialTitle,
  onClose,
  onConfirm,
}) => {
  const { theme } = useAppTheme();
  const insets = useSafeAreaInsets();
  const { keyboardHeight } = useKeyboardInset();
  const inputRef = useRef<ComponentRef<typeof TextInput>>(null);
  const [draft, setDraft] = useState(initialTitle);

  useEffect(() => {
    if (!visible) return;
    setDraft(initialTitle);
    const timer = setTimeout(() => {
      inputRef.current?.focus();
    }, 60);
    return () => clearTimeout(timer);
  }, [visible, initialTitle]);

  if (!visible) return null;

  const handleClose = () => {
    Keyboard.dismiss();
    onClose();
  };

  const handleConfirm = () => {
    const trimmed = draft.trim();
    if (!trimmed) return;
    Keyboard.dismiss();
    onConfirm(trimmed);
    onClose();
  };

  return (
    <View style={styles.overlay}>
      <Pressable
        style={[StyleSheet.absoluteFill, { backgroundColor: theme.backdrop }]}
        onPress={handleClose}
      />
      <View
        pointerEvents="box-none"
        style={[
          styles.root,
          {
            paddingTop: insets.top + 16,
            paddingBottom: Math.max(keyboardHeight, insets.bottom) + 16,
          },
        ]}
      >
        <View style={[styles.dialog, { backgroundColor: theme.cardBg }]}>
          <Text style={[styles.title, { color: theme.textHeading }]}>重命名</Text>
          <TextInput
            ref={inputRef}
            value={draft}
            onChangeText={setDraft}
            maxLength={100}
            returnKeyType="done"
            onSubmitEditing={handleConfirm}
            style={[
              styles.input,
              { backgroundColor: theme.inputBg, color: theme.textPrimary },
            ]}
          />
          <View style={styles.actions}>
            <Pressable onPress={handleClose} style={styles.btn}>
              <Text style={[styles.btnText, { color: theme.textTertiary }]}>取消</Text>
            </Pressable>
            <Pressable
              onPress={handleConfirm}
              style={[styles.btn, { backgroundColor: theme.primaryButtonBg }]}
            >
              <Text style={[styles.btnText, { color: theme.primaryButtonText }]}>确定</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  overlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 95,
  },
  root: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 28,
  },
  dialog: {
    width: '100%',
    borderRadius: 20,
    padding: 20,
    gap: 14,
  },
  title: {
    fontSize: 16.5,
    fontWeight: '600',
  },
  input: {
    height: 44,
    borderRadius: 12,
    paddingHorizontal: 13,
    fontSize: 15.5,
  },
  actions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: 10,
  },
  btn: {
    paddingHorizontal: 16,
    height: 38,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnText: {
    fontSize: 14.5,
    fontWeight: '600',
  },
});
