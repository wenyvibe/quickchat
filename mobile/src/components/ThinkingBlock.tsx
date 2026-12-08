import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import Animated, {
  cancelAnimation,
  Easing,
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withSpring,
  withTiming,
} from 'react-native-reanimated';
import Svg, { Circle, Line, Path } from 'react-native-svg';
import { ChevronDown } from 'lucide-react-native';
import { useAppTheme } from '../theme/ThemeContext';
import type { MessageActivity, MessageStatus } from '../types';
import { extractFallbackThinkingSummary, formatThinkingDuration } from '../utils/thinking';
import { MarkdownView } from './MarkdownView';

export type BotFaceState = 'thinking' | 'tool' | 'done' | 'error';

interface ThinkingBlockProps {
  reasoning: string;
  isLive: boolean;
  activity?: MessageActivity | null;
  summary?: string | null;
  durationMs?: number | null;
  status?: MessageStatus;
}

const MAX_CARD_BODY_HEIGHT = 240;
const CARD_HEADER_HEIGHT = 34;

/**
 * Grok-bot 风格的圆形小圆脸动态表情：
 * - thinking: 轻盈漂浮 + 左右环顾与自然眨眼 + 外圈轻柔旋转光弧
 * - tool: 扫描式左右摆动 + 快速扫视双眼 + 强调色旋转光弧
 * - done: 弹性弹出 + 弯弯开心笑眼（◠ ◠）与微笑嘴角（◡）
 * - error: 平静中性表情
 */
