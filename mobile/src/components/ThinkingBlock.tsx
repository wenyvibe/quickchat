import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import Animated, {
  cancelAnimation,
  Easing,
  Extrapolation,
  interpolate,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from 'react-native-reanimated';
import Svg, { Line, Path } from 'react-native-svg';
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

const THINK_STOPS = [0, 0.15, 0.27, 0.34, 0.38, 0.43, 0.52, 0.62, 0.72, 0.8, 0.87, 0.94, 1] as const;
const THINK_HEAD_X = [0, 1.43, 1.71, 0.29, 0, -0.86, -1.52, -1.81, 0.86, 0.95, 0, 0, 0] as const;
const THINK_HEAD_Y = [0, -2.09, -2.57, 0.48, 1.71, -0.86, -2.09, -2.47, -0.38, -0.76, -2.57, 1.14, 0] as const;
const THINK_HEAD_ROT = [0, -10, -13, -1, 2, 6, 11, 13, -9, -11, 4, -1, 0] as const;
const THINK_HEAD_SX = [1, 0.97, 0.98, 1.02, 1.06, 0.98, 0.97, 0.98, 1.02, 1.01, 0.96, 1.05, 1] as const;
const THINK_HEAD_SY = [1, 1.03, 1.02, 0.98, 0.94, 1.02, 1.03, 1.02, 0.98, 0.99, 1.04, 0.95, 1] as const;
const THINK_EYES_X = [0, 3.33, 3.61, 0.48, 0, -1.52, -3.42, -3.61, 1.43, 1.62, 0, 0, 0] as const;
const THINK_EYES_Y = [0, -2.95, -3.23, -0.19, 0.86, -1.14, -2.85, -3.04, -0.76, -0.95, -1.71, 0.57, 0] as const;
const THINK_EYES_ROT = [0, -24, -25, -3, 0, 11, 23, 24, -7, -8, 3, 0, 0] as const;
const THINK_L_X = [0, 0.24, 0.29, 0, 0, 0.19, 0.71, 0.76, 0, 0, 0, 0, 0] as const;
const THINK_L_Y = [0, 0, 0, 0, 0, 0, 0, 0, -0.14, -0.19, 0, 0, 0] as const;
const THINK_L_SX = [1, 1.04, 1.04, 1, 1.14, 0.86, 0.6, 0.58, 1.05, 1.05, 1.05, 1.03, 1] as const;
const THINK_L_SY = [1, 1.03, 1.03, 1, 0.12, 1.04, 0.94, 0.93, 1.14, 1.15, 1.08, 0.9, 1] as const;
const THINK_R_X = [0, -0.71, -0.76, 0, 0, -0.1, -0.24, -0.29, -0.14, -0.14, 0, 0, 0] as const;
const THINK_R_Y = [0, 0, 0, 0, 0, 0, 0, 0, 0.43, 0.43, 0, 0, 0] as const;
const THINK_R_SX = [1, 0.6, 0.58, 1, 1.14, 1.03, 1.04, 1.04, 1.08, 1.08, 1.05, 1.03, 1] as const;
const THINK_R_SY = [1, 0.94, 0.93, 1, 0.12, 1.04, 1.03, 1.03, 0.52, 0.5, 1.08, 0.9, 1] as const;

const TOOL_STOPS = [0, 0.18, 0.28, 0.44, 0.6, 0.74, 0.9, 1] as const;
const TOOL_HEAD_X = [0, -2.09, -2.28, 0, 2.09, 1.81, 0, 0] as const;
const TOOL_HEAD_Y = [0, -1.52, -2.0, 1.52, -1.52, -2.57, 1.14, 0] as const;
const TOOL_HEAD_ROT = [0, 9, 11, 0, -9, -12, -2, 0] as const;
const TOOL_HEAD_SX = [1, 0.97, 0.98, 1.06, 0.97, 0.96, 1.05, 1] as const;
const TOOL_HEAD_SY = [1, 1.03, 1.02, 0.94, 1.03, 1.04, 0.95, 1] as const;
const TOOL_EYES_X = [0, -3.23, -3.52, 0, 3.23, 3.33, 0, 0] as const;
const TOOL_EYES_Y = [0, -1.52, -2.09, 0.76, -1.52, -2.95, 0.48, 0] as const;
const TOOL_EYES_ROT = [0, 16, 19, 0, -16, -23, 0, 0] as const;
const TOOL_L_X = [0, 0.76, 0.81, 0, 0.19, 0.29, 0, 0] as const;
const TOOL_L_SX = [1, 0.58, 0.56, 1.14, 1.08, 1.06, 1.04, 1] as const;
const TOOL_L_SY = [1, 0.82, 0.8, 0.2, 0.9, 1.08, 0.92, 1] as const;
const TOOL_R_X = [0, -0.19, -0.24, 0, -0.76, -0.71, 0, 0] as const;
const TOOL_R_SX = [1, 1.08, 1.08, 1.14, 0.58, 0.62, 1.04, 1] as const;
const TOOL_R_SY = [1, 0.9, 0.88, 0.2, 0.82, 0.96, 0.92, 1] as const;

const DONE_HEAD_STOPS = [0, 0.3, 0.54, 0.74, 0.88, 1] as const;
const DONE_HEAD_Y = [1.71, -3.04, 0.95, -0.86, 0.19, 0] as const;
const DONE_HEAD_ROT = [-10, 12, -6, 3, -1, 0] as const;
const DONE_HEAD_SX = [1.08, 0.94, 1.05, 0.98, 1.01, 1] as const;
const DONE_HEAD_SY = [0.92, 1.07, 0.95, 1.02, 0.99, 1] as const;

const DONE_EYES_STOPS = [0, 0.34, 0.58, 0.78, 1] as const;
const DONE_EYES_Y = [1.52, -1.43, 0.43, -0.33, 0] as const;
const DONE_EYES_SX = [0.72, 1.14, 0.95, 1.04, 1] as const;
const DONE_EYES_SY = [0.32, 1.18, 0.93, 1.05, 1] as const;

const ERROR_STOPS = [0, 0.2, 0.44, 0.68, 0.86, 1] as const;
const ERROR_HEAD_X = [0, -1.62, 1.52, -0.86, 0.38, 0] as const;
const ERROR_HEAD_ROT = [0, -10, 9, -5, 2, 0] as const;

function sampleCurve(t: number, stops: readonly number[], values: readonly number[]): number {
  'worklet';
  const last = stops.length - 1;
  if (t <= stops[0]) return values[0];
  if (t >= stops[last]) return values[last];
  for (let i = 0; i < last; i++) {
    const s0 = stops[i];
    const s1 = stops[i + 1];
    if (t <= s1) {
      const u = (t - s0) / (s1 - s0);
      const eased = u * u * (3 - 2 * u);
      return values[i] + (values[i + 1] - values[i]) * eased;
    }
  }
  return values[last];
}

/**
 * 极简球形双眼神态小圆脸（纯 2 只眼睛表达，无嘴、无外环）：
 * - thinking: 大幅度 3D 球面转动（右上/左上张望 + 边缘透视压缩）+ 弹性起伏 + 眨眼与单眼思考眯眼
 * - tool: 高频左右探查摆动 + 快速 3D 扫视双眼 + 发现目标上扬
 * - done: 弹性跃起落定 + 纯双眼弯弯微笑（◠ ◠）
 * - error: 轻柔摇头 + 纯双眼微垂致意表情（/ \）
 */
export const BotFace: React.FC<{ state: BotFaceState }> = React.memo(({ state }) => {
  const { theme } = useAppTheme();
  const reducedMotion = useReducedMotion();
  const isThinking = state === 'thinking';
  const isTool = state === 'tool';
  const isDone = state === 'done';
  const isError = state === 'error';
  const isLive = isThinking || isTool;

  const progress = useSharedValue(1);
  const mode = useSharedValue(isThinking ? 0 : isTool ? 1 : isDone ? 2 : 3);

  useEffect(() => {
    cancelAnimation(progress);
    mode.value = isThinking ? 0 : isTool ? 1 : isDone ? 2 : 3;

    if (reducedMotion) {
      progress.value = 1;
      return;
    }

    if (isThinking) {
      progress.value = 0;
      progress.value = withRepeat(
        withTiming(1, { duration: 3400, easing: Easing.linear }),
        -1,
        false,
      );
    } else if (isTool) {
      progress.value = 0;
      progress.value = withRepeat(
        withTiming(1, { duration: 1650, easing: Easing.linear }),
        -1,
        false,
      );
    } else if (isDone) {
      progress.value = 0;
      progress.value = withTiming(1, { duration: 760, easing: Easing.linear });
    } else {
      progress.value = 0;
      progress.value = withTiming(1, { duration: 520, easing: Easing.linear });
    }

    return () => {
      cancelAnimation(progress);
    };
  }, [isThinking, isTool, isDone, reducedMotion, progress, mode]);

  const headStyle = useAnimatedStyle(() => {
    const t = progress.value;
    const m = mode.value;
    if (m === 0) {
      return {
        transform: [
          { translateX: sampleCurve(t, THINK_STOPS, THINK_HEAD_X) },
          { translateY: sampleCurve(t, THINK_STOPS, THINK_HEAD_Y) },
          { rotate: `${sampleCurve(t, THINK_STOPS, THINK_HEAD_ROT)}deg` },
          { scaleX: sampleCurve(t, THINK_STOPS, THINK_HEAD_SX) },
          { scaleY: sampleCurve(t, THINK_STOPS, THINK_HEAD_SY) },
        ],
      };
    }
    if (m === 1) {
      return {
        transform: [
          { translateX: sampleCurve(t, TOOL_STOPS, TOOL_HEAD_X) },
          { translateY: sampleCurve(t, TOOL_STOPS, TOOL_HEAD_Y) },
          { rotate: `${sampleCurve(t, TOOL_STOPS, TOOL_HEAD_ROT)}deg` },
          { scaleX: sampleCurve(t, TOOL_STOPS, TOOL_HEAD_SX) },
          { scaleY: sampleCurve(t, TOOL_STOPS, TOOL_HEAD_SY) },
        ],
      };
    }
    if (m === 2) {
      return {
        transform: [
          { translateY: sampleCurve(t, DONE_HEAD_STOPS, DONE_HEAD_Y) },
          { rotate: `${sampleCurve(t, DONE_HEAD_STOPS, DONE_HEAD_ROT)}deg` },
          { scaleX: sampleCurve(t, DONE_HEAD_STOPS, DONE_HEAD_SX) },
          { scaleY: sampleCurve(t, DONE_HEAD_STOPS, DONE_HEAD_SY) },
        ],
      };
    }
    return {
      transform: [
        { translateX: sampleCurve(t, ERROR_STOPS, ERROR_HEAD_X) },
        { rotate: `${sampleCurve(t, ERROR_STOPS, ERROR_HEAD_ROT)}deg` },
      ],
    };
  });

  const eyesClusterStyle = useAnimatedStyle(() => {
    const t = progress.value;
    const m = mode.value;
    if (m === 0) {
      return {
        transform: [
          { translateX: sampleCurve(t, THINK_STOPS, THINK_EYES_X) },
          { translateY: sampleCurve(t, THINK_STOPS, THINK_EYES_Y) },
          { rotate: `${sampleCurve(t, THINK_STOPS, THINK_EYES_ROT)}deg` },
        ],
      };
    }
    if (m === 1) {
      return {
        transform: [
          { translateX: sampleCurve(t, TOOL_STOPS, TOOL_EYES_X) },
          { translateY: sampleCurve(t, TOOL_STOPS, TOOL_EYES_Y) },
          { rotate: `${sampleCurve(t, TOOL_STOPS, TOOL_EYES_ROT)}deg` },
        ],
      };
    }
    return { transform: [] };
  });

  const leftEyeStyle = useAnimatedStyle(() => {
    const t = progress.value;
    const m = mode.value;
    if (m === 0) {
      return {
        transform: [
          { translateX: sampleCurve(t, THINK_STOPS, THINK_L_X) },
          { translateY: sampleCurve(t, THINK_STOPS, THINK_L_Y) },
          { scaleX: sampleCurve(t, THINK_STOPS, THINK_L_SX) },
          { scaleY: sampleCurve(t, THINK_STOPS, THINK_L_SY) },
        ],
      };
    }
    if (m === 1) {
      return {
        transform: [
          { translateX: sampleCurve(t, TOOL_STOPS, TOOL_L_X) },
          { scaleX: sampleCurve(t, TOOL_STOPS, TOOL_L_SX) },
          { scaleY: sampleCurve(t, TOOL_STOPS, TOOL_L_SY) },
        ],
      };
    }
    return { transform: [] };
  });

  const rightEyeStyle = useAnimatedStyle(() => {
    const t = progress.value;
    const m = mode.value;
    if (m === 0) {
      return {
        transform: [
          { translateX: sampleCurve(t, THINK_STOPS, THINK_R_X) },
          { translateY: sampleCurve(t, THINK_STOPS, THINK_R_Y) },
          { scaleX: sampleCurve(t, THINK_STOPS, THINK_R_SX) },
          { scaleY: sampleCurve(t, THINK_STOPS, THINK_R_SY) },
        ],
      };
    }
    if (m === 1) {
      return {
        transform: [
          { translateX: sampleCurve(t, TOOL_STOPS, TOOL_R_X) },
          { scaleX: sampleCurve(t, TOOL_STOPS, TOOL_R_SX) },
          { scaleY: sampleCurve(t, TOOL_STOPS, TOOL_R_SY) },
        ],
      };
    }
    return { transform: [] };
  });

  const smileEyesStyle = useAnimatedStyle(() => {
    const t = progress.value;
    if (mode.value !== 2) return { transform: [] };
    return {
      transform: [
        { translateY: sampleCurve(t, DONE_EYES_STOPS, DONE_EYES_Y) },
        { scaleX: sampleCurve(t, DONE_EYES_STOPS, DONE_EYES_SX) },
        { scaleY: sampleCurve(t, DONE_EYES_STOPS, DONE_EYES_SY) },
      ],
    };
  });

  const faceFill = theme.textPrimary;
  const featureColor = theme.bg;

  return (
    <View style={styles.botBox}>
      <Animated.View
        style={[
          styles.botHead,
          {
            backgroundColor: faceFill,
            opacity: isLive ? 0.98 : isDone ? 0.92 : 0.64,
          },
          headStyle,
        ]}
      >
        {isLive && (
          <Animated.View style={[styles.eyesRow, eyesClusterStyle]}>
            <Animated.View
              style={[
                isTool ? styles.toolEye : styles.thinkEye,
                { backgroundColor: featureColor },
                leftEyeStyle,
              ]}
            />
            <Animated.View
              style={[
                isTool ? styles.toolEye : styles.thinkEye,
                { backgroundColor: featureColor },
                rightEyeStyle,
              ]}
            />
          </Animated.View>
        )}

        {isDone && (
          <Animated.View style={smileEyesStyle}>
            <Svg width={19} height={19} viewBox="2 2 20 20">
              <Path
                d="M5.4 13.2 Q7.6 7.4 9.8 13.2"
                fill="none"
                stroke={featureColor}
                strokeWidth={2.35}
                strokeLinecap="round"
              />
              <Path
                d="M14.2 13.2 Q16.4 7.4 18.6 13.2"
                fill="none"
                stroke={featureColor}
                strokeWidth={2.35}
                strokeLinecap="round"
              />
            </Svg>
          </Animated.View>
        )}

        {isError && (
          <Svg width={19} height={19} viewBox="2 2 20 20">
            <Line
              x1={6.94}
              y1={12.28}
              x2={8.86}
              y2={11.72}
              stroke={featureColor}
              strokeWidth={2.0}
              strokeLinecap="round"
            />
            <Line
              x1={15.14}
              y1={11.72}
              x2={17.06}
              y2={12.28}
              stroke={featureColor}
              strokeWidth={2.0}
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
    overflow: 'visible',
  },
  botHead: {
    width: 19,
    height: 19,
    borderRadius: 9.5,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  eyesRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3.2,
    marginTop: -0.6,
  },
  thinkEye: {
    width: 2.85,
    height: 5.3,
    borderRadius: 1.425,
  },
  toolEye: {
    width: 2.85,
    height: 4.95,
    borderRadius: 1.425,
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
