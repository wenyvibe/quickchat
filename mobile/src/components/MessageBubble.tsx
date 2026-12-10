import React, { useMemo, useRef, useState, type ComponentRef } from 'react';
import { Image, Pressable, StyleSheet, Text, View } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { Check, Copy, FileText, Trash2 } from 'lucide-react-native';
import { useAppTheme } from '../theme/ThemeContext';
import { parseAttachments } from '../services/attachments';
import { stripHiddenMetadata } from '../utils/markdownParser';
import type { Message } from '../types';
import { MarkdownView } from './MarkdownView';
import { ThinkingBlock } from './ThinkingBlock';
import type { ContextMenuAnchor } from './ContextMenu';

const USER_IMAGE_RE = /!\[[^\]]*\]\(([^)\s]+)\)/g;

interface MessageBubbleProps {
  message: Message;
  onDelete: (id: string) => void;
  onLongPressMessage: (message: Message, anchor: ContextMenuAnchor | null) => void;
  onImagePress: (url: string) => void;
}

export const MessageBubble: React.FC<MessageBubbleProps> = React.memo(
  ({ message, onDelete, onLongPressMessage, onImagePress }) => {
    const { theme } = useAppTheme();
    const [copied, setCopied] = useState(false);
    const userContainerRef = useRef<ComponentRef<typeof View>>(null);

    const isUser = message.role === 'user';
    const isStreaming = message.status === 'streaming' || message.status === 'pending';

    const { cleanText, attachments, userImages } = useMemo(() => {
      const parsed = parseAttachments(message.content);
      const stripped = stripHiddenMetadata(parsed.text);
      if (!isUser) {
        return { cleanText: stripped, attachments: parsed.attachments, userImages: [] as string[] };
      }
      const imgs: string[] = [];
      USER_IMAGE_RE.lastIndex = 0;
      const textWithoutImgs = stripped
        .replace(USER_IMAGE_RE, (_m, url: string) => {
          imgs.push(url);
          return '';
        })
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      return { cleanText: textWithoutImgs, attachments: parsed.attachments, userImages: imgs };
    }, [message.content, isUser]);

    const handleCopy = async () => {
      await Clipboard.setStringAsync(cleanText || message.content);
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light).catch(() => {});
      setCopied(true);
      setTimeout(() => setCopied(false), 1400);
    };

    if (message.role === 'system') {
      return (
        <View style={styles.systemRow}>
          <Text style={[styles.systemText, { color: theme.textTertiary }]}>{cleanText}</Text>
        </View>
      );
    }

    if (isUser) {
      return (
        <View style={styles.userRow}>
          <Pressable
            ref={userContainerRef}
            onLongPress={(e) => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
              const pressY = e.nativeEvent.pageY;
              const target = userContainerRef.current;
              if (!target) {
                onLongPressMessage(message, null);
                return;
              }
              // 量出气泡在窗口中的位置，菜单卡片出现在气泡正下方
              target.measureInWindow((x, y, width, height) => {
                onLongPressMessage(message, { x, y, width, height, pressY });
              });
            }}
            delayLongPress={360}
            style={styles.userContainer}
          >
            {userImages.length > 0 && (
              <View style={styles.userImagesWrap}>
                {userImages.map((uri, i) => (
                  <Pressable key={`${uri.slice(-16)}-${i}`} onPress={() => onImagePress(uri)}>
                    <Image
                      source={{ uri }}
                      style={[styles.userImage, { backgroundColor: theme.codeBlockBg }]}
                      resizeMode="cover"
                    />
                  </Pressable>
                ))}
              </View>
            )}

            {attachments.length > 0 && (
              <View style={styles.attChipsWrap}>
                {attachments.map((att) => (
                  <View
                    key={att.id}
                    style={[
                      styles.attChip,
                      { backgroundColor: theme.userBubbleBg, borderColor: theme.border },
                    ]}
                  >
                    <FileText size={14} color={theme.textSecondary} strokeWidth={1.8} />
                    <Text
                      numberOfLines={1}
                      style={[styles.attChipName, { color: theme.textPrimary }]}
                    >
                      {att.name}
                    </Text>
                  </View>
                ))}
              </View>
            )}

            {cleanText.length > 0 && (
              <View style={[styles.userBubble, { backgroundColor: theme.userBubbleBg }]}>
                <Text selectable style={[styles.userText, { color: theme.textPrimary }]}>
                  {cleanText}
                </Text>
              </View>
            )}
          </Pressable>
        </View>
      );
    }

    // Assistant editorial layout — full width directly on clean canvas
    const hasProcess = Boolean(message.reasoning_content && message.reasoning_content.trim());
    const hasReply = cleanText.trim().length > 0;
    const isProcessLive =
      isStreaming &&
      (message.activity?.kind === 'thinking' || message.activity?.kind === 'tool' || !hasReply);
    const showThinkingBlock = isProcessLive || hasProcess;

    return (
      <View style={styles.assistantRow}>
        {showThinkingBlock ? (
          <ThinkingBlock
            reasoning={message.reasoning_content ?? ''}
            isLive={isProcessLive}
            activity={message.activity ?? null}
            summary={message.thinking_summary ?? null}
            durationMs={message.thinking_ms ?? null}
            status={message.status}
          />
        ) : null}

        {cleanText.length > 0 && !isProcessLive ? (
          <MarkdownView content={cleanText} onImagePress={onImagePress} />
        ) : null}

        {message.status === 'error' && !cleanText.length ? (
          <Text style={[styles.errorText, { color: theme.danger }]}>生成失败</Text>
        ) : null}

        {!isStreaming && (cleanText.length > 0 || message.status === 'error') ? (
          <View style={styles.actionsRow}>
            <Pressable
              onPress={handleCopy}
              hitSlop={10}
              style={({ pressed }) => [styles.actionBtn, { opacity: pressed ? 0.5 : 1 }]}
            >
              {copied ? (
                <Check size={15} color={theme.success} strokeWidth={2.2} />
              ) : (
                <Copy size={15} color={theme.iconMuted} strokeWidth={1.8} />
              )}
            </Pressable>
            <Pressable
              onPress={() => onDelete(message.id)}
              hitSlop={10}
              style={({ pressed }) => [styles.actionBtn, { opacity: pressed ? 0.5 : 1 }]}
            >
              <Trash2 size={15} color={theme.iconMuted} strokeWidth={1.8} />
            </Pressable>
          </View>
        ) : null}
      </View>
    );
  },
);