export const BotFace: React.FC<{ state: BotFaceState }> = React.memo(({ state }) => {
  const { theme } = useAppTheme();
  const isThinking = state === 'thinking';
  const isTool = state === 'tool';
  const isDone = state === 'done';
  const isLive = isThinking || isTool;

  const orbit = useSharedValue(0);
  const headY = useSharedValue(0);
  const headX = useSharedValue(0);
  const headTilt = useSharedValue(0);
  const headScale = useSharedValue(1);
  const eyeX = useSharedValue(0);
  const eyeY = useSharedValue(0);
  const blinkY = useSharedValue(1);

  useEffect(() => {
    cancelAnimation(orbit);
    cancelAnimation(headY);
    cancelAnimation(headX);
    cancelAnimation(headTilt);
    cancelAnimation(headScale);
    cancelAnimation(eyeX);
    cancelAnimation(eyeY);
    cancelAnimation(blinkY);

    orbit.value = 0;
    headY.value = 0;
    headX.value = 0;
    headTilt.value = 0;
    eyeX.value = 0;
    eyeY.value = 0;
    blinkY.value = 1;

    if (isThinking) {
      headScale.value = 1;
      orbit.value = withRepeat(
        withTiming(360, { duration: 2200, easing: Easing.linear }),
        -1,
        false,
      );
      headY.value = withRepeat(
        withSequence(
          withTiming(-1.1, { duration: 1100, easing: Easing.inOut(Easing.ease) }),
          withTiming(0, { duration: 1100, easing: Easing.inOut(Easing.ease) }),
        ),
        -1,
        false,
      );
      headTilt.value = withRepeat(
        withSequence(
          withTiming(-3.5, { duration: 900, easing: Easing.inOut(Easing.ease) }),
          withTiming(3.2, { duration: 1000, easing: Easing.inOut(Easing.ease) }),
          withTiming(0, { duration: 900, easing: Easing.inOut(Easing.ease) }),
        ),
        -1,
        false,
      );
      eyeX.value = withRepeat(
        withSequence(
          withDelay(450, withTiming(1.3, { duration: 420, easing: Easing.inOut(Easing.ease) })),
          withDelay(520, withTiming(-1.3, { duration: 500, easing: Easing.inOut(Easing.ease) })),
          withDelay(520, withTiming(0, { duration: 420, easing: Easing.inOut(Easing.ease) })),
        ),
        -1,
        false,
      );
      eyeY.value = withRepeat(
        withSequence(
          withDelay(450, withTiming(-0.45, { duration: 420, easing: Easing.inOut(Easing.ease) })),
          withDelay(1020, withTiming(0, { duration: 420, easing: Easing.inOut(Easing.ease) })),
        ),
        -1,
        false,
      );
      blinkY.value = withRepeat(
        withSequence(
          withDelay(2200, withTiming(0.14, { duration: 95, easing: Easing.ease })),
          withTiming(1, { duration: 110, easing: Easing.ease }),
        ),
        -1,
        false,
      );
    } else if (isTool) {
      headScale.value = 1;
      orbit.value = withRepeat(
        withTiming(360, { duration: 1300, easing: Easing.linear }),
        -1,
        false,
      );
      headX.value = withRepeat(
        withSequence(
          withTiming(-1.0, { duration: 450, easing: Easing.inOut(Easing.ease) }),
          withTiming(1.0, { duration: 900, easing: Easing.inOut(Easing.ease) }),
          withTiming(0, { duration: 450, easing: Easing.inOut(Easing.ease) }),
        ),
        -1,
        false,
      );
      headTilt.value = withRepeat(
        withSequence(
          withTiming(-4.5, { duration: 450, easing: Easing.inOut(Easing.ease) }),
          withTiming(4.5, { duration: 900, easing: Easing.inOut(Easing.ease) }),
          withTiming(0, { duration: 450, easing: Easing.inOut(Easing.ease) }),
        ),
        -1,
        false,
      );
      eyeX.value = withRepeat(
        withSequence(
          withTiming(-1.5, { duration: 420, easing: Easing.inOut(Easing.ease) }),
          withTiming(1.5, { duration: 680, easing: Easing.inOut(Easing.ease) }),
        ),
        -1,
        true,
      );
      blinkY.value = withRepeat(
        withSequence(
          withDelay(1800, withTiming(0.16, { duration: 85, easing: Easing.ease })),
          withTiming(1, { duration: 95, easing: Easing.ease }),
        ),
        -1,
        false,
      );
    } else if (isDone) {
      headScale.value = 0.82;
      headScale.value = withSpring(1, { damping: 12, stiffness: 280, mass: 0.7 });
    } else {
      headScale.value = 1;
    }

    return () => {
      cancelAnimation(orbit);
      cancelAnimation(headY);
      cancelAnimation(headX);
      cancelAnimation(headTilt);
      cancelAnimation(headScale);
      cancelAnimation(eyeX);
      cancelAnimation(eyeY);
      cancelAnimation(blinkY);
    };
  }, [isThinking, isTool, isDone, orbit, headY, headX, headTilt, headScale, eyeX, eyeY, blinkY]);

  const orbitStyle = useAnimatedStyle(() => ({
    transform: [{ rotate: `${orbit.value}deg` }],
  }));

  const headStyle = useAnimatedStyle(() => ({
    transform: [
      { translateX: headX.value },
      { translateY: headY.value },
      { rotate: `${headTilt.value}deg` },
      { scale: headScale.value },
    ],
  }));

  const eyesOffsetStyle = useAnimatedStyle(() => ({
    transform: [{ translateX: eyeX.value }, { translateY: eyeY.value }],
  }));

  const blinkStyle = useAnimatedStyle(() => ({
    transform: [{ scaleY: blinkY.value }],
  }));

  const faceFill = theme.textPrimary;
  const featureColor = theme.bg;
  const orbitColor = isTool ? theme.accentBlue : theme.textTertiary;

  return (
    <View style={styles.botBox}>
      {isLive && (
        <Animated.View style={[StyleSheet.absoluteFill, orbitStyle]} pointerEvents="none">
          <Svg width={22} height={22} viewBox="0 0 22 22">
            <Circle
              cx={11}
              cy={11}
              r={10.1}
              fill="none"
              stroke={orbitColor}
              strokeWidth={1.35}
              strokeDasharray="15 49"
              strokeLinecap="round"
              opacity={isTool ? 0.88 : 0.55}
            />
          </Svg>
        </Animated.View>
      )}

      <Animated.View
        style={[
          styles.botHead,
          {
            backgroundColor: faceFill,
            opacity: isDone ? 0.9 : isLive ? 0.95 : 0.65,
          },
          headStyle,
        ]}
      >
        {isThinking && (
          <Animated.View style={[styles.faceContent, eyesOffsetStyle]}>
            <Animated.View style={[styles.eyesRow, blinkStyle]}>
              <View style={[styles.thinkEye, { backgroundColor: featureColor }]} />
              <View style={[styles.thinkEye, { backgroundColor: featureColor }]} />
            </Animated.View>
            <View style={[styles.thinkMouth, { backgroundColor: featureColor }]} />
          </Animated.View>
        )}

        {isTool && (
          <Animated.View style={[styles.faceContent, eyesOffsetStyle]}>
            <Animated.View style={[styles.eyesRow, blinkStyle]}>
              <View style={[styles.toolEye, { backgroundColor: featureColor }]} />
              <View style={[styles.toolEye, { backgroundColor: featureColor }]} />
            </Animated.View>
            <View style={[styles.toolMouth, { backgroundColor: featureColor }]} />
          </Animated.View>
        )}

        {isDone && (
          <Svg width={18} height={18} viewBox="0 0 18 18">
            <Path
              d="M4.2 8.2 Q5.8 5.9 7.4 8.2"
              fill="none"
              stroke={featureColor}
              strokeWidth={1.65}
              strokeLinecap="round"
            />
            <Path
              d="M10.6 8.2 Q12.2 5.9 13.8 8.2"
              fill="none"
              stroke={featureColor}
              strokeWidth={1.65}
              strokeLinecap="round"
            />
            <Path
              d="M5.6 10.9 Q9 13.95 12.4 10.9"
              fill="none"
              stroke={featureColor}
              strokeWidth={1.65}
              strokeLinecap="round"
            />
            <Circle cx={3.6} cy={10.0} r={0.68} fill={featureColor} opacity={0.35} />
            <Circle cx={14.4} cy={10.0} r={0.68} fill={featureColor} opacity={0.35} />
          </Svg>
        )}

        {state === 'error' && (
          <Svg width={18} height={18} viewBox="0 0 18 18">
            <Circle cx={6.1} cy={7.6} r={1.1} fill={featureColor} />
            <Circle cx={11.9} cy={7.6} r={1.1} fill={featureColor} />
            <Line
              x1={6.6}
              y1={11.5}
              x2={11.4}
              y2={11.5}
              stroke={featureColor}
              strokeWidth={1.5}
              strokeLinecap="round"
            />
          </Svg>
        )}
      </Animated.View>
    </View>
  );
});

