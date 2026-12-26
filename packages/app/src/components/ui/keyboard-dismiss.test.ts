/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useDismissKeyboardOnOpen } from "./keyboard-dismiss";

/** A phone's keyboard. React Native closes it only for an input it knows is focused. */
const phone = vi.hoisted(() => ({ keyboard: false, inputKnownToReactNative: false }));

vi.mock("react-native", () => ({
  Keyboard: {
    dismiss: () => {
      if (phone.inputKnownToReactNative) phone.keyboard = false;
    },
  },
}));
vi.mock("react-native-keyboard-controller", () => ({
  KeyboardController: {
    dismiss: async () => {
      phone.keyboard = false;
    },
  },
}));

beforeEach(() => {
  vi.useFakeTimers();
  phone.keyboard = true;
  phone.inputKnownToReactNative = false;
});
afterEach(() => vi.useRealTimers());

describe("useDismissKeyboardOnOpen", () => {
  it("closes the keyboard after a tap on chat text took the focus from the input", () => {
    renderHook(() => useDismissKeyboardOnOpen(true));
    expect(phone.keyboard).toBe(false);
  });

  it("leaves the keyboard alone while closed or turned off", () => {
    renderHook(() => useDismissKeyboardOnOpen(false));
    renderHook(() => useDismissKeyboardOnOpen(true, false));
    act(() => vi.runAllTimers());
    expect(phone.keyboard).toBe(true);
  });
});
