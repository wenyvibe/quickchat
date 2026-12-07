import React, { useRef } from 'react';
import {
  ActivityIndicator,
  FlatList,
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
import { useAppTheme } from '../theme/ThemeContext';
import type { AppScreen, ConversationSummary, UUID } from '../types';
import { EdgeScrim } from './EdgeScrim';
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
  isLoading: boolean;
  isSearching: boolean;
  onSearchChange: (q: string) => void;
  onSelectConversation: (id: UUID) => void;
  onLongPressConversation: (conv: ConversationSummary) => void;
  onNewChat: () => void;
  onSelectMainPage: (page: 'skills' | 'memory' | 'models') => void;
  onOpenSettings: () => void;
}

/**
 * Left sliding drawer matching reference Image 1:
 * - Top: Minimal brand mark + floating circular frosted-glass New Chat button
 * - Nav items: Top-level main views ONLY (Skills, 记忆, 模型) with active pill highlight
 * - History: "历史会话" + clean single-line conversation rows
 * - Bottom: Symmetrical frosted-glass bar: [Settings circle] [Search pill] [Theme circle]
 */
export const DrawerPanel: React.FC<DrawerPanelProps> = React.memo(
  ({
    activeScreen,
    conversations,
    activeConversationId,
    searchQuery,
    isLoading,
    isSearching,
    onSearchChange,
    onSelectConversation,
    onLongPressConversation,
    onNewChat,
    onSelectMainPage,
    onOpenSettings,
  }) => {
    const { theme, mode, toggleMode } = useAppTheme();
    const insets = useSafeAreaInsets();
    const drawerBlurRef: BlurTargetRef = useRef(null);

    const navItems: Array<{
      key: 'skills' | 'memory' | 'models';
      label: string;
      icon: React.ReactNode;
    }> = [
      { key: 'skills', label: 'Skills', icon: <Plug size={19} color={theme.iconPrimary} strokeWidth={1.9} /> },
      { key: 'memory', label: '记忆', icon: <Brain size={19} color={theme.iconPrimary} strokeWidth={1.9} /> },
      { key: 'models', label: '模型', icon: <Cpu size={19} color={theme.iconPrimary} strokeWidth={1.9} /> },
    ];

    const renderHeader = () => (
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
            {searchQuery.trim() ? '搜索结果' : '历史会话'}
          </Text>
          {(isLoading || isSearching) ? (
            <ActivityIndicator size="small" color={theme.textTertiary} />
          ) : null}
        </View>
      </View>
    );

    return (
      <View style={[styles.root, { backgroundColor: theme.drawerBg }]}>
        <BlurTargetProvider value={drawerBlurRef}>
          <BlurTargetView ref={drawerBlurRef} style={styles.flex}>
            <FlatList
              data={conversations}
              keyExtractor={(item) => item.id}
              ListHeaderComponent={renderHeader}
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled"
              contentContainerStyle={[
                styles.listContent,
                {
                  paddingTop: insets.top + 70,
                  paddingBottom: Math.max(insets.bottom, 12) + 86,
                },
              ]}
              ListEmptyComponent={
                !isLoading && !isSearching ? (
                  <Text style={[styles.emptyText, { color: theme.textTertiary }]}>
                    {searchQuery.trim() ? '无匹配会话' : '暂无历史会话'}
                  </Text>
                ) : undefined
              }
              renderItem={({ item }) => {
                const isActive = activeScreen === 'chat' && item.id === activeConversationId;
                return (
                  <Pressable
                    onPress={() => onSelectConversation(item.id)}
                    onLongPress={() => {
                      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium).catch(() => {});
                      onLongPressConversation(item);
                    }}
                    delayLongPress={340}
                    style={({ pressed }) => [
                      styles.convRow,
                      isActive && { backgroundColor: theme.drawerActiveItem },
                      !isActive && pressed && { backgroundColor: theme.drawerActiveItem, opacity: 0.7 },
                    ]}
                  >
                    <Text
                      numberOfLines={1}
                      style={[
                        styles.convTitle,
                        {
                          color: theme.textPrimary,
                          fontWeight: isActive ? '500' : '400',
                        },
                      ]}
                    >
                      {item.title || '新对话'}
                    </Text>
                    {item.pinned ? (
                      <Pin size={13} color={theme.textTertiary} strokeWidth={2} />
                    ) : null}
                  </Pressable>
                );
              }}
            />
          </BlurTargetView>

          {/* Top Bar: Brand + Frosted New Chat circle */}
          <View
            pointerEvents="box-none"
            style={[styles.topBar, { paddingTop: insets.top + 10, backgroundColor: theme.drawerBg }]}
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

          {/* Bottom Symmetrical Frosted-Glass Row: [Settings] [Search Pill] [Theme] */}
          <View pointerEvents="box-none" style={styles.bottomWrap}>
            <EdgeScrim position="drawerBottom" height={insets.bottom + 82} />
            <View
              style={[
                styles.bottomRow,
                { paddingBottom: Math.max(insets.bottom, 12) + 8 },
              ]}
            >
              <GlassIconButton
                size={46}
                strong
                onPress={onOpenSettings}
                accessibilityLabel="设置"
              >
                <Settings size={19} color={theme.iconPrimary} strokeWidth={1.9} />
              </GlassIconButton>

              <GlassSurface
                borderRadius={23}
                strong
                style={styles.searchPill}
                contentStyle={styles.searchContent}
              >
                <Search size={17} color={theme.iconPrimary} strokeWidth={2} />
                <TextInput
                  value={searchQuery}
                  onChangeText={onSearchChange}
                  placeholder="搜索"
                  placeholderTextColor={theme.textPlaceholder}
                  style={[styles.searchInput, { color: theme.textPrimary }]}
                  returnKeyType="search"
                  autoCorrect={false}
                />
                {searchQuery.length > 0 ? (
                  <Pressable onPress={() => onSearchChange('')} hitSlop={8}>
                    <X size={15} color={theme.textTertiary} strokeWidth={2} />
                  </Pressable>
                ) : null}
              </GlassSurface>

              <GlassIconButton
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
            </View>
          </View>
        </BlurTargetProvider>
      </View>
    );
  },
);

const styles = StyleSheet.create({
  root: {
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
  listHeader: {
    paddingBottom: 4,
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
    paddingHorizontal: 14,
    paddingTop: 6,
  },
  searchPill: {
    flex: 1,
    height: 46,
  },
  searchContent: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 13,
    gap: 8,
  },
  searchInput: {
    flex: 1,
    fontSize: 15,
    paddingVertical: 0,
  },
});
