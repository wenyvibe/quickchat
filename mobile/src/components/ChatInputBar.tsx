import React, { useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import {
  ActivityIndicator,
  Image,
  Keyboard,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import { ArrowUp, FileText, Plus, Square, X } from 'lucide-react-native';
import { useKeyboardInset } from '../hooks/useKeyboardInset';
import { useAppTheme } from '../theme/ThemeContext';
import type { FileAttachment, SkillMeta } from '../types';
import { serializeAttachments } from '../services/attachments';
import { mergeRestoredText } from '../utils/composerDraft';
import { EdgeScrim } from './EdgeScrim';
import { GlassSurface } from './GlassSurface';
import { HorizontalScrollArea } from './HorizontalScrollArea';

export interface PendingImageItem {
  previewUri: string;
  remoteUrl: string;
}

export type ComposerHeightChangeReason = 'chrome' | 'typing';

interface ChatInputBarProps {
  skills: SkillMeta[];
  isSending: boolean;
  isUploading: boolean;
  pendingImages: PendingImageItem[];
  pendingFiles: FileAttachment[];
  onRemoveImage: (index: number) => void;
  onRemoveFile: (id: string) => void;
  onOpenAttachSheet: () => void;
  onSend: (finalContent: string, rawText: string) => void;
  onStop: () => void;
  onHeightChange?: (height: number, reason: ComposerHeightChangeReason) => void;
  /** 发送失败撤回后回填的文本（id 变化时回填一次；图片 / 附件由父级恢复到 pending 列表） */
  restoreDraft?: { id: number; text: string } | null;
}

/**
 * Floating translucent frosted-glass bottom composer:
 * - Resting: compact single-row glass capsule with side attach & send buttons.
 * - Active input (focused, typing, or with attachments): expanded two-row glass card
 *   with full-width text area on top and attach / send buttons neatly below.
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
  onHeightChange,
  restoreDraft,
}) => {
  const { theme } = useAppTheme();
  const insets = useSafeAreaInsets();
  const { isKeyboardVisible } = useKeyboardInset();
  const inputRef = useRef<ComponentRef<typeof TextInput>>(null);
  const prevKeyboardVisibleRef = useRef(isKeyboardVisible);
  const lastHeightRef = useRef(0);
  const lastChromeSigRef = useRef('');
  const pendingChromeLayoutRef = useRef(true);

  const [text, setText] = useState('');
  const [isFocused, setIsFocused] = useState(false);
  const [measuredHeight, setMeasuredHeight] = useState(0);
  const [appliedRestoreId, setAppliedRestoreId] = useState<number | null>(null);

  // 发送失败撤回：把原文本回填输入框（渲染期按 id 调整状态，不在 effect 中 setState）
  if (restoreDraft && restoreDraft.id !== appliedRestoreId) {
    setAppliedRestoreId(restoreDraft.id);
    setText((prev) => mergeRestoredText(restoreDraft.text, prev));
  }

  // Blur TextInput when the system soft keyboard is dismissed (e.g. Android back/hide key)
  // so an empty composer collapses cleanly and tapping it again always re-opens the IME.
  useEffect(() => {
    if (prevKeyboardVisibleRef.current && !isKeyboardVisible && isFocused) {
      inputRef.current?.blur();
      setIsFocused(false);
    }
    prevKeyboardVisibleRef.current = isKeyboardVisible;
  }, [isKeyboardVisible, isFocused]);

  // Slash /skill command completion when typing a leading /command
  const slashCandidates = useMemo(() => {
    const match = text.match(/^\/([a-zA-Z0-9_-]*)$/);
    if (!match) return [];
    const q = match[1].toLowerCase();
    return skills
      .filter((s) => s.id.toLowerCase().includes(q) || s.name.toLowerCase().includes(q))
      .slice(0, 6);
  }, [text, skills]);

  const hasAttachments = pendingImages.length > 0 || pendingFiles.length > 0;
  const hasContent = text.trim().length > 0 || hasAttachments;
  const canSend = hasContent && !isSending && !isUploading;
  const isExpanded = isFocused || text.length > 0 || hasAttachments;

  const bottomPadding = isKeyboardVisible ? 10 : Math.max(insets.bottom, 10) + 8;
  const chromeSig = `${isExpanded ? 1 : 0}:${isKeyboardVisible ? 1 : 0}:${hasAttachments ? 1 : 0}:${Math.round(bottomPadding)}`;
  if (lastChromeSigRef.current !== chromeSig) {
    lastChromeSigRef.current = chromeSig;
    pendingChromeLayoutRef.current = true;
  }

  useEffect(() => {
    const timer = setTimeout(() => {
      pendingChromeLayoutRef.current = false;
    }, 180);
    return () => clearTimeout(timer);
  }, [chromeSig]);

  const baseScrimHeight = isKeyboardVisible
    ? isExpanded
      ? 124
      : 88
    : insets.bottom + (isExpanded ? 132 : 94);
  const scrimHeight = Math.max(baseScrimHeight, measuredHeight + 14);

  const handleChangeText = (next: string) => {
    if (isExpanded) {
      pendingChromeLayoutRef.current = false;
    }
    setText(next);
  };

  const handleLayout = (e: LayoutChangeEvent) => {
    const h = Math.round(e.nativeEvent.layout.height);
    if (h > 0 && h !== lastHeightRef.current) {
      const reason: ComposerHeightChangeReason = pendingChromeLayoutRef.current
        ? 'chrome'
        : 'typing';
      pendingChromeLayoutRef.current = false;
      lastHeightRef.current = h;
      setMeasuredHeight(h);
      onHeightChange?.(h, reason);
    }
  };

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
    // 发送后收起输入法
    inputRef.current?.blur();
    Keyboard.dismiss();
    onSend(finalContent, trimmed);
  };

  const mutedCircleBg = theme.isDark ? 'rgba(255,255,255,0.07)' : 'rgba(0,0,0,0.04)';

  return (
    <View style={styles.root} pointerEvents="box-none">
      <EdgeScrim position="bottom" height={scrimHeight} />

      {/* Slash command popup floats above the measured composer area */}
      {slashCandidates.length > 0 ? (
        <View style={styles.slashWrap} pointerEvents="box-none">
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
                onPress={() => handleChangeText(`/${skill.id} `)}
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
        </View>
      ) : null}

      <View
        onLayout={handleLayout}
        pointerEvents="box-none"
        style={[
          styles.inner,
          { paddingBottom: bottomPadding },
        ]}
      >
        {/* Attached image / file chips above input bar */}
        {hasAttachments ? (
          <HorizontalScrollArea contentContainerStyle={styles.previewStrip}>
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
          </HorizontalScrollArea>
        ) : null}

        {/* Floating glass composer — single stable TextInput slot across collapsed & expanded states */}
        <GlassSurface
          borderRadius={isExpanded ? 24 : 28}
          strong
          autoHeight
          style={styles.pill}
          contentStyle={isExpanded ? styles.pillContentExpanded : styles.pillContentCollapsed}
        >
          <Pressable
            onPress={() => inputRef.current?.focus()}
            style={isExpanded ? styles.inputWrapExpanded : styles.inputWrapCollapsed}
          >
            <TextInput
              ref={inputRef}
              value={text}
              onChangeText={handleChangeText}
              onFocus={() => setIsFocused(true)}
              onBlur={() => setIsFocused(false)}
              placeholder="尽管问，带图也行"
              placeholderTextColor={theme.textPlaceholder}
              multiline
              maxLength={32000}
              style={[
                styles.input,
                isExpanded ? styles.inputExpanded : styles.inputCollapsed,
                { color: theme.textPrimary },
              ]}
              textAlignVertical={isExpanded ? 'top' : 'center'}
              returnKeyType="default"
            />
          </Pressable>

          <View
            pointerEvents="box-none"
            style={isExpanded ? styles.actionsRowExpanded : styles.actionsOverlayCollapsed}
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
                  backgroundColor: mutedCircleBg,
                },
              ]}
            >
              {isUploading ? (
                <ActivityIndicator size="small" color={theme.textSecondary} />
              ) : (
                <Plus size={20} color={theme.iconPrimary} strokeWidth={2} />
              )}
            </Pressable>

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
                    backgroundColor: canSend ? theme.primaryButtonBg : mutedCircleBg,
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
          </View>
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
  slashWrap: {
    paddingHorizontal: 14,
    marginBottom: 4,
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
    paddingHorizontal: 6,
    paddingTop: 5,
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
  pillContentCollapsed: {
    position: 'relative',
    justifyContent: 'center',
    minHeight: 54,
    paddingVertical: 7,
  },
  pillContentExpanded: {
    paddingHorizontal: 10,
    paddingTop: 10,
    paddingBottom: 10,
    gap: 8,
  },
  inputWrapCollapsed: {
    paddingLeft: 54,
    paddingRight: 54,
  },
  inputWrapExpanded: {
    paddingHorizontal: 6,
  },
  actionsOverlayCollapsed: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 8,
    right: 8,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  actionsRowExpanded: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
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
    fontSize: 16,
    lineHeight: 23,
  },
  inputCollapsed: {
    minHeight: 40,
    paddingVertical: 6,
    paddingHorizontal: 2,
  },
  inputExpanded: {
    minHeight: 36,
    maxHeight: 140,
    paddingTop: 4,
    paddingBottom: 2,
    paddingHorizontal: 0,
  },
});
