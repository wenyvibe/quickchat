import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Keyboard,
  Platform,
  Pressable,
  type LayoutChangeEvent,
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
import {
  ChatInputBar,
  type ComposerHeightChangeReason,
  type PendingImageItem,
} from '../components/ChatInputBar';
import {
  BlurTargetProvider,
  BlurTargetView,
  GlassIconButton,
  type BlurTargetRef,
} from '../components/GlassSurface';
import { MessageBubble } from '../components/MessageBubble';
import type { ContextMenuAnchor } from '../components/ContextMenu';

const COMPOSER_BOTTOM_GAP = 16;
const BOTTOM_STICK_THRESHOLD = 40;
const SCROLL_FAB_SHOW_THRESHOLD = 56;
const KEYBOARD_RISE_SETTLE_MS = 280;

interface PendingKeyboardRise {
  mode: 'toBottom' | 'delta';
  delta: number;
  baseOffset: number;
  prevViewportHeight: number;
  expiresAt: number;
}

interface ChatScreenProps {
  conversationId?: string | null;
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
  onSend: (finalContent: string, rawText: string) => void;
  onStop: () => void;
  onDeleteMessage: (id: string) => void;
  onLongPressMessage: (message: Message, anchor: ContextMenuAnchor | null) => void;
  /** 发送失败撤回后回填输入框的文本（id 变化时回填一次） */
  restoreDraft?: { id: number; text: string } | null;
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
  conversationId,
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
  restoreDraft,
}) => {
  const { theme } = useAppTheme();
  const insets = useSafeAreaInsets();
  const { keyboardHeight, isKeyboardVisible } = useKeyboardInset();
  const blurTargetRef: BlurTargetRef = useRef(null);
  const listRef = useRef<FlatList<Message>>(null);

  const initialComposerHeight = Math.max(insets.bottom, 10) + 74;
  const [showScrollBtn, setShowScrollBtn] = useState(false);
  const [composerHeight, setComposerHeight] = useState(initialComposerHeight);

  const topPad = insets.top + 68;
  const bottomPad = composerHeight + COMPOSER_BOTTOM_GAP;
  const emptyStateBottomPad = initialComposerHeight + COMPOSER_BOTTOM_GAP;

  // Scroll & layout tracking refs (kept synchronous to avoid stale-closure races)
  const stickToBottomRef = useRef(true);
  const isUserDraggingRef = useRef(false);
  const isUserMomentumRef = useRef(false);
  const isProgrammaticScrollRef = useRef(false);
  const programmaticTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const rafScrollRef = useRef<number | null>(null);

  const scrollOffsetYRef = useRef(0);
  const contentHeightRef = useRef(0);
  const viewportHeightRef = useRef(0);
  const lastViewportShrinkAtRef = useRef(0);
  const keyboardRiseHandledAtRef = useRef(0);
  const bottomPadRef = useRef(bottomPad);
  bottomPadRef.current = bottomPad;
  const lastContentWithoutFooterRef = useRef(0);
  const needsInitialScrollRef = useRef(messages.length > 0);

  const isKeyboardVisibleRef = useRef(isKeyboardVisible);
  isKeyboardVisibleRef.current = isKeyboardVisible;
  const prevIsKeyboardVisibleRef = useRef(isKeyboardVisible);
  const prevKeyboardHeightRef = useRef(keyboardHeight);
  const pendingKeyboardRiseRef = useRef<PendingKeyboardRise | null>(null);
  const keyboardRiseSettlingUntilRef = useRef(0);

  const prevConversationIdRef = useRef(conversationId);
  const prevMessagesCountRef = useRef(messages.length);
  const messagesLengthRef = useRef(messages.length);
  messagesLengthRef.current = messages.length;

  const markProgrammaticScroll = useCallback((durationMs: number) => {
    isProgrammaticScrollRef.current = true;
    if (programmaticTimerRef.current) {
      clearTimeout(programmaticTimerRef.current);
    }
    programmaticTimerRef.current = setTimeout(() => {
      isProgrammaticScrollRef.current = false;
      programmaticTimerRef.current = null;
    }, durationMs);
  }, []);

  const performScrollToBottom = useCallback(
    (animated: boolean) => {
      const list = listRef.current;
      if (!list) return;

      markProgrammaticScroll(animated ? 420 : 120);

      const contentH = contentHeightRef.current;
      const viewportH = viewportHeightRef.current;

      if (animated && contentH > 0 && viewportH > 0) {
        // Scroll directly to the known max offset (including ListFooterComponent) so
        // smooth deceleration lands flush at the true bottom instead of hitting the wall.
        const targetOffset = Math.max(0, contentH - viewportH);
        list.scrollToOffset({ offset: targetOffset, animated: true });
        return;
      }

      // Use the underlying native ScrollView's scrollToEnd so native child.height
      // (including ListFooterComponent) is used directly rather than VirtualizedList's
      // approximate cell metrics (which ignore contentContainerStyle.paddingBottom).
      const responder = list.getScrollResponder?.() as
        | { scrollToEnd?: (opts?: { animated?: boolean }) => void }
        | undefined;
      if (typeof responder?.scrollToEnd === 'function') {
        responder.scrollToEnd({ animated });
      } else if (contentH > 0 && viewportH > 0) {
        list.scrollToOffset({
          offset: Math.max(0, contentH - viewportH),
          animated,
        });
      } else {
        list.scrollToEnd({ animated });
      }
    },
    [markProgrammaticScroll],
  );

  const scheduleScrollToBottom = useCallback(
    (animated = false) => {
      if (rafScrollRef.current != null) {
        cancelAnimationFrame(rafScrollRef.current);
      }
      rafScrollRef.current = requestAnimationFrame(() => {
        rafScrollRef.current = null;
        if (!isUserDraggingRef.current && stickToBottomRef.current) {
          performScrollToBottom(animated);
        }
      });
    },
    [performScrollToBottom],
  );

  const flushPendingKeyboardRise = useCallback(() => {
    const pending = pendingKeyboardRiseRef.current;
    if (!pending) return;
    pendingKeyboardRiseRef.current = null;
    if (Date.now() > pending.expiresAt || isUserDraggingRef.current) return;

    if (pending.mode === 'toBottom') {
      performScrollToBottom(Platform.OS === 'ios');
    } else {
      const list = listRef.current;
      if (!list) return;
      const maxOffset = Math.max(0, contentHeightRef.current - viewportHeightRef.current);
      const nextOffset = Math.min(maxOffset, Math.max(0, pending.baseOffset + pending.delta));
      markProgrammaticScroll(Platform.OS === 'ios' ? 300 : 120);
      list.scrollToOffset({ offset: nextOffset, animated: Platform.OS === 'ios' });
    }
  }, [markProgrammaticScroll, performScrollToBottom]);

  useEffect(() => {
    return () => {
      if (programmaticTimerRef.current) clearTimeout(programmaticTimerRef.current);
      if (rafScrollRef.current != null) cancelAnimationFrame(rafScrollRef.current);
    };
  }, []);

  // Reset bottom anchoring when switching conversations or transitioning empty -> populated
  useEffect(() => {
    const convChanged = prevConversationIdRef.current !== conversationId;
    const becameNonEmpty = prevMessagesCountRef.current === 0 && messages.length > 0;
    prevConversationIdRef.current = conversationId;
    prevMessagesCountRef.current = messages.length;

    if (convChanged || messages.length === 0) {
      stickToBottomRef.current = true;
      isUserDraggingRef.current = false;
      isUserMomentumRef.current = false;
      isProgrammaticScrollRef.current = false;
      pendingKeyboardRiseRef.current = null;
      keyboardRiseSettlingUntilRef.current = 0;
      scrollOffsetYRef.current = 0;
      contentHeightRef.current = 0;
      lastContentWithoutFooterRef.current = 0;
      needsInitialScrollRef.current = messages.length > 0;
      setShowScrollBtn(false);
      if (messages.length > 0) {
        scheduleScrollToBottom(false);
      }
    } else if (becameNonEmpty) {
      stickToBottomRef.current = true;
      needsInitialScrollRef.current = true;
      setShowScrollBtn(false);
      scheduleScrollToBottom(false);
    }
  }, [conversationId, messages.length, scheduleScrollToBottom]);

  // Lift the conversation along with the composer when the IME rises, only if
  // the conversation was already at the bottom.
  useEffect(() => {
    const prevVisible = prevIsKeyboardVisibleRef.current;
    const prevHeight = prevKeyboardHeightRef.current;
    prevIsKeyboardVisibleRef.current = isKeyboardVisible;
    prevKeyboardHeightRef.current = keyboardHeight;

    const openedFromClosed = !prevVisible && isKeyboardVisible;
    const grewWhileOpen = prevVisible && isKeyboardVisible && keyboardHeight > prevHeight;

    if (
      (openedFromClosed || grewWhileOpen) &&
      messagesLengthRef.current > 0 &&
      !isUserDraggingRef.current
    ) {
      if (Date.now() - keyboardRiseHandledAtRef.current < 120) {
        return;
      }

      const viewportH = viewportHeightRef.current;
      const contentH = contentHeightRef.current;
      const distFromBottom =
        contentH > 0 && viewportH > 0
          ? Math.max(0, contentH - scrollOffsetYRef.current - viewportH)
          : 0;
      const isAtBottomNow =
        stickToBottomRef.current || distFromBottom <= BOTTOM_STICK_THRESHOLD;

      if (isAtBottomNow) {
        stickToBottomRef.current = true;
        setShowScrollBtn(false);
        markProgrammaticScroll(350);

        if (openedFromClosed) {
          keyboardRiseSettlingUntilRef.current = Date.now() + KEYBOARD_RISE_SETTLE_MS;
          if (Date.now() - lastViewportShrinkAtRef.current < 300) {
            // Native window resize (e.g. non-edge-to-edge adjustResize) already shrank FlatList.
            keyboardRiseHandledAtRef.current = Date.now();
            performScrollToBottom(Platform.OS === 'ios');
            return;
          }
          pendingKeyboardRiseRef.current = {
            mode: 'toBottom',
            delta: keyboardHeight - prevHeight,
            baseOffset: scrollOffsetYRef.current,
            prevViewportHeight: viewportH,
            expiresAt: Date.now() + 450,
          };
        } else {
          // IME grew taller while already open (e.g. emoji/toolbar): shift by the exact
          // keyboard delta without jumping over multi-line draft text.
          const delta = keyboardHeight - prevHeight;
          if (Date.now() - lastViewportShrinkAtRef.current < 300) {
            const list = listRef.current;
            if (list) {
              const maxOffset = Math.max(0, contentHeightRef.current - viewportHeightRef.current);
              const nextOffset = Math.min(maxOffset, Math.max(0, scrollOffsetYRef.current + delta));
              keyboardRiseHandledAtRef.current = Date.now();
              list.scrollToOffset({ offset: nextOffset, animated: Platform.OS === 'ios' });
            }
            return;
          }
          pendingKeyboardRiseRef.current = {
            mode: 'delta',
            delta,
            baseOffset: scrollOffsetYRef.current,
            prevViewportHeight: viewportH,
            expiresAt: Date.now() + 450,
          };
        }

        const id = requestAnimationFrame(() => {
          const pending = pendingKeyboardRiseRef.current;
          if (!pending || isUserDraggingRef.current) return;
          if (viewportHeightRef.current < pending.prevViewportHeight - 4) {
            flushPendingKeyboardRise();
          }
        });
        return () => cancelAnimationFrame(id);
      }
    }

    if (!isKeyboardVisible && prevVisible) {
      pendingKeyboardRiseRef.current = null;
      keyboardRiseSettlingUntilRef.current = 0;
    }
  }, [
    isKeyboardVisible,
    keyboardHeight,
    markProgrammaticScroll,
    performScrollToBottom,
    flushPendingKeyboardRise,
  ]);

  const handleComposerHeightChange = useCallback(
    (height: number, reason: ComposerHeightChangeReason) => {
      setComposerHeight(height);
      onComposerHeightChange?.(height);

      if (reason === 'typing') {
        // Typing multi-line text expands the composer upward without pushing the chat up.
        keyboardRiseSettlingUntilRef.current = 0;
        return;
      }

      // If composer chrome finished settling (e.g. collapsed -> expanded) right as the
      // keyboard opened and the conversation was anchored at the bottom, keep it anchored.
      if (
        isKeyboardVisibleRef.current &&
        stickToBottomRef.current &&
        !isUserDraggingRef.current &&
        Date.now() < keyboardRiseSettlingUntilRef.current
      ) {
        scheduleScrollToBottom(false);
      }
    },
    [onComposerHeightChange, scheduleScrollToBottom],
  );

  const scrollToBottom = useCallback(
    (animated = true) => {
      isUserDraggingRef.current = false;
      isUserMomentumRef.current = false;
      stickToBottomRef.current = true;
      setShowScrollBtn(false);
      performScrollToBottom(animated);
    },
    [performScrollToBottom],
  );

  const handleSendFromComposer = useCallback(
    (finalContent: string, rawText: string) => {
      stickToBottomRef.current = true;
      isUserDraggingRef.current = false;
      isUserMomentumRef.current = false;
      needsInitialScrollRef.current = true;
      setShowScrollBtn(false);
      onSend(finalContent, rawText);
      scheduleScrollToBottom(false);
    },
    [onSend, scheduleScrollToBottom],
  );

  const handleListLayout = useCallback(
    (e: LayoutChangeEvent) => {
      const nextHeight = e.nativeEvent.layout.height;
      const prevHeight = viewportHeightRef.current;
      viewportHeightRef.current = nextHeight;

      if (nextHeight <= 0) return;

      const didShrink = prevHeight > 0 && nextHeight < prevHeight - 4;
      const didGrow = prevHeight > 0 && nextHeight > prevHeight + 4;
      if (didShrink) {
        lastViewportShrinkAtRef.current = Date.now();
      }

      if (didGrow) {
        const maxScroll = Math.max(0, contentHeightRef.current - nextHeight);
        const clampedOffset = Math.min(scrollOffsetYRef.current, maxScroll);
        scrollOffsetYRef.current = clampedOffset;
        if (Math.max(0, maxScroll - clampedOffset) <= BOTTOM_STICK_THRESHOLD) {
          stickToBottomRef.current = true;
          setShowScrollBtn(false);
        }
        return;
      }

      if (pendingKeyboardRiseRef.current && didShrink) {
        keyboardRiseHandledAtRef.current = Date.now();
        flushPendingKeyboardRise();
        return;
      }

      // Fallback if FlatList shrank while the keyboard is visible before the effect ran
      if (
        prevHeight > 0 &&
        nextHeight < prevHeight - 40 &&
        isKeyboardVisibleRef.current &&
        stickToBottomRef.current &&
        !isUserDraggingRef.current
      ) {
        keyboardRiseHandledAtRef.current = Date.now();
        if (!prevIsKeyboardVisibleRef.current) {
          keyboardRiseSettlingUntilRef.current = Date.now() + KEYBOARD_RISE_SETTLE_MS;
          performScrollToBottom(Platform.OS === 'ios');
        } else {
          const list = listRef.current;
          if (list) {
            const delta = prevHeight - nextHeight;
            const maxOffset = Math.max(0, contentHeightRef.current - nextHeight);
            const nextOffset = Math.min(maxOffset, Math.max(0, scrollOffsetYRef.current + delta));
            markProgrammaticScroll(Platform.OS === 'ios' ? 300 : 120);
            list.scrollToOffset({ offset: nextOffset, animated: Platform.OS === 'ios' });
          }
        }
      }
    },
    [flushPendingKeyboardRise, markProgrammaticScroll, performScrollToBottom],
  );

  const handleContentSizeChange = useCallback(
    (_w: number, h: number) => {
      const prevH = contentHeightRef.current;
      contentHeightRef.current = h;

      // Subtract the reserved composer footer so typing-driven footer growth yields delta = 0
      // and never pushes the conversation upward, while real message / streaming / thinking
      // growth yields delta > 0 and keeps following the true bottom.
      const contentWithoutFooter = Math.max(0, h - bottomPadRef.current);
      const prevContentWithoutFooter = lastContentWithoutFooterRef.current;
      lastContentWithoutFooterRef.current = contentWithoutFooter;

      if (isUserDraggingRef.current) return;

      const contentDelta = contentWithoutFooter - prevContentWithoutFooter;
      const isKeyboardSettling =
        isKeyboardVisibleRef.current &&
        Date.now() < keyboardRiseSettlingUntilRef.current &&
        h !== prevH;

      if (
        stickToBottomRef.current &&
        (contentDelta > 1 || needsInitialScrollRef.current || isKeyboardSettling)
      ) {
        needsInitialScrollRef.current = false;
        scheduleScrollToBottom(false);
      }
    },
    [scheduleScrollToBottom],
  );

  const updateBottomStateFromMetrics = useCallback(
    (offsetY: number, contentH: number, viewportH: number, fromUserInteraction: boolean) => {
      const maxScroll = Math.max(0, contentH - viewportH);
      const distanceFromBottom = Math.max(0, maxScroll - offsetY);

      if (distanceFromBottom <= BOTTOM_STICK_THRESHOLD) {
        stickToBottomRef.current = true;
        setShowScrollBtn(false);
        return;
      }

      if (isProgrammaticScrollRef.current || pendingKeyboardRiseRef.current) {
        return;
      }

      if (fromUserInteraction) {
        stickToBottomRef.current = false;
        setShowScrollBtn(
          distanceFromBottom > SCROLL_FAB_SHOW_THRESHOLD && maxScroll > 40,
        );
      }
    },
    [],
  );

  const handleScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
      const prevOffsetY = scrollOffsetYRef.current;
      scrollOffsetYRef.current = contentOffset.y;
      contentHeightRef.current = contentSize.height;
      viewportHeightRef.current = layoutMeasurement.height;

      const movedUpward = contentOffset.y < prevOffsetY - 2;
      const fromUser =
        isUserDraggingRef.current || isUserMomentumRef.current || movedUpward;

      updateBottomStateFromMetrics(
        contentOffset.y,
        contentSize.height,
        layoutMeasurement.height,
        fromUser,
      );
    },
    [updateBottomStateFromMetrics],
  );

  const handleScrollBeginDrag = useCallback(() => {
    isUserDraggingRef.current = true;
    isUserMomentumRef.current = false;
    isProgrammaticScrollRef.current = false;
    pendingKeyboardRiseRef.current = null;
    keyboardRiseSettlingUntilRef.current = 0;
    needsInitialScrollRef.current = false;
    if (programmaticTimerRef.current) {
      clearTimeout(programmaticTimerRef.current);
      programmaticTimerRef.current = null;
    }
    if (rafScrollRef.current != null) {
      cancelAnimationFrame(rafScrollRef.current);
      rafScrollRef.current = null;
    }
  }, []);

  const handleScrollEndDrag = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      isUserDraggingRef.current = false;
      const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
      scrollOffsetYRef.current = contentOffset.y;
      contentHeightRef.current = contentSize.height;
      viewportHeightRef.current = layoutMeasurement.height;
      updateBottomStateFromMetrics(
        contentOffset.y,
        contentSize.height,
        layoutMeasurement.height,
        true,
      );
    },
    [updateBottomStateFromMetrics],
  );

  const handleMomentumScrollBegin = useCallback(() => {
    if (!isProgrammaticScrollRef.current) {
      isUserMomentumRef.current = true;
    }
  }, []);

  const handleMomentumScrollEnd = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const wasProgrammatic = isProgrammaticScrollRef.current;
      isUserMomentumRef.current = false;
      isProgrammaticScrollRef.current = false;
      if (programmaticTimerRef.current) {
        clearTimeout(programmaticTimerRef.current);
        programmaticTimerRef.current = null;
      }

      const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
      scrollOffsetYRef.current = contentOffset.y;
      contentHeightRef.current = contentSize.height;
      viewportHeightRef.current = layoutMeasurement.height;

      if (wasProgrammatic && stickToBottomRef.current && !isUserDraggingRef.current) {
        const maxScroll = Math.max(0, contentSize.height - layoutMeasurement.height);
        const distanceFromBottom = Math.max(0, maxScroll - contentOffset.y);
        if (distanceFromBottom > 4) {
          performScrollToBottom(false);
        }
        setShowScrollBtn(false);
        return;
      }

      updateBottomStateFromMetrics(
        contentOffset.y,
        contentSize.height,
        layoutMeasurement.height,
        true,
      );
    },
    [performScrollToBottom, updateBottomStateFromMetrics],
  );

  // Reserve space for the floating composer via ListFooterComponent (not paddingBottom)
  // so both VirtualizedList metrics and native ScrollView scrollToEnd include it.
  const listFooter = useMemo(
    () => <View style={{ height: bottomPad }} />,
    [bottomPad],
  );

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
                style={[styles.center, { paddingBottom: emptyStateBottomPad }]}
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
                onLayout={handleListLayout}
                onContentSizeChange={handleContentSizeChange}
                onScroll={handleScroll}
                onScrollBeginDrag={handleScrollBeginDrag}
                onScrollEndDrag={handleScrollEndDrag}
                onMomentumScrollBegin={handleMomentumScrollBegin}
                onMomentumScrollEnd={handleMomentumScrollEnd}
                scrollEventThrottle={16}
                keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
                keyboardShouldPersistTaps="handled"
                showsVerticalScrollIndicator={false}
                contentContainerStyle={{
                  paddingTop: topPad,
                  paddingBottom: 0,
                }}
                ListFooterComponent={listFooter}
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
            onSend={handleSendFromComposer}
            onStop={onStop}
            onHeightChange={handleComposerHeightChange}
            restoreDraft={restoreDraft}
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
