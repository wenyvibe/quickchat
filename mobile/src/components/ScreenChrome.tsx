import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  type ComponentRef,
} from 'react';
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
  type KeyboardTypeOptions,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronLeft, ChevronRight, Menu } from 'lucide-react-native';
import { useKeyboardInset } from '../hooks/useKeyboardInset';
import { useAppTheme } from '../theme/ThemeContext';
import { EdgeScrim } from './EdgeScrim';
import {
  BlurTargetProvider,
  BlurTargetView,
  GlassIconButton,
  type BlurTargetRef,
} from './GlassSurface';

type TextInputInstance = ComponentRef<typeof TextInput>;
type ScrollViewInstance = ComponentRef<typeof ScrollView>;

interface ScrollIntoViewContextValue {
  onInputFocus: (target: TextInputInstance | null) => void;
  onInputBlur: (target: TextInputInstance | null) => void;
}

const ScrollIntoViewContext = createContext<ScrollIntoViewContextValue | null>(null);

/**
 * Registers a TextInput inside ScreenShell so it automatically scrolls cleanly
 * above the soft keyboard both when focused and when the keyboard appears/resizes.
 */
export function useScrollInputIntoView() {
  const ctx = useContext(ScrollIntoViewContext);
  const inputRef = useRef<TextInputInstance>(null);

  const onFocus = useCallback(() => {
    ctx?.onInputFocus(inputRef.current);
  }, [ctx]);

  const onBlur = useCallback(() => {
    ctx?.onInputBlur(inputRef.current);
  }, [ctx]);

  return { inputRef, onFocus, onBlur };
}

interface ScreenShellProps {
  title: string;
  onBack: () => void;
  leftMode?: 'back' | 'menu';
  rightAction?: React.ReactNode;
  children: React.ReactNode;
}

/**
 * Shared screen chrome with floating frosted-glass left button (menu for top-level views,
 * back arrow for nested editors/settings), clean grouped canvas, and automatic IME avoidance.
 */
