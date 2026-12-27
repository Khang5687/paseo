import { createContext, useContext } from "react";
import type { View } from "react-native";
import type { SharedValue } from "react-native-reanimated";
import { measureInWindow } from "./measure";
import { resolveKeyboardLift } from "./policy";

export interface KeyboardShiftContextValue {
  shift: SharedValue<number>;
  /** Space reserved at keyboard boundaries, never updated by animation frames. */
  layoutShift: SharedValue<number>;
  isMoving: SharedValue<boolean>;
  bottomInset: SharedValue<number>;
}

export const KeyboardShiftContext = createContext<KeyboardShiftContextValue | null>(null);

/**
 * The shift the keyboard is at, or is moving to. React state, where the shared values
 * above are not: it changes when a keyboard motion starts and ends, never per frame.
 */
export const KeyboardTargetShiftContext = createContext(0);

/** How the nearest KeyboardTranslateView moves its descendants with the keyboard. */
export interface KeyboardTranslation {
  enabled: boolean;
  bottomClearance: number;
  keyboardGap: number;
}

export interface WindowRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** What the nearest KeyboardTranslateView tells the content it moves. */
export interface KeyboardTranslationScope {
  translation: KeyboardTranslation;
  /**
   * The element's window rect with the keyboard closed, whatever the keyboard is doing
   * now; null once the element or the translate view has unmounted.
   */
  measureAtRest: (element: View) => Promise<WindowRect | null>;
}

/** Views outside a KeyboardTranslateView stay put. */
export const KeyboardTranslationContext = createContext<KeyboardTranslationScope>({
  translation: { enabled: false, bottomClearance: 0, keyboardGap: 0 },
  measureAtRest: measureInWindow,
});

/**
 * How far the nearest KeyboardTranslateView lifts this content once the keyboard rests: that much
 * of its top is off the screen, or under a header that stays. Changes when a keyboard motion
 * starts and ends, never per frame.
 */
export function useKeyboardLift(): number {
  const { translation } = useContext(KeyboardTranslationContext);
  return resolveKeyboardLift({ shift: useContext(KeyboardTargetShiftContext), ...translation });
}

/** Read the app-wide keyboard inset without loading its native provider implementation. */
export function useKeyboardShift(): KeyboardShiftContextValue {
  const context = useContext(KeyboardShiftContext);
  if (!context) {
    throw new Error("useKeyboardShift must be used inside KeyboardShiftProvider");
  }
  return context;
}
