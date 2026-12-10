import React, { useEffect, useRef, type ComponentRef } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Keyboard,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import {
  Brain,
  Cpu,
  MessageSquarePlus,
  Moon,
  Pin,
  Plug,
  Search,
  Settings,
  Sun,
  X,
} from 'lucide-react-native';
import { useKeyboardInset } from '../hooks/useKeyboardInset';
import { useAppTheme } from '../theme/ThemeContext';
import type { AppScreen, ConversationSummary, UUID } from '../types';
import { EdgeScrim } from './EdgeScrim';
import type { ContextMenuAnchor } from './ContextMenu';
import {
  BlurTargetProvider,
  BlurTargetView,
  GlassIconButton,
  GlassSurface,
  type BlurTargetRef,
} from './GlassSurface';

interface DrawerPanelProps {
  activeScreen: AppScreen;
  conversations: ConversationSummary[];
  activeConversationId: UUID | null;
  searchQuery: string;
  isSearchMode: boolean;
  isLoading: boolean;
  isSearching: boolean;
  onSearchChange: (q: string) => void;
  onSearchModeChange: (active: boolean) => void;
  onSelectConversation: (id: UUID) => void;
  onLongPressConversation: (conv: ConversationSummary, anchor: ContextMenuAnchor | null) => void;
  onNewChat: () => void;
  onSelectMainPage: (page: 'skills' | 'memory' | 'models') => void;
  onOpenSettings: () => void;
}

interface ConversationRowProps {
  item: ConversationSummary;
  isActive: boolean;
  isSearchMode: boolean;
  onSelect: (id: UUID) => void;
  onLongPress: (conv: ConversationSummary, anchor: ContextMenuAnchor | null) => void;
}

/** 单条历史会话：长按时量出自身位置，菜单卡片出现在该行正下方 */
const ConversationRow: React.FC<ConversationRowProps> = React.memo(
  ({ item, isActive, isSearchMode, onSelect, onLongPress }) => {
    const { theme } = useAppTheme();
    const rowRef = useRef<ComponentRef<typeof View>>(null);
    return (
      <Pressable
        ref={rowRef}
        onPress={() => onSelect(item.id)}
        onLongPress={(e) => {
          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
          Keyboard.dismiss();
          const pressY = e.nativeEvent.pageY;
          const target = rowRef.current;
          if (!target) {
            onLongPress(item, null);
            return;
          }
          target.measureInWindow((x, y, width, height) => {
            onLongPress(item, { x, y, width, height, pressY });
          });
        }}
        delayLongPress={340}
        style={({ pressed }) => [
          isSearchMode ? styles.searchConvRow : styles.convRow,
          isActive && { backgroundColor: theme.drawerActiveItem },
          !isActive && pressed && { backgroundColor: theme.drawerActiveItem, opacity: 0.7 },
        ]}
      >
        <Text
          numberOfLines={1}
          style={[
            isSearchMode ? styles.searchConvTitle : styles.convTitle,
            {
              color: theme.textPrimary,
              fontWeight: isActive ? '500' : '400',
            },
          ]}
        >
          {item.title || '新对话'}
        </Text>
        {item.pinned ? <Pin size={13} color={theme.textTertiary} strokeWidth={2} /> : null}
      </Pressable>
    );
  },
);
ConversationRow.displayName = 'ConversationRow';

/**
 * Left sliding drawer with expandable full-screen search mode:
 * - Normal mode: Brand header + New Chat, top-level nav (Skills, 记忆, 模型),
 *   "历史会话" list, and bottom bar [Settings] [Search Pill] [Theme].
 * - Search mode: Full-screen expanded view showing "历史会话" (or filtered matches)
 *   from top to bottom, with [Search Pill] [×] anchored cleanly above the IME.
 */
