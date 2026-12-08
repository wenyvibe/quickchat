import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Keyboard,
  Platform,
  Pressable,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ArrowDown } from 'lucide-react-native';
import { useKeyboardInset } from '../hooks/useKeyboardInset';
import { useAppTheme } from '../theme/ThemeContext';
import type { FileAttachment, Message, SkillMeta } from '../types';
import { ChatHeader } from '../components/ChatHeader';
import { ChatInputBar, type PendingImageItem } from '../components/ChatInputBar';
import {
  BlurTargetProvider,
  BlurTargetView,
  GlassIconButton,
  type BlurTargetRef,
} from '../components/GlassSurface';
import { MessageBubble } from '../components/MessageBubble';

interface ChatScreenProps {
  messages: Message[];
  isLoadingMessages: boolean;
  isSending: boolean;
  modelLabel: string;
  thinkingEfforts: string[] | null;
  thinkingLevel: string | null;
  defaultThinkingEffort?: string | null;
  skills: SkillMeta[];
  pendingImages: PendingImageItem[];
  pendingFiles: FileAttachment[];
  isUploading: boolean;
  onRemoveImage: (index: number) => void;
  onRemoveFile: (id: string) => void;
  onOpenAttachSheet: () => void;
  onSend: (finalContent: string) => void;
  onStop: () => void;
  onDeleteMessage: (id: string) => void;
  onLongPressMessage: (message: Message) => void;
  onImagePress: (url: string) => void;
  onOpenDrawer: () => void;
  onPressModel: () => void;
  onPressThinking: () => void;
  onNewChat: () => void;
  onOpenMore: () => void;
  onComposerHeightChange?: (height: number) => void;
  overlay?: React.ReactNode;
}

export const ChatScreen: React.FC<ChatScreenProps> = ({
  messages,
  isLoadingMessages,
  isSending,
  modelLabel,
  thinkingEfforts,
  thinkingLevel,
  defaultThinkingEffort,
  skills,
  pendingImages,
  pendingFiles,
  isUploading,
  onRemoveImage,
  onRemoveFile,
  onOpenAttachSheet,
  onSend,
  onStop,
  onDeleteMessage,
  onLongPressMessage,
  onImagePress,
  onOpenDrawer,
  onPressModel,
  onPressThinking,
  onNewChat,
  onOpenMore,
  onComposerHeightChange,
  overlay,
}) => {
  const { theme } = useAppTheme();
  const insets = useSafeAreaInsets();
  const { keyboardHeight } = useKeyboardInset();
  const blurTargetRef: BlurTargetRef = useRef(null);
  const listRef = useRef<FlatList<Message>>(null);
  const stickToBottomRef = useRef(true);
  const [showScrollBtn, setShowScrollBtn] = useState(false);
  const [composerHeight, setComposerHeight] = useState(Math.max(insets.bottom, 10) + 74);

  const handleComposerHeightChange = useCallback(
    (height: number) => {
      setComposerHeight(height);
      onComposerHeightChange?.(height);
    },
    [onComposerHeightChange],
  );

  const scrollToBottom = useCallback((animated = true) => {
    stickToBottomRef.current = true;
    setShowScrollBtn(false);
    listRef.current?.scrollToEnd({ animated });
  }, []);

  // Auto-follow bottom during live streaming, new messages, or keyboard/composer height changes
  useEffect(() => {
    if (messages.length > 0 && stickToBottomRef.current) {
      const id = setTimeout(() => {
        listRef.current?.scrollToEnd({ animated: false });
      }, 30);
      return () => clearTimeout(id);
    }
  }, [messages, keyboardHeight, composerHeight]);

  const handleScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    const distanceFromBottom = contentSize.height - contentOffset.y - layoutMeasurement.height;
    const isNearBottom = distanceFromBottom < 84;
    stickToBottomRef.current = isNearBottom;
    setShowScrollBtn(!isNearBottom && contentSize.height > layoutMeasurement.height + 120);
  }, []);

  const topPad = insets.top + 68;
  const bottomPad = composerHeight + 16;

  return (
    <View
      style={[
        styles.root,
        { backgroundColor: theme.bg, paddingBottom: keyboardHeight },
      ]}
    >
      <View style={[styles.inner, { backgroundColor: theme.bg }]}>
        <BlurTargetProvider value={blurTargetRef}>
          {/* Underlying scrollable content wrapped in BlurTargetView for authentic Android RenderNode blur */}
          <BlurTargetView ref={blurTargetRef} style={styles.flex}>
            {isLoadingMessages && messages.length === 0 ? (
              <View style={styles.center}>
                <ActivityIndicator size="small" color={theme.textTertiary} />
              </View>
            ) : messages.length === 0 ? (
              <Pressable
                style={[styles.center, { paddingBottom: bottomPad }]}
                onPress={Keyboard.dismiss}
              >
                <Text style={[styles.emptyTitle, { color: theme.textHeading }]}>
                  有什么可以帮你？
                </Text>
              </Pressable>
            ) : (
              <FlatList
                ref={listRef}
                data={messages}
                keyExtractor={(item) => item.id}
                onScroll={handleScroll}
                scrollEventThrottle={32}
                keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
                keyboardShouldPersistTaps="handled"
                showsVerticalScrollIndicator={false}
                contentContainerStyle={{
                  paddingTop: topPad,
                  paddingBottom: bottomPad,
                }}
                renderItem={({ item }) => (
                  <MessageBubble
                    message={item}
                    onDelete={onDeleteMessage}
                    onLongPressMessage={onLongPressMessage}
                    onImagePress={onImagePress}
                  />
                )}
              />
            )}
          </BlurTargetView>

          {/* Floating frosted-glass top header */}
          <ChatHeader
            modelLabel={modelLabel}
            thinkingEfforts={thinkingEfforts}
            thinkingLevel={thinkingLevel}
            defaultThinkingEffort={defaultThinkingEffort}
            onOpenDrawer={onOpenDrawer}
            onPressModel={onPressModel}
            onPressThinking={onPressThinking}
            onNewChat={onNewChat}
            onOpenMore={onOpenMore}
          />

          {/* Floating frosted-glass scroll-to-bottom button */}
          {showScrollBtn ? (
            <View
              style={[
                styles.scrollFab,
                { bottom: composerHeight + 10 },
              ]}
            >
              <GlassIconButton
                size={42}
                strong
                onPress={() => scrollToBottom(true)}
                accessibilityLabel="滚动到底部"
              >
                <ArrowDown size={19} color={theme.iconPrimary} strokeWidth={2} />
              </GlassIconButton>
            </View>
          ) : null}

          {/* Floating frosted-glass bottom composer */}
          <ChatInputBar
            skills={skills}
            isSending={isSending}
            isUploading={isUploading}
            pendingImages={pendingImages}
            pendingFiles={pendingFiles}
            onRemoveImage={onRemoveImage}
            onRemoveFile={onRemoveFile}
            onOpenAttachSheet={onOpenAttachSheet}
            onSend={onSend}
            onStop={onStop}
            onHeightChange={handleComposerHeightChange}
          />

          {/* Anchored frosted-glass popovers rendered inside BlurTargetProvider for live blur */}
          {overlay}
        </BlurTargetProvider>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  inner: {
    flex: 1,
  },
  flex: {
    flex: 1,
  },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 32,
  },
  emptyTitle: {
    fontSize: 22,
    fontWeight: '600',
    letterSpacing: -0.3,
  },
  scrollFab: {
    position: 'absolute',
    right: 16,
    zIndex: 25,
  },
});