export const ThinkingIndicator: React.FC<{ label?: string; kind?: 'thinking' | 'tool' }> = ({
  label = '正在思考中',
  kind = 'thinking',
}) => {
  const { theme } = useAppTheme();
  const pulse = useSharedValue(1);

  useEffect(() => {
    pulse.value = withRepeat(
      withSequence(
        withTiming(0.5, { duration: 760, easing: Easing.inOut(Easing.ease) }),
        withTiming(1, { duration: 760, easing: Easing.inOut(Easing.ease) }),
      ),
      -1,
      false,
    );
    return () => cancelAnimation(pulse);
  }, [pulse]);

  const textStyle = useAnimatedStyle(() => ({ opacity: pulse.value }));

  return (
    <View style={styles.rowStatic}>
      <BotFace state={kind} />
      <Animated.Text
        numberOfLines={1}
        ellipsizeMode="tail"
        style={[styles.rowText, { color: theme.textSecondary }, textStyle]}
      >
        {label}
      </Animated.Text>
    </View>
  );
};

export const ThinkingBlock: React.FC<ThinkingBlockProps> = React.memo(
  ({ reasoning, isLive, activity, summary, durationMs, status }) => {
    const { theme } = useAppTheme();
    // 无论思考中还是完成态，默认均收起隐藏，点击该行描述后向下展开限高卡片
    const [expanded, setExpanded] = useState(false);
    const [hasOpened, setHasOpened] = useState(false);
    const scrollRef = useRef<React.ComponentRef<typeof ScrollView>>(null);

    const hasContent = reasoning.trim().length > 0;
    const canExpand = hasContent;

    const expandProgress = useSharedValue(0);
    const measuredBodyHeight = useSharedValue(MAX_CARD_BODY_HEIGHT);
    const livePulse = useSharedValue(1);

    useEffect(() => {
      if (isLive) {
        livePulse.value = withRepeat(
          withSequence(
            withTiming(0.5, { duration: 760, easing: Easing.inOut(Easing.ease) }),
            withTiming(1, { duration: 760, easing: Easing.inOut(Easing.ease) }),
          ),
          -1,
          false,
        );
      } else {
        cancelAnimation(livePulse);
        livePulse.value = withTiming(1, { duration: 180 });
      }
      return () => cancelAnimation(livePulse);
    }, [isLive, livePulse]);

    useEffect(() => {
      if (expanded && hasContent && !hasOpened) {
        setHasOpened(true);
      }
      expandProgress.value = withTiming(expanded ? 1 : 0, {
        duration: 260,
        easing: Easing.bezier(0.16, 1, 0.3, 1),
      });
    }, [expanded, hasContent, hasOpened, expandProgress]);

    const fallbackSummary = useMemo(
      () => (hasContent ? extractFallbackThinkingSummary(reasoning) : null),
      [hasContent, reasoning],
    );

    const faceState: BotFaceState = isLive
      ? activity?.kind === 'tool'
        ? 'tool'
        : 'thinking'
      : status === 'error'
        ? 'error'
        : 'done';

    const displayLabel = isLive
      ? activity?.label?.trim() || '正在思考中'
      : summary?.trim() || fallbackSummary || '已完成思考分析';

    const durationLabel = durationMs != null ? formatThinkingDuration(durationMs) : null;

    const liveLabelAnimStyle = useAnimatedStyle(() => ({
      opacity: livePulse.value,
    }));

    const chevronAnimStyle = useAnimatedStyle(() => ({
      transform: [{ rotate: `${interpolate(expandProgress.value, [0, 1], [0, 180])}deg` }],
    }));

    const cardCollapseStyle = useAnimatedStyle(() => {
      const targetHeight =
        Math.min(measuredBodyHeight.value, MAX_CARD_BODY_HEIGHT) + CARD_HEADER_HEIGHT + 2;
      return {
        maxHeight: interpolate(expandProgress.value, [0, 1], [0, targetHeight], Extrapolation.CLAMP),
        opacity: interpolate(expandProgress.value, [0, 0.28, 1], [0, 0.85, 1], Extrapolation.CLAMP),
        marginTop: interpolate(expandProgress.value, [0, 1], [0, 8], Extrapolation.CLAMP),
        transform: [
          {
            translateY: interpolate(expandProgress.value, [0, 1], [-8, 0], Extrapolation.CLAMP),
          },
        ],
      };
    });

    const handleToggle = () => {
      if (!canExpand) return;
      Haptics.selectionAsync().catch(() => {});
      setExpanded((prev) => !prev);
    };

    return (
      <View style={styles.container}>
        {canExpand ? (
          <Pressable
            onPress={handleToggle}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityState={{ expanded }}
            style={({ pressed }) => [
              styles.rowButton,
              pressed && { backgroundColor: theme.pillMutedBg, opacity: 0.9 },
            ]}
          >
            <BotFace state={faceState} />
            <Animated.Text
              numberOfLines={1}
              ellipsizeMode="tail"
              style={[
                styles.rowText,
                { color: isLive ? theme.textSecondary : theme.textSecondary },
                isLive ? liveLabelAnimStyle : undefined,
              ]}
            >
              {displayLabel}
            </Animated.Text>
            <Animated.View style={chevronAnimStyle}>
              <ChevronDown size={14} color={theme.textTertiary} strokeWidth={2} />
            </Animated.View>
          </Pressable>
        ) : (
          <View style={styles.rowStatic}>
            <BotFace state={faceState} />
            <Animated.Text
              numberOfLines={1}
              ellipsizeMode="tail"
              style={[styles.rowText, { color: theme.textSecondary }, liveLabelAnimStyle]}
            >
              {displayLabel}
            </Animated.Text>
          </View>
        )}

        {canExpand && hasOpened && (
          <Animated.View
            style={[styles.cardCollapseWrap, cardCollapseStyle]}
            pointerEvents={expanded ? 'auto' : 'none'}
          >
            <View
              style={[
                styles.card,
                {
                  backgroundColor: theme.isDark ? theme.cardBg : theme.codeBlockBg,
                  borderColor: theme.border,
                },
              ]}
            >
              <View style={[styles.cardHeader, { borderBottomColor: theme.hairline }]}>
                <Text style={[styles.cardHeaderTitle, { color: theme.textTertiary }]}>
                  思考与工具过程
                </Text>
                {durationLabel ? (
                  <Text style={[styles.cardHeaderMeta, { color: theme.textTertiary }]}>
                    用时 {durationLabel}
                  </Text>
                ) : null}
              </View>

              <ScrollView
                ref={scrollRef}
                style={styles.cardScroll}
                contentContainerStyle={styles.cardScrollContent}
                nestedScrollEnabled
                showsVerticalScrollIndicator
                onContentSizeChange={(_w, h) => {
                  if (h > 0) {
                    measuredBodyHeight.value = Math.min(Math.ceil(h) + 4, MAX_CARD_BODY_HEIGHT);
                  }
                  if (isLive && expanded) {
                    scrollRef.current?.scrollToEnd({ animated: false });
                  }
                }}
              >
                <MarkdownView content={reasoning} compact muted />
              </ScrollView>
            </View>
          </Animated.View>
        )}
      </View>
    );
  },
);