export const ScreenShell: React.FC<ScreenShellProps> = ({
  title,
  onBack,
  leftMode = 'back',
  rightAction,
  children,
}) => {
  const { theme } = useAppTheme();
  const insets = useSafeAreaInsets();
  const { height: windowHeight } = useWindowDimensions();
  const { keyboardHeight, isKeyboardVisible } = useKeyboardInset();

  const blurRef: BlurTargetRef = useRef(null);
  const scrollRef = useRef<ScrollViewInstance>(null);
  const scrollYRef = useRef(0);
  const focusedInputRef = useRef<TextInputInstance | null>(null);
  const keyboardHeightRef = useRef(keyboardHeight);
  keyboardHeightRef.current = keyboardHeight;

  const scrollTargetIntoView = useCallback(
    (target: TextInputInstance | null) => {
      const kbHeight = keyboardHeightRef.current;
      if (!target || kbHeight <= 0) return;
      target.measureInWindow((_x: number, y: number, _w: number, h: number) => {
        if (h <= 0) return;
        const visibleTop = insets.top + 74;
        const visibleBottom = windowHeight - kbHeight - 24;
        const desiredBottom = y + Math.min(h, 130);
        if (desiredBottom > visibleBottom) {
          const maxShiftWithoutClippingTop = Math.max(0, y - visibleTop);
          const rawDelta = desiredBottom - visibleBottom;
          const delta = h > 130 ? Math.min(rawDelta, maxShiftWithoutClippingTop) : rawDelta;
          if (delta > 2) {
            scrollRef.current?.scrollTo({
              y: Math.max(0, scrollYRef.current + delta),
              animated: true,
            });
          }
        } else if (y < visibleTop) {
          const delta = visibleTop - y;
          scrollRef.current?.scrollTo({
            y: Math.max(0, scrollYRef.current - delta),
            animated: true,
          });
        }
      });
    },
    [insets.top, windowHeight],
  );

  // When the soft keyboard opens or changes height, ensure the active TextInput stays above it
  useEffect(() => {
    if (keyboardHeight <= 0 || !focusedInputRef.current) return;
    const timer = setTimeout(() => {
      scrollTargetIntoView(focusedInputRef.current);
    }, 60);
    return () => clearTimeout(timer);
  }, [keyboardHeight, scrollTargetIntoView]);

  const scrollCtx = useMemo<ScrollIntoViewContextValue>(
    () => ({
      onInputFocus: (target) => {
        focusedInputRef.current = target;
        if (keyboardHeightRef.current > 0) {
          setTimeout(() => scrollTargetIntoView(target), 60);
        }
      },
      onInputBlur: (target) => {
        if (focusedInputRef.current === target) {
          focusedInputRef.current = null;
        }
      },
    }),
    [scrollTargetIntoView],
  );

  const handleScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    scrollYRef.current = e.nativeEvent.contentOffset.y;
  }, []);

  return (
    <View
      style={[
        styles.root,
        { backgroundColor: theme.groupedBg, paddingBottom: keyboardHeight },
      ]}
    >
      <ScrollIntoViewContext.Provider value={scrollCtx}>
        <BlurTargetProvider value={blurRef}>
          <BlurTargetView ref={blurRef} style={styles.flex}>
            <ScrollView
              ref={scrollRef}
              onScroll={handleScroll}
              scrollEventThrottle={16}
              showsVerticalScrollIndicator={false}
              keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={[
                styles.scrollContent,
                {
                  paddingTop: insets.top + 68,
                  paddingBottom: isKeyboardVisible ? 28 : Math.max(insets.bottom, 20) + 28,
                },
              ]}
            >
              {children}
            </ScrollView>
          </BlurTargetView>

          <View pointerEvents="box-none" style={styles.headerWrap}>
            <EdgeScrim position="top" height={insets.top + 66} />
            <View style={[styles.headerRow, { paddingTop: insets.top + 8 }]}>
              <GlassIconButton
                size={42}
                strong
                onPress={onBack}
                accessibilityLabel={leftMode === 'menu' ? '打开侧边栏' : '返回'}
              >
                {leftMode === 'menu' ? (
                  <Menu size={20} color={theme.iconPrimary} strokeWidth={2} />
                ) : (
                  <ChevronLeft size={21} color={theme.iconPrimary} strokeWidth={2.1} />
                )}
              </GlassIconButton>

              <Text numberOfLines={1} style={[styles.headerTitle, { color: theme.textHeading }]}>
                {title}
              </Text>

              <View style={styles.rightSlot}>
                {rightAction ?? <View style={{ width: 42 }} />}
              </View>
            </View>
          </View>
        </BlurTargetProvider>
      </ScrollIntoViewContext.Provider>
    </View>
  );
};

export const GroupSection: React.FC<{ title?: string; children: React.ReactNode }> = ({
  title,
  children,
}) => {
  const { theme } = useAppTheme();
  return (
    <View style={styles.section}>
      {title ? (
        <Text style={[styles.sectionTitle, { color: theme.textTertiary }]}>{title}</Text>
      ) : null}
      <View style={[styles.card, { backgroundColor: theme.cardBg }]}>{children}</View>
    </View>
  );
};

interface SettingRowProps {
  title: string;
  right?: React.ReactNode;
  value?: string;
  showChevron?: boolean;
  destructive?: boolean;
  onPress?: () => void;
  isLast?: boolean;
}

/**
 * Strictly obeys 1-title + 1-UI rule: zero subtitles, zero descriptions.
 */
