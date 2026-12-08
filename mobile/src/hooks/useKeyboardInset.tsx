import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  AppState,
  Keyboard,
  LayoutAnimation,
  Platform,
  StyleSheet,
  View,
  type KeyboardEvent,
  type LayoutChangeEvent,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

export interface KeyboardInsetState {
  /**
   * Effective bottom inset (in dp) to pad full-screen containers so their content
   * sits flush above the soft keyboard. Accounts for Android edge-to-edge insets
   * and subtracts any native adjustResize shrink so padding is never doubled.
   */
  keyboardHeight: number;
  /** True while the soft keyboard is visibly covering part of the bottom screen. */
  isKeyboardVisible: boolean;
}

const KeyboardInsetContext = createContext<KeyboardInsetState>({
  keyboardHeight: 0,
  isKeyboardVisible: false,
});

function computeInitialMetrics(insetsBottom: number): {
  rawImeBottom: number;
  visible: boolean;
} {
  if (!Keyboard.isVisible()) {
    return { rawImeBottom: 0, visible: false };
  }
  const metrics = Keyboard.metrics();
  const h = metrics?.height ?? 0;
  if (h <= 0) {
    return { rawImeBottom: 0, visible: false };
  }
  const rawImeBottom = Platform.OS === 'android' ? h + insetsBottom : h;
  return { rawImeBottom, visible: true };
}

/**
 * Root-level keyboard inset tracker.
 *
 * On Android with `edgeToEdgeEnabled=true`, React Native's built-in `KeyboardAvoidingView`
 * frequently breaks inside drawers, modals, and edge-to-edge screens. ReactRootView emits
 * `endCoordinates.height = imeInsets.bottom - systemBars.bottom`, so adding `insets.bottom`
 * recovers the exact physical IME bottom inset; subtracting any native root-view height
 * shrink guarantees zero double-padding on older Android / split-screen modes too.
 */
export const KeyboardInsetProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const insets = useSafeAreaInsets();
  const insetsBottomRef = useRef(insets.bottom);
  insetsBottomRef.current = insets.bottom;

  const initial = computeInitialMetrics(insets.bottom);
  const rawImeBottomRef = useRef(initial.rawImeBottom);
  const isVisibleRef = useRef(initial.visible);
  const closedRootHeightRef = useRef(0);
  const currentRootHeightRef = useRef(0);

  const [state, setState] = useState<KeyboardInsetState>({
    keyboardHeight: initial.rawImeBottom,
    isKeyboardVisible: initial.visible,
  });

  const syncEffectiveInset = useCallback(() => {
    const visible = isVisibleRef.current;
    if (!visible || rawImeBottomRef.current <= 0) {
      setState((prev) =>
        prev.keyboardHeight === 0 && !prev.isKeyboardVisible
          ? prev
          : { keyboardHeight: 0, isKeyboardVisible: false },
      );
      return;
    }

    const closedH = closedRootHeightRef.current;
    const currentH = currentRootHeightRef.current;
    const nativeShrink = closedH > 0 && currentH > 0 ? Math.max(0, closedH - currentH) : 0;
    const nextHeight = Math.max(0, Math.round(rawImeBottomRef.current - nativeShrink));

    setState((prev) =>
      prev.keyboardHeight === nextHeight && prev.isKeyboardVisible
        ? prev
        : { keyboardHeight: nextHeight, isKeyboardVisible: true },
    );
  }, []);

  // Keep effective inset updated if system bottom navigation inset changes dynamically
  useEffect(() => {
    if (Platform.OS === 'android' && isVisibleRef.current) {
      const metrics = Keyboard.metrics();
      const h = metrics?.height ?? 0;
      if (h > 0) {
        rawImeBottomRef.current = h + insets.bottom;
        syncEffectiveInset();
      }
    }
  }, [insets.bottom, syncEffectiveInset]);

  useEffect(() => {
    const scheduleIosAnimation = (event: KeyboardEvent) => {
      if (Platform.OS !== 'ios') return;
      const duration = event.duration && event.duration > 10 ? event.duration : 220;
      const easingType =
        event.easing && event.easing in LayoutAnimation.Types
          ? LayoutAnimation.Types[event.easing as keyof typeof LayoutAnimation.Types]
          : LayoutAnimation.Types.keyboard;
      LayoutAnimation.configureNext({
        duration,
        update: { duration, type: easingType },
      });
    };

    const handleShow = (event: KeyboardEvent) => {
      const reportedHeight = event.endCoordinates?.height ?? 0;
      const effectiveReportedHeight =
        Platform.OS === 'ios' &&
        closedRootHeightRef.current > 0 &&
        typeof event.endCoordinates?.screenY === 'number'
          ? Math.max(0, closedRootHeightRef.current - event.endCoordinates.screenY)
          : reportedHeight;

      if (effectiveReportedHeight <= 0) {
        rawImeBottomRef.current = 0;
        isVisibleRef.current = false;
        scheduleIosAnimation(event);
        syncEffectiveInset();
        return;
      }

      scheduleIosAnimation(event);
      isVisibleRef.current = true;
      rawImeBottomRef.current =
        Platform.OS === 'android'
          ? effectiveReportedHeight + insetsBottomRef.current
          : effectiveReportedHeight;
      syncEffectiveInset();
    };

    const handleHide = (event: KeyboardEvent) => {
      scheduleIosAnimation(event);
      isVisibleRef.current = false;
      rawImeBottomRef.current = 0;
      syncEffectiveInset();
    };

    const subs =
      Platform.OS === 'ios'
        ? [
            Keyboard.addListener('keyboardWillShow', handleShow),
            Keyboard.addListener('keyboardWillChangeFrame', handleShow),
            Keyboard.addListener('keyboardWillHide', handleHide),
            Keyboard.addListener('keyboardDidHide', handleHide),
          ]
        : [
            Keyboard.addListener('keyboardDidShow', handleShow),
            Keyboard.addListener('keyboardDidHide', handleHide),
          ];

    const appStateSub = AppState.addEventListener('change', (nextState) => {
      if (nextState === 'active' && !Keyboard.isVisible() && isVisibleRef.current) {
        isVisibleRef.current = false;
        rawImeBottomRef.current = 0;
        syncEffectiveInset();
      }
    });

    return () => {
      subs.forEach((s) => s.remove());
      appStateSub.remove();
    };
  }, [syncEffectiveInset]);

  const handleRootLayout = useCallback(
    (e: LayoutChangeEvent) => {
      const h = e.nativeEvent.layout.height;
      if (h <= 0) return;
      currentRootHeightRef.current = h;
      if (!isVisibleRef.current || h > closedRootHeightRef.current) {
        closedRootHeightRef.current = h;
      }
      if (isVisibleRef.current) {
        syncEffectiveInset();
      }
    },
    [syncEffectiveInset],
  );

  const value = useMemo(() => state, [state]);

  return (
    <KeyboardInsetContext.Provider value={value}>
      <View style={styles.root} onLayout={handleRootLayout}>
        {children}
      </View>
    </KeyboardInsetContext.Provider>
  );
};

export function useKeyboardInset(): KeyboardInsetState {
  return useContext(KeyboardInsetContext);
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
});
