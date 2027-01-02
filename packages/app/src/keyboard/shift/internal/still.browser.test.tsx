import { cleanup, render, screen } from "@testing-library/react";
import { Animated } from "react-native";
import {
  KeyboardContext,
  useKeyboardAnimation,
  useKeyboardContext,
} from "react-native-keyboard-controller";
import { useMemo, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { KeyboardStillRegion } from "./still";

const KEYBOARD_HEIGHT = 300;
const OPEN = {
  height: new Animated.Value(-KEYBOARD_HEIGHT),
  progress: new Animated.Value(1),
};

function OpenKeyboard({ children }: { children: ReactNode }) {
  const keyboard = useKeyboardContext();
  const open = useMemo(() => ({ ...keyboard, animated: OPEN }), [keyboard]);
  return <KeyboardContext.Provider value={open}>{children}</KeyboardContext.Provider>;
}

/** Rides the keyboard as `translate.ios.tsx` does, on the keyboard's own values. */
function Rider({ testID }: { testID: string }) {
  const { height } = useKeyboardAnimation();
  const style = useMemo(() => ({ transform: [{ translateY: height }] }), [height]);
  return <Animated.View testID={testID} style={style} />;
}

function liftOf(testID: string): number {
  const { transform } = getComputedStyle(screen.getByTestId(testID));
  return transform === "none" ? 0 : -new DOMMatrixReadOnly(transform).m42;
}

afterEach(cleanup);

describe("KeyboardStillRegion", () => {
  it("keeps the iOS composer in a box that already shrank for the keyboard", () => {
    render(
      <OpenKeyboard>
        <Rider testID="screen" />
        <KeyboardStillRegion>
          <Rider testID="box" />
        </KeyboardStillRegion>
      </OpenKeyboard>,
    );
    expect(liftOf("screen")).toBe(KEYBOARD_HEIGHT);
    expect(liftOf("box")).toBeCloseTo(0);
  });
});
