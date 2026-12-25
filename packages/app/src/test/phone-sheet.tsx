import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import { createPortal } from "react-dom";
import Animated, { makeMutable, useAnimatedStyle } from "react-native-reanimated";
import { StyleSheet, type StyleProp, type ViewStyle } from "react-native";

/**
 * A bottom sheet that draws, for tests of what is inside one: the shared stub draws nothing.
 * It places the sheet as Gorhom does: at the window's foot, as tall as the height its content
 * reports up to `maxDynamicContentSize`, and `keyboardBehavior="interactive"` moves it up by the
 * keyboard as far as the window goes, less `topInset`. One sheet at a time.
 *
 * What is in it is sized as on a phone, see `sizeAsOnAPhone`.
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

/**
 * On a phone a `flex: 1` box in a column keeps the height of its content when the column gets a
 * height only later, as the sheet does: Yoga holds on to its first `computedFlexBasis` until the
 * box itself changes. It then gives some of it up only if its style says `flexShrink`, because
 * `flex: 1` alone does not say so there.
 */
function sizeAsOnAPhone(sheet: HTMLElement): void {
  for (const box of sheet.querySelectorAll<HTMLElement>("div")) {
    const column = getComputedStyle(box.parentElement!);
    if (column.display !== "flex" || !column.flexDirection.startsWith("column")) continue;
    const { flex, flexShrink = 0 } = writtenStyle(box);
    if (typeof flex !== "number" || flex <= 0) continue;
    if (box.style.flexBasis !== "auto") box.style.flexBasis = "auto";
    if (box.style.flexShrink !== `${flexShrink}`) box.style.flexShrink = `${flexShrink}`;
  }
}

/** The style as the app wrote it: a browser's `flex: 1` says to shrink as well. */
function writtenStyle(box: HTMLElement): ViewStyle {
  interface Fiber {
    return: Fiber | null;
    type: unknown;
    memoizedProps: { style?: StyleProp<ViewStyle> };
  }
  const key = Object.keys(box).find((name) => name.startsWith("__reactFiber$"));
  let fiber = (box as unknown as Record<string, Fiber>)[key!]?.return ?? null;
  while (fiber && typeof fiber.type !== "string") {
    if (fiber.memoizedProps?.style) return StyleSheet.flatten(fiber.memoizedProps.style);
    fiber = fiber.return;
  }
  return {};
}

export const BottomSheetModal = forwardRef(function PhoneSheet(
  {
    children,
    maxDynamicContentSize = window.innerHeight,
    topInset = 0,
    onChange,
    onDismiss,
  }: {
    children: ReactNode;
    maxDynamicContentSize?: number;
    topInset?: number;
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
  return <PresentedSheet topInset={topInset}>{children}</PresentedSheet>;
});

function PresentedSheet({
  topInset,
  children,
}: {
  topInset: number;
  children: ReactNode;
}): ReactElement {
  useState(() => {
    animatedLayoutState.value = { ...NO_LAYOUT, containerHeight: window.innerHeight - topInset };
    animatedDetentsState.value = {};
    animatedPosition.value = 0;
    raiseSheetKeyboard(0);
  });
  useEffect(() => {
    animatedLayoutState.addListener(PLACE_LISTENER, place);
    return () => animatedLayoutState.removeListener(PLACE_LISTENER);
  }, []);
  const sheetRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const sheet = sheetRef.current!;
    sizeAsOnAPhone(sheet);
    const observer = new MutationObserver(() => sizeAsOnAPhone(sheet));
    observer.observe(sheet, { subtree: true, childList: true, attributeFilter: ["style"] });
    return () => observer.disconnect();
  }, []);
  const position = useAnimatedStyle(
    () => ({ top: topInset + animatedPosition.value }),
    [animatedPosition, topInset],
  );
  const style = useMemo(() => [SHEET_STYLE, position], [position]);
  return createPortal(
    <Animated.View
      ref={sheetRef as unknown as Ref<Animated.View>}
      style={style}
      testID="phone-sheet"
    >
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
