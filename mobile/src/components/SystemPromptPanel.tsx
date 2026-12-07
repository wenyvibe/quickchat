import React, { useEffect, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { X } from 'lucide-react-native';
import { useAppTheme } from '../theme/ThemeContext';
import type { SystemPrompt, UUID } from '../types';
import { DropdownPanel } from './DropdownPanel';

interface SystemPromptPanelProps {
  visible: boolean;
  currentPrompt: string | null;
  presets: SystemPrompt[];
  onClose: () => void;
  onApply: (prompt: string | null) => void;
  onSavePreset: (title: string, content: string) => void;
  onDeletePreset: (id: UUID) => void;
}

/**
 * Anchored frosted-glass System Prompt panel expanding directly beneath the top bar.
 */
export const SystemPromptPanel: React.FC<SystemPromptPanelProps> = ({
  visible,
  currentPrompt,
  presets,
  onClose,
  onApply,
  onSavePreset,
  onDeletePreset,
}) => {
  const { theme } = useAppTheme();
  const insets = useSafeAreaInsets();
  const [draft, setDraft] = useState(currentPrompt ?? '');
  const [presetTitle, setPresetTitle] = useState('');

  useEffect(() => {
    if (visible) {
      setDraft(currentPrompt ?? '');
      setPresetTitle('');
    }
  }, [visible, currentPrompt]);

  const handleApply = () => {
    onApply(draft.trim() || null);
    onClose();
  };

  const handleSavePreset = () => {
    const content = draft.trim();
    if (!content) return;
    const title = presetTitle.trim() || `预设 ${presets.length + 1}`;
    onSavePreset(title, content);
    setPresetTitle('');
  };

  return (
    <DropdownPanel
      visible={visible}
      onClose={onClose}
      maxHeight={460}
      borderRadius={20}
      anchorStyle={{
        top: insets.top + 56,
        left: 14,
        right: 14,
      }}
    >
      <View style={styles.body}>
        {/* Top row: single title + close button */}
        <View style={styles.header}>
          <Text style={[styles.title, { color: theme.textHeading }]}>系统提示词</Text>
          <Pressable onPress={onClose} hitSlop={8}>
            <X size={18} color={theme.textTertiary} strokeWidth={2} />
          </Pressable>
        </View>

        {/* Presets chips if any */}
        {presets.length > 0 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.chipsRow}
          >
            {presets.map((p) => (
              <View
                key={p.id}
                style={[styles.chip, { backgroundColor: theme.pillMutedBg }]}
              >
                <Pressable onPress={() => setDraft(p.content)} style={styles.chipTap}>
                  <Text numberOfLines={1} style={[styles.chipText, { color: theme.textPrimary }]}>
                    {p.title}
                  </Text>
                </Pressable>
                <Pressable onPress={() => onDeletePreset(p.id)} hitSlop={6}>
                  <X size={13} color={theme.textTertiary} strokeWidth={2.2} />
                </Pressable>
              </View>
            ))}
          </ScrollView>
        ) : null}

        {/* Prompt input */}
        <TextInput
          value={draft}
          onChangeText={setDraft}
          multiline
          placeholder="输入系统提示词"
          placeholderTextColor={theme.textPlaceholder}
          textAlignVertical="top"
          style={[
            styles.textarea,
            { backgroundColor: theme.inputBg, color: theme.textPrimary },
          ]}
        />

        {/* Save preset row */}
        <View style={styles.presetRow}>
          <TextInput
            value={presetTitle}
            onChangeText={setPresetTitle}
            placeholder="预设名称"
            placeholderTextColor={theme.textPlaceholder}
            style={[
              styles.presetInput,
              { backgroundColor: theme.inputBg, color: theme.textPrimary },
            ]}
          />
          <Pressable
            onPress={handleSavePreset}
            disabled={!draft.trim()}
            style={({ pressed }) => [
              styles.smallBtn,
              {
                backgroundColor: theme.pillMutedBg,
                opacity: !draft.trim() ? 0.45 : pressed ? 0.7 : 1,
              },
            ]}
          >
            <Text style={[styles.smallBtnText, { color: theme.textPrimary }]}>存预设</Text>
          </Pressable>
        </View>

        {/* Bottom action buttons */}
        <View style={styles.footer}>
          {currentPrompt ? (
            <Pressable
              onPress={() => {
                onApply(null);
                onClose();
              }}
              style={styles.textBtn}
            >
              <Text style={[styles.btnLabel, { color: theme.danger }]}>清除</Text>
            </Pressable>
          ) : (
            <View />
          )}

          <View style={styles.footerRight}>
            <Pressable onPress={onClose} style={styles.textBtn}>
              <Text style={[styles.btnLabel, { color: theme.textTertiary }]}>取消</Text>
            </Pressable>
            <Pressable
              onPress={handleApply}
              style={[styles.primaryBtn, { backgroundColor: theme.primaryButtonBg }]}
            >
              <Text style={[styles.btnLabel, { color: theme.primaryButtonText }]}>应用</Text>
            </Pressable>
          </View>
        </View>
      </View>
    </DropdownPanel>
  );
};

const styles = StyleSheet.create({
  body: {
    padding: 14,
    gap: 10,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 2,
  },
  title: {
    fontSize: 15.5,
    fontWeight: '600',
  },
  chipsRow: {
    gap: 7,
    paddingVertical: 2,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 30,
    borderRadius: 15,
    paddingLeft: 11,
    paddingRight: 8,
    gap: 6,
    maxWidth: 180,
  },
  chipTap: {
    flexShrink: 1,
  },
  chipText: {
    fontSize: 13,
    fontWeight: '500',
  },
  textarea: {
    minHeight: 112,
    maxHeight: 170,
    borderRadius: 13,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 14.5,
    lineHeight: 21,
  },
  presetRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  presetInput: {
    flex: 1,
    height: 38,
    borderRadius: 11,
    paddingHorizontal: 11,
    fontSize: 14,
  },
  smallBtn: {
    height: 38,
    paddingHorizontal: 13,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  smallBtnText: {
    fontSize: 13.5,
    fontWeight: '500',
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: 2,
  },
  footerRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  textBtn: {
    height: 36,
    paddingHorizontal: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryBtn: {
    height: 36,
    paddingHorizontal: 16,
    borderRadius: 11,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnLabel: {
    fontSize: 14.5,
    fontWeight: '600',
  },
});