export const DrawerPanel: React.FC<DrawerPanelProps> = React.memo(
  ({
    activeScreen,
    conversations,
    activeConversationId,
    searchQuery,
    isSearchMode,
    isLoading,
    isSearching,
    onSearchChange,
    onSearchModeChange,
    onSelectConversation,
    onLongPressConversation,
    onNewChat,
    onSelectMainPage,
    onOpenSettings,
  }) => {
    const { theme, mode, toggleMode } = useAppTheme();
    const insets = useSafeAreaInsets();
    const { keyboardHeight, isKeyboardVisible } = useKeyboardInset();
    const drawerBlurRef: BlurTargetRef = useRef(null);
    const searchInputRef = useRef<ComponentRef<typeof TextInput>>(null);
    const prevKeyboardVisibleRef = useRef(isKeyboardVisible);

    // Ensure exiting search mode (e.g. via hardware back) always blurs the search input.
    useEffect(() => {
      if (!isSearchMode) {
        searchInputRef.current?.blur();
      }
    }, [isSearchMode]);

    // When keyboard dismisses during search mode (e.g. dragging list or Android hide key),
    // keep expanded search view open while blurring the input so tapping it again re-opens IME.
    useEffect(() => {
      if (prevKeyboardVisibleRef.current && !isKeyboardVisible && isSearchMode) {
        searchInputRef.current?.blur();
      }
      prevKeyboardVisibleRef.current = isKeyboardVisible;
    }, [isKeyboardVisible, isSearchMode]);

    const handleExitSearch = () => {
      searchInputRef.current?.blur();
      Keyboard.dismiss();
      onSearchChange('');
      onSearchModeChange(false);
    };

    const navItems: Array<{
      key: 'skills' | 'memory' | 'models';
      label: string;
      icon: React.ReactNode;
    }> = [
      { key: 'skills', label: 'Skills', icon: <Plug size={19} color={theme.iconPrimary} strokeWidth={1.9} /> },
      { key: 'memory', label: '记忆', icon: <Brain size={19} color={theme.iconPrimary} strokeWidth={1.9} /> },
      { key: 'models', label: '模型', icon: <Cpu size={19} color={theme.iconPrimary} strokeWidth={1.9} /> },
    ];

    const renderHeader = () => {
      if (isSearchMode) {
        return (
          <View style={styles.searchListHeader}>
            <Text style={[styles.searchSectionTitle, { color: theme.textHeading }]}>
              {searchQuery.trim() ? '搜索结果' : '历史会话'}
            </Text>
            {(isLoading || isSearching) ? (
              <ActivityIndicator size="small" color={theme.textTertiary} />
            ) : null}
          </View>
        );
      }

      return (
        <View style={styles.listHeader}>
          {/* Top-level main page switchers (Skills, 记忆, 模型) */}
          <View style={styles.navGroup}>
            {navItems.map((item) => {
              const isActive = activeScreen === item.key;
              return (
                <Pressable
                  key={item.key}
                  onPress={() => onSelectMainPage(item.key)}
                  style={({ pressed }) => [
                    styles.navRow,
                    isActive && { backgroundColor: theme.drawerActiveItem },
                    !isActive && pressed && { backgroundColor: theme.drawerActiveItem, opacity: 0.7 },
                  ]}
                >
                  <View style={styles.navIcon}>{item.icon}</View>
                  <Text
                    style={[
                      styles.navLabel,
                      {
                        color: theme.textPrimary,
                        fontWeight: isActive ? '600' : '500',
                      },
                    ]}
                  >
                    {item.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {/* History section title */}
          <View style={styles.historyHeader}>
            <Text style={[styles.sectionLabel, { color: theme.textTertiary }]}>
              历史会话
            </Text>
            {isLoading ? (
              <ActivityIndicator size="small" color={theme.textTertiary} />
            ) : null}
          </View>
        </View>
      );
    };

    const bottomRowPaddingBottom = isKeyboardVisible ? 10 : Math.max(insets.bottom, 12) + 8;
    const bottomScrimHeight = isKeyboardVisible ? 80 : insets.bottom + 82;

    return (
      <View
        style={[
          styles.root,
          { backgroundColor: theme.drawerBg, paddingBottom: keyboardHeight },
        ]}
      >
        <View style={styles.inner}>
          <BlurTargetProvider value={drawerBlurRef}>
            <BlurTargetView ref={drawerBlurRef} style={styles.flex}>
              <FlatList
                data={conversations}
                keyExtractor={(item) => item.id}
                ListHeaderComponent={renderHeader}
                showsVerticalScrollIndicator={false}
                keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
                keyboardShouldPersistTaps="handled"
                contentContainerStyle={[
                  isSearchMode ? styles.searchListContent : styles.listContent,
                  {
                    paddingTop: isSearchMode ? insets.top + 16 : insets.top + 70,
                    paddingBottom: isKeyboardVisible ? 78 : Math.max(insets.bottom, 12) + 86,
                  },
                ]}
                ListEmptyComponent={
                  !isLoading && !isSearching ? (
                    <Text style={[styles.emptyText, { color: theme.textTertiary }]}>
                      {searchQuery.trim() ? '无匹配会话' : '暂无历史会话'}
                    </Text>
                  ) : undefined
                }
                renderItem={({ item }) => (
                  <ConversationRow
                    item={item}
                    isActive={!isSearchMode && activeScreen === 'chat' && item.id === activeConversationId}
                    isSearchMode={isSearchMode}
                    onSelect={onSelectConversation}
                    onLongPress={onLongPressConversation}
                  />
                )}
              />
            </BlurTargetView>

            {/* Top Bar: Brand + Frosted New Chat circle (hidden during full-screen search) */}
            {!isSearchMode ? (
              <View
                pointerEvents="box-none"
                style={[
                  styles.topBar,
                  { paddingTop: insets.top + 10, backgroundColor: theme.drawerBg },
                ]}
              >
                <View style={styles.brandRow}>
                  <View style={[styles.avatar, { backgroundColor: theme.primaryButtonBg }]}>
                    <Text style={[styles.avatarText, { color: theme.primaryButtonText }]}>Q</Text>
                  </View>
                  <Text style={[styles.brandTitle, { color: theme.textHeading }]}>Quick Chat</Text>
                </View>

                <GlassIconButton
                  size={42}
                  strong
                  onPress={onNewChat}
                  accessibilityLabel="新对话"
                >
                  <MessageSquarePlus size={19} color={theme.iconPrimary} strokeWidth={1.95} />
                </GlassIconButton>
              </View>
            ) : null}

            {/* Bottom Frosted-Glass Row:
                Normal: [Settings] [Search Pill] [Theme]
                Search: [Search Pill (expanded)] [×] */}
            <View pointerEvents="box-none" style={styles.bottomWrap}>
              <EdgeScrim position="drawerBottom" height={bottomScrimHeight} />
              <View
                style={[
                  styles.bottomRow,
                  {
                    paddingHorizontal: isSearchMode ? 16 : 14,
                    paddingBottom: bottomRowPaddingBottom,
                  },
                ]}
              >
                {!isSearchMode ? (
                  <GlassIconButton
                    key="settings"
                    size={46}
                    strong
                    onPress={onOpenSettings}
                    accessibilityLabel="设置"
                  >
                    <Settings size={19} color={theme.iconPrimary} strokeWidth={1.9} />
                  </GlassIconButton>
                ) : null}

                <Pressable
                  key="search-pill"
                  style={styles.searchPillWrap}
                  onPress={() => {
                    if (!isSearchMode) onSearchModeChange(true);
                    searchInputRef.current?.focus();
                  }}
                >
                  <GlassSurface
                    borderRadius={24}
                    strong
                    style={styles.searchPill}
                    contentStyle={styles.searchContent}
                  >
                    <Search
                      size={17}
                      color={isSearchMode ? theme.textTertiary : theme.iconPrimary}
                      strokeWidth={2}
                    />
                    <TextInput
                      ref={searchInputRef}
                      value={searchQuery}
                      onChangeText={onSearchChange}
                      onFocus={() => {
                        if (!isSearchMode) onSearchModeChange(true);
                      }}
                      placeholder="搜索"
                      placeholderTextColor={theme.textPlaceholder}
                      style={[styles.searchInput, { color: theme.textPrimary }]}
                      returnKeyType="search"
                      onSubmitEditing={() => {
                        // 提交搜索后收起输入法，保留搜索结果视图
                        searchInputRef.current?.blur();
                        Keyboard.dismiss();
                      }}
                      autoCorrect={false}
                    />
                    {isSearchMode && searchQuery.length > 0 ? (
                      <Pressable onPress={() => onSearchChange('')} hitSlop={8}>
                        <X size={15} color={theme.textTertiary} strokeWidth={2} />
                      </Pressable>
                    ) : null}
                  </GlassSurface>
                </Pressable>

                {isSearchMode ? (
                  <GlassIconButton
                    key="close-search"
                    size={46}
                    strong
                    onPress={handleExitSearch}
                    accessibilityLabel="退出搜索"
                  >
                    <X size={20} color={theme.iconPrimary} strokeWidth={2} />
                  </GlassIconButton>
                ) : (
                  <GlassIconButton
                    key="theme"
                    size={46}
                    strong
                    onPress={() => {
                      Haptics.selectionAsync().catch(() => {});
                      toggleMode();
                    }}
                    accessibilityLabel="切换主题"
                  >
                    {mode === 'dark' ? (
                      <Sun size={19} color={theme.iconPrimary} strokeWidth={1.9} />
                    ) : (
                      <Moon size={19} color={theme.iconPrimary} strokeWidth={1.9} />
                    )}
                  </GlassIconButton>
                )}
              </View>
            </View>
          </BlurTargetProvider>
        </View>
      </View>
    );
  },
);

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
  topBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 10,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingBottom: 10,
  },
  brandRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 11,
  },
  avatar: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: {
    fontSize: 16,
    fontWeight: '700',
  },
  brandTitle: {
    fontSize: 17,
    fontWeight: '600',
    letterSpacing: -0.2,
  },
  listContent: {
    paddingHorizontal: 10,
  },
  searchListContent: {
    paddingHorizontal: 12,
  },
  listHeader: {
    paddingBottom: 4,
  },
  searchListHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    paddingTop: 4,
    paddingBottom: 12,
  },
  searchSectionTitle: {
    fontSize: 16.5,
    fontWeight: '600',
    letterSpacing: -0.2,
  },
  navGroup: {
    paddingHorizontal: 2,
    gap: 2,
  },
  navRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingHorizontal: 10,
    height: 46,
    borderRadius: 14,
  },
  navIcon: {
    width: 22,
    alignItems: 'center',
  },
  navLabel: {
    fontSize: 16,
  },
  historyHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    marginTop: 22,
    marginBottom: 8,
  },
  sectionLabel: {
    fontSize: 13.5,
    fontWeight: '500',
  },
  convRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    height: 46,
    borderRadius: 14,
    marginBottom: 2,
    gap: 8,
  },
  convTitle: {
    flex: 1,
    fontSize: 15.5,
  },
  searchConvRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    height: 48,
    borderRadius: 14,
    marginBottom: 2,
    gap: 8,
  },
  searchConvTitle: {
    flex: 1,
    fontSize: 16,
  },
  emptyText: {
    fontSize: 14,
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  bottomWrap: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 20,
  },
  bottomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingTop: 6,
  },
  searchPillWrap: {
    flex: 1,
  },
  searchPill: {
    height: 46,
  },
  searchContent: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    gap: 8,
  },
  searchInput: {
    flex: 1,
    fontSize: 15.5,
    paddingVertical: 0,
  },
});
