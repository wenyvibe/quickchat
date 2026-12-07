import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Menu, MessageSquarePlus, MoreVertical } from 'lucide-react-native';
import { useAppTheme } from '../theme/ThemeContext';
import { effortLabel } from '../utils/thinking';
import { EdgeScrim } from './EdgeScrim';
import { GlassIconButton, GlassSurface } from './GlassSurface';

interface ChatHeaderProps {
  modelLabel: string;
  thinkingEfforts: string[] | null;
  thinkingLevel: string | null;
  defaultThinkingEffort?: string | null;
  onOpenDrawer: () => void;
  onPressModel: () => void;
  onPressThinking: () => void;
  onNewChat: () => void;
  onOpenMore: () => void;
}

/**
 * Floating translucent frosted-glass header matching reference Image 2:
 * [Menu Circle]  [Model + Thinking Pill]          [NewChat | More Pill]
 */
export const ChatHeader: React.FC<ChatHeaderProps> = React.memo(
  ({
    modelLabel,
    thinkingEfforts,
    thinkingLevel,
    defaultThinkingEffort,
    onOpenDrawer,
    onPressModel,
    onPressThinking,
    onNewChat,
    onOpenMore,
  }) => {
    const { theme } = useAppTheme();
    const insets = useSafeAreaInsets();
    const showThinking = Boolean(thinkingEfforts && thinkingEfforts.length > 0);
    const activeEffortText = effortLabel(thinkingLevel ?? defaultThinkingEffort);

    return (
      <View pointerEvents="box-none" style={styles.wrapper}>
        <EdgeScrim position="top" height={insets.top + 68} />
        <View style={[styles.row, { paddingTop: insets.top + 8 }]}>
          <View style={styles.leftGroup}>
            <GlassIconButton size={42} onPress={onOpenDrawer} accessibilityLabel="打开侧边栏">
              <Menu size={20} color={theme.iconPrimary} strokeWidth={2} />
            </GlassIconButton>

            <GlassSurface
              borderRadius={21}
              style={styles.modePill}
              contentStyle={styles.modePillContent}
            >
              <Pressable
                onPress={onPressModel}
                style={({ pressed }) => [styles.modeTap, { opacity: pressed ? 0.6 : 1 }]}
              >
                <Text
                  numberOfLines={1}
                  style={[styles.modelText, { color: theme.textHeading }]}
                >
                  {modelLabel}
                </Text>
              </Pressable>

              {showThinking ? (
                <Pressable
                  onPress={onPressThinking}
                  style={({ pressed }) => [styles.thinkingTap, { opacity: pressed ? 0.6 : 1 }]}
                >
                  <Text
                    numberOfLines={1}
                    style={[styles.thinkingText, { color: theme.textTertiary }]}
                  >
                    {activeEffortText}
                  </Text>
                </Pressable>
              ) : null}
            </GlassSurface>
          </View>

          <GlassSurface
            borderRadius={21}
            style={styles.rightPill}
            contentStyle={styles.rightPillContent}
          >
            <Pressable
              onPress={onNewChat}
              hitSlop={6}
              accessibilityLabel="新对话"
              style={({ pressed }) => [styles.rightIconBtn, { opacity: pressed ? 0.55 : 1 }]}
            >
              <MessageSquarePlus size={19} color={theme.iconPrimary} strokeWidth={1.95} />
            </Pressable>
            <Pressable
              onPress={onOpenMore}
              hitSlop={6}
              accessibilityLabel="更多"
              style={({ pressed }) => [styles.rightIconBtn, { opacity: pressed ? 0.55 : 1 }]}
            >
              <MoreVertical size={19} color={theme.iconPrimary} strokeWidth={1.95} />
            </Pressable>
          </GlassSurface>
        </View>
      </View>
    );
  },
);

const styles = StyleSheet.create({
  wrapper: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    zIndex: 20,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingBottom: 8,
    gap: 10,
  },
  leftGroup: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minWidth: 0,
  },
  modePill: {
    height: 42,
    maxWidth: '76%',
  },
  modePillContent: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 14,
    gap: 10,
  },
  modeTap: {
    flexShrink: 1,
    justifyContent: 'center',
    height: '100%',
  },
  modelText: {
    fontSize: 15,
    fontWeight: '600',
    letterSpacing: -0.1,
  },
  thinkingTap: {
    flexShrink: 0,
    justifyContent: 'center',
    height: '100%',
    paddingLeft: 2,
  },
  thinkingText: {
    fontSize: 14.5,
    fontWeight: '500',
  },
  rightPill: {
    height: 42,
    flexShrink: 0,
  },
  rightPillContent: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 6,
    gap: 2,
  },
  rightIconBtn: {
    width: 36,
    height: 38,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
