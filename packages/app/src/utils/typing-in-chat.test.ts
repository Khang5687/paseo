/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useIsTyping, useReportTyping } from "./typing-in-chat";

const keyboard = vi.hoisted(() => {
  const listeners = new Map<string, Set<() => void>>();
  return {
    listen(name: string, listener: () => void) {
      const named = listeners.get(name) ?? new Set();
      listeners.set(name, named.add(listener));
      return { remove: () => named.delete(listener) };
    },
    emit: (name: string) => listeners.get(name)?.forEach((listener) => listener()),
  };
});
vi.mock("react-native-keyboard-controller", () => ({
  KeyboardEvents: { addListener: keyboard.listen },
}));
vi.mock("@/constants/platform", () => ({ isNative: true, isWeb: false }));

const FIND = { serverId: "host", agentId: "chat", field: "find" } as const;

function openFind() {
  const reader = renderHook(() => useIsTyping(FIND));
  const bar = renderHook(() => useReportTyping(FIND));
  return {
    isTyping: () => reader.result.current,
    focus: (focused: boolean) => act(() => bar.result.current(focused)),
    keyboard: (name: "keyboardDidShow" | "keyboardDidHide") => act(() => keyboard.emit(name)),
    close: () => act(() => bar.unmount()),
  };
}

let find: ReturnType<typeof openFind>;
afterEach(() => find.close());

it("he stops typing when Back closes the keyboard, and types again when it returns", () => {
  find = openFind();
  find.focus(true);
  expect(find.isTyping()).toBe(true);
  // Android leaves the field focused: no blur comes.
  find.keyboard("keyboardDidHide");
  expect(find.isTyping()).toBe(false);
  find.keyboard("keyboardDidShow");
  expect(find.isTyping()).toBe(true);
});

it("the keyboard of another input is not find's", () => {
  find = openFind();
  find.focus(true);
  find.focus(false);
  find.keyboard("keyboardDidShow");
  expect(find.isTyping()).toBe(false);
});

it("closing the bar with the cursor in it ends the typing", () => {
  find = openFind();
  find.focus(true);
  find.close();
  expect(find.isTyping()).toBe(false);
});
