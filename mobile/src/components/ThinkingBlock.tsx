import React, { useEffect, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import { ChevronDown, ChevronRight, Sparkles } from 'lucide-react-native';
import { useAppTheme } from '../theme/ThemeContext';
import { MarkdownView } from './MarkdownView';

interface ThinkingBlockProps {
  reasoning: string;
  isLive: boolean;
  durationMs?: number | null;
}

function formatDuration(ms: number): string {
  const sec = Math.floor(ms / 1000);
  if (sec < 1) return '1 秒';
  if (sec < 60) return `${sec} 秒`;
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return s > 0 ? `${m} 分 ${s} 秒` : `${m} 分钟`;
}

export const ThinkingIndicator: React.FC<{ label?: string }> = ({ label = '正在思考' }) => {
  const { theme } = useAppTheme();
  const pulse = useSharedValue(1);

  useEffect(() => {
    pulse.value = withRepeat(
      withSequence(
        withTiming(0.42, { duration: 750, easing: Easing.inOut(Easing.ease) }),
        withTiming(1, { duration: 750, easing: Easing.inOut(Easing.ease) }),
      ),
      -1,
      false,
    );
  }, [pulse]);

  const animStyle = useAnimatedStyle(() => ({ opacity: pulse.value }));

  return (
    <Animated.View style={[styles.liveHeader, animStyle]}>
      <Sparkles size={14} color={theme.accentBlue} strokeWidth={2} />
      <Text style={[styles.headerText, { color: theme.textSecondary }]}>{label}</Text>
    </Animated.View>
  );
};

export const ThinkingBlock: React.FC<ThinkingBlockProps> = React.memo(
  ({ reasoning, isLive, durationMs }) => {
    const { theme } = useAppTheme();
    const [manualExpanded, setManualExpanded] = useState<boolean | null>(null);
    const expanded = manualExpanded ?? isLive;

    const label = isLive
      ? '正在思考'
      : durationMs != null
        ? `已思考 (${formatDuration(durationMs)})`
        : '已思考';

    return (
      <View style={styles.container}>
        {isLive ? (
          <ThinkingIndicator label={label} />
        ) : (
          <Pressable
            onPress={() => setManualExpanded(!expanded)}
            hitSlop={8}
            style={({ pressed }) => [styles.toggleBtn, { opacity: pressed ? 0.6 : 1 }]}
          >
            <Text style={[styles.headerText, { color: theme.textTertiary }]}>{label}</Text>
            {expanded ? (
              <ChevronDown size={14} color={theme.textTertiary} strokeWidth={2} />
            ) : (
              <ChevronRight size={14} color={theme.textTertiary} strokeWidth={2} />
            )}
          </Pressable>
        )}

        {expanded && reasoning.trim().length > 0 && (
          <View style={[styles.bodyWrap, { borderLeftColor: theme.border }]}>
            {isLive ? (
              <ScrollView style={styles.liveScroll} nestedScrollEnabled>
                <MarkdownView content={reasoning} compact muted />
              </ScrollView>
            ) : (
              <MarkdownView content={reasoning} compact muted />
            )}
          </View>
        )}
      </View>
    );
  },
);

const styles = StyleSheet.create({
  container: {
    marginBottom: 10,
  },
  liveHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingVertical: 3,
  },
  toggleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    alignSelf: 'flex-start',
    paddingVertical: 3,
  },
  headerText: {
    fontSize: 13.5,
    fontWeight: '500',
  },
  bodyWrap: {
    marginTop: 6,
    borderLeftWidth: 2,
    paddingLeft: 12,
  },
  liveScroll: {
    maxHeight: 200,
  },
});
