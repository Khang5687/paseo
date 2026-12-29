/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { array, assert as assertProperty, constantFrom, property } from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useBoxKeyboard } from "./use-box-keyboard";

/**
 * A phone's keyboard and focus. Removing the focused input hands the focus to the message box under
 * the editor, as Android does, and the keyboard stays up for it.
 */
const phone = vi.hoisted(() => ({
  focus: null as string | null,
  keyboard: false,
  hidden: new Set<() => void>(),
  dismiss() {
    phone.focus = null;
    if (!phone.keyboard) return;
    phone.keyboard = false;
    for (const listener of phone.hidden) listener();
  },
}));

vi.mock("react-native", () => ({ Keyboard: { dismiss: () => phone.dismiss() } }));
vi.mock("react-native-keyboard-controller", () => ({
  KeyboardController: {
    isVisible: () => phone.keyboard,
    dismiss: async () => phone.dismiss(),
  },
  KeyboardEvents: {
    addListener: (_name: string, listener: () => void) => {
      phone.hidden.add(listener);
      return { remove: () => phone.hidden.delete(listener) };
    },
  },
}));

function type(input: string): void {
  phone.focus = input;
  phone.keyboard = true;
}

function openEditor(box: string | null = null) {
  return renderHook((open: string | null) => useBoxKeyboard(open), { initialProps: box });
}

beforeEach(() => {
  vi.useFakeTimers();
  phone.focus = null;
  phone.keyboard = false;
  phone.hidden.clear();
});
afterEach(() => vi.useRealTimers());

const taps = array(constantFrom("pin", "photo", "answer"), { minLength: 1, maxLength: 8 });

it("rule: the keyboard is up while he types, and goes when the note box closes", () => {
  assertProperty(
    property(taps, (steps) => {
      phone.focus = null;
      phone.keyboard = false;
      phone.hidden.clear();
      const editor = openEditor();
      act(() => vi.runAllTimers());
      let pins = 0;
      let open = false;
      let typesIn: string | null = null;
      for (const step of steps) {
        if (step === "pin") {
          pins += 1;
          open = true;
          typesIn = `note ${pins}`;
          type(typesIn);
          editor.rerender(`note-${pins}`);
        } else if (step === "answer") {
          // The answer beside the editor takes the focus itself, and the note closes for it.
          typesIn = "answer";
          type(typesIn);
          if (open) act(() => editor.result.current.onGaveUpFocus());
          open = false;
          editor.rerender(null);
        } else if (open) {
          open = false;
          typesIn = null;
          editor.rerender(null);
          // Android hands the focus of the closed box to the message box underneath.
          act(() => vi.advanceTimersByTime(60));
          type("message box");
        }
        act(() => vi.runAllTimers());
        expect({ keyboard: phone.keyboard, focus: phone.focus }).toEqual({
          keyboard: typesIn !== null,
          focus: typesIn,
        });
      }
      editor.unmount();
    }),
  );
});

describe("useBoxKeyboard", () => {
  it("takes the keyboard from the message box it opens over", () => {
    type("message box");
    openEditor();
    expect(phone).toMatchObject({ focus: null, keyboard: false });
  });

  it("closes the keyboard with the box, also when the focus moves on a moment later", () => {
    const editor = openEditor();
    act(() => vi.runAllTimers());
    type("note");
    editor.rerender("note-0");
    act(() => vi.runAllTimers());
    expect(phone).toMatchObject({ focus: "note", keyboard: true });

    editor.rerender(null);
    act(() => vi.advanceTimersByTime(60));
    type("message box");
    act(() => vi.runAllTimers());
    expect(phone).toMatchObject({ focus: null, keyboard: false });
  });

  it("keeps the keyboard when the next pin's box opens in the same tap", () => {
    const editor = openEditor("note-0");
    type("note");
    editor.rerender("note-1");
    act(() => vi.runAllTimers());
    expect(phone).toMatchObject({ focus: "note", keyboard: true });
  });

  it("leaves the keyboard to another input the owner tapped, once", () => {
    const editor = openEditor("note-0");
    type("answer beside the editor");
    act(() => editor.result.current.onGaveUpFocus());
    editor.rerender(null);
    act(() => vi.runAllTimers());
    expect(phone).toMatchObject({ focus: "answer beside the editor", keyboard: true });

    type("note");
    editor.rerender("note-1");
    editor.rerender(null);
    act(() => vi.runAllTimers());
    expect(phone.keyboard).toBe(false);
  });

  it("holds the photo from the box opening until the keyboard is gone and the space is back", () => {
    const editor = openEditor();
    act(() => vi.runAllTimers());
    expect(editor.result.current.holding).toBe(false);

    editor.rerender("note-0");
    expect(editor.result.current.holding).toBe(true);
    type("note");
    act(() => editor.result.current.onGaveUpFocus());
    editor.rerender(null);
    act(() => vi.runAllTimers());
    expect(editor.result.current.holding).toBe(true);

    act(() => phone.dismiss());
    expect(editor.result.current.holding).toBe(true);
    act(() => vi.runAllTimers());
    expect(editor.result.current.holding).toBe(false);
  });
});
