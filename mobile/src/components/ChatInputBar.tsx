import React, { useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import { ArrowUp, FileText, Plus, Square, X } from 'lucide-react-native';
import { useAppTheme } from '../theme/ThemeContext';
import type { FileAttachment, SkillMeta } from '../types';
import { serializeAttachments } from '../services/attachments';
import { EdgeScrim } from './EdgeScrim';
import { GlassSurface } from './GlassSurface';

export interface PendingImageItem {
  previewUri: string;
  remoteUrl: string;
}

interface ChatInputBarProps {
  skills: SkillMeta[];
  isSending: boolean;
  isUploading: boolean;
  pendingImages: PendingImageItem[];
  pendingFiles: FileAttachment[];
  onRemoveImage: (index: number) => void;
  onRemoveFile: (id: string) => void;
  onOpenAttachSheet: () => void;
  onSend: (finalContent: string) => void;
  onStop: () => void;
}

/**
 * Floating translucent frosted-glass bottom composer matching reference Image 2.
 */
export const ChatInputBar: React.FC<ChatInputBarProps> = ({
  skills,
  isSending,
  isUploading,
  pendingImages,
  pendingFiles,
  onRemoveImage,
  onRemoveFile,
  onOpenAttachSheet,
  onSend,
  onStop,
}) => {
  const { theme } = useAppTheme();
  const insets = useSafeAreaInsets();
  const [text, setText] = useState('');

  // Slash /skill command completion when typing a leading /command
  const slashCandidates = useMemo(() => {
    const match = text.match(/^\/([a-zA-Z0-9_-]*)$/);
    if (!match) return [];
    const q = match[1].toLowerCase();
    return skills
      .filter((s) => s.id.toLowerCase().includes(q) || s.name.toLowerCase().includes(q))
      .slice(0, 6);
  }, [text, skills]);

  const hasContent =
    text.trim().length > 0 || pendingImages.length > 0 || pendingFiles.length > 0;
  const canSend = hasContent && !isSending && !isUploading;

  const handleSend = () => {
    if (!canSend) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
    const trimmed = text.trim();
    let finalContent = trimmed;
    if (pendingImages.length > 0) {
      const imgs = pendingImages.map((img) => `![image](${img.remoteUrl})`).join('\n\n');
      finalContent = trimmed ? `${trimmed}\n\n${imgs}` : imgs;
    }
    if (pendingFiles.length > 0) {
      finalContent += serializeAttachments(pendingFiles);
    }
    setText('');
    onSend(finalContent);
  };

  return (
    <View style={styles.root} pointerEvents="box-none">
      <EdgeScrim position="bottom" height={insets.bottom + 94} />

      <View
        style={[
          styles.inner,
          { paddingBottom: Math.max(insets.bottom, 10) + 8 },
        ]}
      >
        {/* Slash command popup */}
        {slashCandidates.length > 0 ? (
          <GlassSurface
            borderRadius={18}
            strong
            autoHeight
            style={styles.slashPopup}
            contentStyle={styles.slashContent}
          >
            {slashCandidates.map((skill, idx) => (
              <Pressable
                key={skill.id}
                onPress={() => setText(`/${skill.id} `)}
                style={({ pressed }) => [
                  styles.slashRow,
                  idx < slashCandidates.length - 1 && {
                    borderBottomWidth: StyleSheet.hairlineWidth,
                    borderBottomColor: theme.hairline,
                  },
                  pressed && { backgroundColor: theme.pillMutedBg },
                ]}
              >
                <Text style={[styles.slashCmd, { color: theme.accentBlue }]}>/{skill.id}</Text>
                <Text
                  numberOfLines={1}
                  style={[styles.slashName, { color: theme.textPrimary }]}
                >
                  {skill.name}
                </Text>
              </Pressable>
            ))}
          </GlassSurface>
        ) : null}

        {/* Attached image / file chips above input bar */}
        {(pendingImages.length > 0 || pendingFiles.length > 0) ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.previewStrip}
          >
            {pendingImages.map((img, idx) => (
              <View key={`${img.previewUri}-${idx}`} style={styles.thumbWrap}>
                <Image
                  source={{ uri: img.previewUri }}
                  style={[styles.thumb, { borderColor: theme.border }]}
                />
                <Pressable
                  onPress={() => onRemoveImage(idx)}
                  hitSlop={6}
                  style={[styles.removeDot, { backgroundColor: theme.primaryButtonBg }]}
                >
                  <X size={11} color={theme.primaryButtonText} strokeWidth={2.5} />
                </Pressable>
              </View>
            ))}
            {pendingFiles.map((file) => (
              <View
                key={file.id}
                style={[
                  styles.fileChip,
                  { backgroundColor: theme.cardBg, borderColor: theme.border },
                ]}
              >
                <FileText size={14} color={theme.textSecondary} strokeWidth={1.8} />
                <Text numberOfLines={1} style={[styles.fileName, { color: theme.textPrimary }]}>
                  {file.name}
                </Text>
                <Pressable onPress={() => onRemoveFile(file.id)} hitSlop={6}>
                  <X size={13} color={theme.textTertiary} strokeWidth={2.2} />
                </Pressable>
              </View>
            ))}
          </ScrollView>
        ) : null}

        {/* Floating glass composer capsule */}
        <GlassSurface
          borderRadius={28}
          strong
          autoHeight
          style={styles.pill}
          contentStyle={styles.pillContent}
        >
          <Pressable
            onPress={onOpenAttachSheet}
            disabled={isUploading || isSending}
            hitSlop={6}
            accessibilityLabel="添加附件"
            style={({ pressed }) => [
              styles.sideCircle,
              {
                opacity: isUploading || isSending ? 0.45 : pressed ? 0.65 : 1,
                backgroundColor: theme.isDark
                  ? 'rgba(255,255,255,0.06)'
                  : 'rgba(0,0,0,0.035)',
              },
            ]}
          >
            {isUploading ? (
              <ActivityIndicator size="small" color={theme.textSecondary} />
            ) : (
              <Plus size={20} color={theme.iconPrimary} strokeWidth={2} />
            )}
          </Pressable>

          <TextInput
            value={text}
            onChangeText={setText}
            placeholder="尽管问，带图也行"
            placeholderTextColor={theme.textPlaceholder}
            multiline
            maxLength={32000}
            style={[styles.input, { color: theme.textPrimary }]}
            textAlignVertical="center"
            returnKeyType="default"
          />

          {isSending ? (
            <Pressable
              onPress={() => {
                Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
                onStop();
              }}
              hitSlop={6}
              accessibilityLabel="停止生成"
              style={({ pressed }) => [
                styles.sideCircle,
                {
                  backgroundColor: theme.primaryButtonBg,
                  opacity: pressed ? 0.8 : 1,
                },
              ]}
            >
              <Square
                size={13}
                color={theme.primaryButtonText}
                fill={theme.primaryButtonText}
              />
            </Pressable>
          ) : (
            <Pressable
              onPress={handleSend}
              disabled={!canSend}
              hitSlop={6}
              accessibilityLabel="发送"
              style={({ pressed }) => [
                styles.sideCircle,
                {
                  backgroundColor: canSend
                    ? theme.primaryButtonBg
                    : theme.isDark
                      ? 'rgba(255,255,255,0.06)'
                      : 'rgba(0,0,0,0.04)',
                  opacity: pressed ? 0.8 : 1,
                },
              ]}
            >
              <ArrowUp
                size={19}
                color={canSend ? theme.primaryButtonText : theme.iconMuted}
                strokeWidth={2.3}
              />
            </Pressable>
          )}
        </GlassSurface>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  root: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 20,
  },
  inner: {
    paddingHorizontal: 14,
    paddingTop: 4,
    gap: 8,
  },
  slashPopup: {
    marginHorizontal: 2,
  },
  slashContent: {
    paddingVertical: 4,
    paddingHorizontal: 6,
  },
  slashRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    height: 42,
    gap: 10,
    borderRadius: 10,
  },
  slashCmd: {
    fontSize: 14,
    fontWeight: '600',
  },
  slashName: {
    flex: 1,
    fontSize: 14.5,
  },
  previewStrip: {
    gap: 8,
    paddingHorizontal: 2,
    paddingTop: 4,
  },
  thumbWrap: {
    position: 'relative',
  },
  thumb: {
    width: 56,
    height: 56,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  removeDot: {
    position: 'absolute',
    top: -4,
    right: -4,
    width: 18,
    height: 18,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fileChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 38,
    paddingHorizontal: 10,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    alignSelf: 'flex-end',
    maxWidth: 180,
  },
  fileName: {
    fontSize: 13,
    flexShrink: 1,
  },
  pill: {
    minHeight: 54,
  },
  pillContent: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    paddingHorizontal: 8,
    paddingVertical: 7,
    gap: 8,
  },
  sideCircle: {
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  input: {
    flex: 1,
    fontSize: 16,
    lineHeight: 22,
    maxHeight: 120,
    paddingVertical: 7,
    paddingHorizontal: 2,
  },
});
