import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import Animated, { makeMutable, useAnimatedStyle } from "react-native-reanimated";
import type { ViewStyle } from "react-native";

/**
 * A bottom sheet that draws, for tests of what is inside one: the shared stub draws nothing.
 * It places the sheet as Gorhom does: at the window's foot, as tall as the height its content
 * reports up to `maxDynamicContentSize`, and `keyboardBehavior="interactive"` moves it up by the
 * keyboard as far as the window goes. One sheet at a time.
 */

const HANDLE_HEIGHT = 24;
const HANDLE_STYLE = { height: HANDLE_HEIGHT };
const SHEET_STYLE: ViewStyle = { position: "absolute", left: 0, right: 0 };
export const KEYBOARD_STATUS = { UNDETERMINED: 0, SHOWN: 1, HIDDEN: 2 };

const NO_LAYOUT = { containerHeight: 0, handleHeight: HANDLE_HEIGHT, contentHeight: 0 };
const NO_KEYBOARD = { status: KEYBOARD_STATUS.HIDDEN, heightWithinContainer: 0 };
const animatedLayoutState = makeMutable(NO_LAYOUT);
const animatedKeyboardState = makeMutable(NO_KEYBOARD);
const animatedDetentsState = makeMutable<{ detents?: number[] }>({});
const animatedPosition = makeMutable(0);
let maxHeight = 0;

function place(): void {
  const { containerHeight, contentHeight } = animatedLayoutState.value;
  if (contentHeight <= 0) return;
  const detent = containerHeight - Math.min(contentHeight + HANDLE_HEIGHT, maxHeight);
  const keyboard = animatedKeyboardState.value.heightWithinContainer;
  animatedDetentsState.value = { detents: [detent] };
  animatedPosition.value = Math.max(0, detent - keyboard);
}

/** The keyboard comes up under the sheet's field, or goes away with 0. */
export function raiseSheetKeyboard(height: number): void {
  animatedKeyboardState.value =
    height > 0
      ? { status: KEYBOARD_STATUS.SHOWN, heightWithinContainer: height }
      : { status: KEYBOARD_STATUS.HIDDEN, heightWithinContainer: 0 };
  place();
}

const PLACE_LISTENER = 1;

export const BottomSheetModal = forwardRef(function PhoneSheet(
  {
    children,
    maxDynamicContentSize = window.innerHeight,
    onChange,
    onDismiss,
  }: {
    children: ReactNode;
    maxDynamicContentSize?: number;
    onChange?: (index: number) => void;
    onDismiss?: () => void;
  },
  ref,
): ReactElement | null {
  const [presented, setPresented] = useState(false);
  useImperativeHandle(ref, () => {
    const dismiss = () => {
      setPresented(false);
      onDismiss?.();
    };
    return { present: () => setPresented(true), dismiss, close: dismiss };
  }, [onDismiss]);
  useEffect(() => {
    if (!presented) return undefined;
    onChange?.(0);
    return undefined;
  }, [onChange, presented]);
  maxHeight = maxDynamicContentSize;
  if (!presented) return null;
  return <PresentedSheet>{children}</PresentedSheet>;
});

function PresentedSheet({ children }: { children: ReactNode }): ReactElement {
  useState(() => {
    animatedLayoutState.value = { ...NO_LAYOUT, containerHeight: window.innerHeight };
    animatedDetentsState.value = {};
    animatedPosition.value = 0;
    raiseSheetKeyboard(0);
  });
  useEffect(() => {
    animatedLayoutState.addListener(PLACE_LISTENER, place);
    return () => animatedLayoutState.removeListener(PLACE_LISTENER);
  }, []);
  const position = useAnimatedStyle(() => ({ top: animatedPosition.value }), [animatedPosition]);
  const style = useMemo(() => [SHEET_STYLE, position], [position]);
  return createPortal(
    <Animated.View style={style}>
      <Animated.View style={HANDLE_STYLE} />
      {children}
    </Animated.View>,
    document.body,
  );
}

export function useBottomSheetInternal() {
  return {
    animatedAnimationState: animatedKeyboardState,
    animatedDetentsState,
    animatedKeyboardState,
    animatedLayoutState,
    animatedPosition,
    enableDynamicSizing: true,
  };
}
