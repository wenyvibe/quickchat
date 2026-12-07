import React, { useEffect, useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useAppTheme } from '../theme/ThemeContext';

interface RenameModalProps {
  visible: boolean;
  initialTitle: string;
  onClose: () => void;
  onConfirm: (nextTitle: string) => void;
}

export const RenameModal: React.FC<RenameModalProps> = ({
  visible,
  initialTitle,
  onClose,
  onConfirm,
}) => {
  const { theme } = useAppTheme();
  const [draft, setDraft] = useState(initialTitle);

  useEffect(() => {
    if (visible) setDraft(initialTitle);
  }, [visible, initialTitle]);

  const handleConfirm = () => {
    const trimmed = draft.trim();
    if (!trimmed) return;
    onConfirm(trimmed);
    onClose();
  };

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
        <View style={[styles.dialog, { backgroundColor: theme.cardBg }]}>
          <Text style={[styles.title, { color: theme.textHeading }]}>重命名</Text>
          <TextInput
            value={draft}
            onChangeText={setDraft}
            autoFocus
            maxLength={100}
            returnKeyType="done"
            onSubmitEditing={handleConfirm}
            style={[
              styles.input,
              { backgroundColor: theme.inputBg, color: theme.textPrimary },
            ]}
          />
          <View style={styles.actions}>
            <Pressable onPress={onClose} style={styles.btn}>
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
    </Modal>
  );
};

const styles = StyleSheet.create({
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