const styles = StyleSheet.create({
  systemRow: {
    alignItems: 'center',
    paddingVertical: 10,
    paddingHorizontal: 24,
  },
  systemText: {
    fontSize: 12.5,
  },
  userRow: {
    width: '100%',
    alignItems: 'flex-end',
    paddingHorizontal: 18,
    paddingTop: 14,
    paddingBottom: 8,
  },
  userContainer: {
    maxWidth: '84%',
    alignItems: 'flex-end',
    gap: 8,
  },
  userImagesWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: 6,
  },
  userImage: {
    width: 148,
    height: 148,
    borderRadius: 16,
  },
  attChipsWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'flex-end',
    gap: 6,
  },
  attChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 12,
    borderWidth: StyleSheet.hairlineWidth,
    maxWidth: 210,
  },
  attChipName: {
    fontSize: 13,
    fontWeight: '500',
  },
  userBubble: {
    borderRadius: 20,
    borderBottomRightRadius: 6,
    paddingHorizontal: 15,
    paddingVertical: 11,
  },
  userText: {
    fontSize: 16,
    lineHeight: 24,
    letterSpacing: 0.15,
  },
  assistantRow: {
    width: '100%',
    paddingHorizontal: 20,
    paddingTop: 10,
    paddingBottom: 14,
  },
  errorText: {
    fontSize: 14.5,
    marginTop: 4,
  },
  actionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    marginTop: 10,
  },
  actionBtn: {
    padding: 4,
  },
});