const styles = StyleSheet.create({
  container: {
    marginBottom: 10,
    width: '100%',
  },
  rowButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    alignSelf: 'flex-start',
    maxWidth: '100%',
    paddingVertical: 4,
    paddingHorizontal: 6,
    marginHorizontal: -6,
    borderRadius: 10,
  },
  rowStatic: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    alignSelf: 'flex-start',
    maxWidth: '100%',
    paddingVertical: 4,
  },
  rowText: {
    flexShrink: 1,
    fontSize: 13.5,
    fontWeight: '500',
    lineHeight: 20,
  },
  botBox: {
    width: 22,
    height: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  botHead: {
    width: 18,
    height: 18,
    borderRadius: 9,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  faceContent: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2.2,
  },
  eyesRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3.4,
  },
  thinkEye: {
    width: 2.1,
    height: 3.0,
    borderRadius: 1.05,
  },
  thinkMouth: {
    width: 3.2,
    height: 1.4,
    borderRadius: 0.7,
    opacity: 0.9,
  },
  toolEye: {
    width: 2.5,
    height: 2.5,
    borderRadius: 1.25,
  },
  toolMouth: {
    width: 2.1,
    height: 2.1,
    borderRadius: 1.05,
    opacity: 0.92,
  },
  cardCollapseWrap: {
    overflow: 'hidden',
    width: '100%',
  },
  card: {
    borderRadius: 14,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  cardHeader: {
    height: CARD_HEADER_HEIGHT,
    paddingHorizontal: 13,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  cardHeaderTitle: {
    fontSize: 12,
    fontWeight: '500',
  },
  cardHeaderMeta: {
    fontSize: 11.5,
  },
  cardScroll: {
    maxHeight: MAX_CARD_BODY_HEIGHT,
  },
  cardScrollContent: {
    paddingHorizontal: 13,
    paddingVertical: 10,
  },
});