export const SettingRow: React.FC<SettingRowProps> = ({
  title,
  right,
  value,
  showChevron = false,
  destructive = false,
  onPress,
  isLast = false,
}) => {
  const { theme } = useAppTheme();
  const content = (
    <View
      style={[
        styles.row,
        !isLast && {
          borderBottomWidth: StyleSheet.hairlineWidth,
          borderBottomColor: theme.hairline,
        },
      ]}
    >
      <Text
        numberOfLines={1}
        style={[
          styles.rowTitle,
          { color: destructive ? theme.danger : theme.textPrimary },
        ]}
      >
        {title}
      </Text>
      <View style={styles.rowRight}>
        {value !== undefined ? (
          <Text numberOfLines={1} style={[styles.rowValue, { color: theme.textTertiary }]}>
            {value}
          </Text>
        ) : null}
        {right}
        {showChevron ? (
          <ChevronRight size={17} color={theme.iconMuted} strokeWidth={2} />
        ) : null}
      </View>
    </View>
  );

  if (onPress) {
    return (
      <Pressable
        onPress={onPress}
        style={({ pressed }) => [pressed && { backgroundColor: theme.pillMutedBg }]}
      >
        {content}
      </Pressable>
    );
  }
  return content;
};

interface InputRowProps {
  title: string;
  value: string;
  onChangeText: (v: string) => void;
  placeholder?: string;
  secureTextEntry?: boolean;
  keyboardType?: KeyboardTypeOptions;
  multiline?: boolean;
  minHeight?: number;
  isLast?: boolean;
}

export const InputRow: React.FC<InputRowProps> = ({
  title,
  value,
  onChangeText,
  placeholder,
  secureTextEntry = false,
  keyboardType,
  multiline = false,
  minHeight,
  isLast = false,
}) => {
  const { theme } = useAppTheme();
  const { inputRef, onFocus, onBlur } = useScrollInputIntoView();

  return (
    <View
      style={[
        styles.inputRow,
        !isLast && {
          borderBottomWidth: StyleSheet.hairlineWidth,
          borderBottomColor: theme.hairline,
        },
      ]}
    >
      <Text style={[styles.inputLabel, { color: theme.textPrimary }]}>{title}</Text>
      <TextInput
        ref={inputRef}
        value={value}
        onChangeText={onChangeText}
        onFocus={onFocus}
        onBlur={onBlur}
        placeholder={placeholder}
        placeholderTextColor={theme.textPlaceholder}
        secureTextEntry={secureTextEntry}
        keyboardType={keyboardType}
        autoCapitalize="none"
        autoCorrect={false}
        multiline={multiline}
        textAlignVertical={multiline ? 'top' : 'center'}
        style={[
          styles.textInput,
          {
            color: theme.textPrimary,
            backgroundColor: theme.inputBg,
            ...(multiline ? { minHeight: minHeight ?? 120, paddingTop: 10 } : { height: 42 }),
          },
        ]}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  flex: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: 16,
    gap: 20,
  },
  headerWrap: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 20,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingBottom: 8,
    gap: 10,
  },
  headerTitle: {
    flex: 1,
    fontSize: 17,
    fontWeight: '600',
    textAlign: 'center',
    letterSpacing: -0.2,
  },
  rightSlot: {
    minWidth: 42,
    alignItems: 'flex-end',
  },
  section: {
    gap: 8,
  },
  sectionTitle: {
    fontSize: 13,
    fontWeight: '500',
    paddingHorizontal: 8,
  },
  card: {
    borderRadius: 16,
    overflow: 'hidden',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 52,
    paddingHorizontal: 16,
    paddingVertical: 10,
    gap: 12,
  },
  rowTitle: {
    fontSize: 15.5,
    fontWeight: '400',
    flexShrink: 1,
  },
  rowRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    maxWidth: '58%',
  },
  rowValue: {
    fontSize: 14.5,
    flexShrink: 1,
  },
  inputRow: {
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 8,
  },
  inputLabel: {
    fontSize: 14.5,
    fontWeight: '500',
  },
  textInput: {
    borderRadius: 11,
    paddingHorizontal: 12,
    fontSize: 14.5,
  },
});
