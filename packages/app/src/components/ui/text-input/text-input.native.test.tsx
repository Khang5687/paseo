// @vitest-environment jsdom
import {
  array,
  assert as assertProperty,
  constant,
  constantFrom,
  nat,
  oneof,
  property,
  record,
  stringMatching,
} from "fast-check";
import React, { act, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BottomSheetScope } from "@/components/ui/bottom-sheet-scope";
import { EditingTextInput } from "./text-input.native";
import type { EditingTextInputHandle } from "./types";

const bottomSheetTextInputRender = vi.hoisted(() => vi.fn());

vi.mock("@gorhom/bottom-sheet", async () => {
  const ReactModule = await import("react");
  return {
    BottomSheetTextInput: ReactModule.forwardRef<HTMLInputElement, Record<string, unknown>>(
      (props, ref) => {
        bottomSheetTextInputRender(props);
        return ReactModule.createElement("input", {
          ...props,
          ref,
          "data-bottom-sheet-input": true,
        });
      },
    ),
  };
});

const lastPasteInputProps = vi.hoisted(() => ({
  current: null as Record<string, unknown> | null,
}));

vi.mock("@mattermost/react-native-paste-input", async () => {
  const ReactModule = await import("react");
  return {
    default: ReactModule.forwardRef<HTMLInputElement, Record<string, unknown>>((props, ref) => {
      lastPasteInputProps.current = props;
      return ReactModule.createElement("input", { ...props, ref });
    }),
  };
});

let container: HTMLDivElement | null = null;
let root: Root | null = null;

beforeEach(() => {
  bottomSheetTextInputRender.mockClear();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  if (root && container) {
    act(() => {
      root?.unmount();
    });
    container.remove();
  }
  root = null;
  container = null;
});

function noop() {}

function createHandleRecorder() {
  const handleRef = createRef<EditingTextInputHandle>();
  const received: (EditingTextInputHandle | null)[] = [];
  function assignHandle(handle: EditingTextInputHandle | null) {
    received.push(handle);
    handleRef.current = handle;
  }
  return { handleRef, received, assignHandle };
}

const attachNoContentDrag = () => () => {};

const editorRef = createRef<EditingTextInputHandle>();
let changes: string[] = [];
function keepChange(text: string) {
  changes.push(text);
}
/** The change listener of the native input that is there now. */
const listener = () => lastPasteInputProps.current?.onChangeText as (text: string) => void;

/** What a soft keyboard may still do to the last word when Send is pressed. */
const letter = constantFrom(..."aeioubtnâáảơđ");
const lastChange = oneof(
  letter.map((added) => (sent: string) => sent + added),
  record({ at: nat(), letter }).map((mark) => (sent: string) => {
    const index = mark.at % sent.length;
    return sent.slice(0, index) + mark.letter + sent.slice(index + 1);
  }),
  constant((sent: string) => sent.slice(0, -1)),
);

/** New words that begin or end like the old ones. */
const NEW_WORDS = [
  { sent: "run the tests", next: "r" },
  { sent: "run the tests", next: "s" },
  { sent: "run the tests", next: "n" },
  { sent: "hi", next: "hello" },
  { sent: "fix it", next: "fix the other one" },
  { sent: "ừ", next: "chạy" },
];

function sendWithLateChange(message: { sent: string; lastChange: (sent: string) => string }) {
  const late = message.lastChange(message.sent);
  act(() => listener()(message.sent));
  const oldListener = listener();
  act(() => {
    editorRef.current?.reset();
    changes = [];
    oldListener(late);
    expect(editorRef.current?.getText()).toBe("");
  });
  // The old input is gone, and only now its event arrives.
  act(() => oldListener(late));
  expect(editorRef.current?.getText()).toBe("");
  expect(changes).toEqual([]);
}

/** What he types into the emptied input stays, before and after the new input is there. */
function typeRightAfterSend({ sent, next }: { sent: string; next: string }) {
  act(() => listener()(sent));
  const oldListener = listener();
  act(() => {
    editorRef.current?.reset();
    oldListener(next);
  });
  expect(editorRef.current?.getText()).toBe(next);
  act(() => listener()(`${next}x`));
  expect(editorRef.current?.getText()).toBe(`${next}x`);
  act(() => editorRef.current?.reset());
}

describe("EditingTextInputNative", () => {
  it("uses the bottom-sheet input only inside a bottom sheet", () => {
    act(() => {
      root?.render(
        <>
          <EditingTextInput testID="outside" />
          <BottomSheetScope attachContentDrag={attachNoContentDrag}>
            <EditingTextInput testID="inside" />
          </BottomSheetScope>
        </>,
      );
    });

    expect(
      container?.querySelector('[data-testid="outside"]')?.getAttribute("data-bottom-sheet-input"),
    ).toBeNull();
    expect(bottomSheetTextInputRender).toHaveBeenCalledOnce();
    expect(bottomSheetTextInputRender.mock.calls[0]?.[0]).toMatchObject({ testID: "inside" });
  });

  it("keeps its editing handle and selection when native editing rerenders the leaf", () => {
    const { handleRef, received, assignHandle } = createHandleRecorder();
    act(() =>
      root?.render(<EditingTextInput ref={assignHandle} initialValue="initial" multiline />),
    );
    const input = container?.querySelector("textarea");
    if (!input) throw new Error("Expected native editing surface");
    const handle = handleRef.current;
    act(() => {
      handle?.focus();
      const setValue = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
      if (!setValue) throw new Error("Expected input value setter");
      setValue.call(input, "native edit");
      input.setSelectionRange(2, 5);
      input.dispatchEvent(new InputEvent("input", { bubbles: true, data: "native edit" }));
    });
    expect(handleRef.current).toBe(handle);
    expect(received).toEqual([handle]);
    expect(handle?.getText()).toBe("native edit");
    expect([input.selectionStart, input.selectionEnd]).toEqual([2, 5]);
    expect(document.activeElement).toBe(input);
    act(() => root?.unmount());
    root = null;
    expect(received).toEqual([handle, null]);
  });

  it("clears text via clear() when replaceText receives an empty string", () => {
    const handleRef = createRef<EditingTextInputHandle>();

    act(() => {
      root?.render(<EditingTextInput ref={handleRef} initialValue="initial" onChangeText={noop} />);
    });

    expect(handleRef.current?.getText()).toBe("initial");

    act(() => {
      handleRef.current?.replaceText("");
    });

    expect(handleRef.current?.getText()).toBe("");
  });

  it("replaces the native input when resetting the editor", () => {
    const handleRef = createRef<EditingTextInputHandle>();

    act(() => {
      root?.render(
        <EditingTextInput
          ref={handleRef}
          initialValue="line one\nline two\nline three"
          onChangeText={noop}
        />,
      );
    });
    const grownInput = container?.querySelector("input");
    const handle = handleRef.current;

    act(() => {
      handleRef.current?.reset();
    });

    expect(container?.querySelector("input")).not.toBe(grownInput);
    expect(handleRef.current).toBe(handle);
  });

  it("rule: the keyboard's last change to words that were just sent does not bring them back", () => {
    act(() =>
      root?.render(
        <EditingTextInput ref={editorRef} onChangeText={keepChange} onPasteImages={noop} />,
      ),
    );
    const messages = array(
      record({ sent: stringMatching(/^[a-z]{2,12}( [a-z]{1,8}){0,3}$/), lastChange }),
      { minLength: 1, maxLength: 3 },
    );
    assertProperty(
      property(messages, constantFrom(...NEW_WORDS), (sentMessages, next) => {
        sentMessages.forEach(sendWithLateChange);
        typeRightAfterSend(next);
      }),
    );
  });

  it.each([
    { sent: "ư", late: ["ừ"] },
    { sent: "a", late: ["á"] },
    { sent: "Tam", late: ["Tám"] },
    { sent: "Th", late: ["Thr", "Thre", "Three"] },
  ])("drops the late $late on $sent", ({ sent, late }) => {
    act(() =>
      root?.render(
        <EditingTextInput ref={editorRef} onChangeText={keepChange} onPasteImages={noop} />,
      ),
    );
    act(() => listener()(sent));
    const oldListener = listener();
    act(() => {
      editorRef.current?.reset();
      for (const text of late) oldListener(text);
    });
    expect(editorRef.current?.getText()).toBe("");
  });

  it("restores focus after replacing a reset native input", () => {
    const handleRef = createRef<EditingTextInputHandle>();

    act(() => {
      root?.render(<EditingTextInput ref={handleRef} initialValue="message" />);
    });
    const originalInput = container?.querySelector("input");
    if (!originalInput) throw new Error("Expected native input");
    Object.assign(originalInput, { isFocused: () => true });
    originalInput.focus();

    act(() => {
      handleRef.current?.reset();
    });

    expect(document.activeElement).toBe(container?.querySelector("input"));
  });

  it("focuses the replacement input when focus is requested before an editor reset remounts", () => {
    const handleRef = createRef<EditingTextInputHandle>();

    act(() => {
      root?.render(<EditingTextInput ref={handleRef} initialValue="stale" />);
    });
    const originalInput = container?.querySelector("input");
    if (!originalInput) throw new Error("Expected native input");
    const originalFocus = vi.spyOn(originalInput, "focus");

    act(() => {
      handleRef.current?.reset();
      handleRef.current?.focus();
    });

    const replacementInput = container?.querySelector("input");
    expect(replacementInput).not.toBe(originalInput);
    expect(originalFocus).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(replacementInput);
  });

  it("drops a pending focus restore when blur is requested before an editor reset remounts", () => {
    const handleRef = createRef<EditingTextInputHandle>();

    act(() => {
      root?.render(<EditingTextInput ref={handleRef} initialValue="stale" />);
    });
    const originalInput = container?.querySelector("input");
    if (!originalInput) throw new Error("Expected native input");
    Object.assign(originalInput, { isFocused: () => true });
    originalInput.focus();

    act(() => {
      handleRef.current?.reset();
      handleRef.current?.blur();
    });

    expect(document.activeElement).not.toBe(container?.querySelector("input"));
  });

  it("updates textRef and text when replaceText receives non-empty text", () => {
    const handleRef = createRef<EditingTextInputHandle>();

    act(() => {
      root?.render(<EditingTextInput ref={handleRef} initialValue="hello" />);
    });

    expect(handleRef.current?.getText()).toBe("hello");

    act(() => {
      handleRef.current?.replaceText("world", { start: 0, end: 5 });
    });

    expect(handleRef.current?.getText()).toBe("world");
    // An input in a hidden tab only shows the text its props carry when the tab comes back.
    expect(container?.querySelector("input")?.defaultValue).toBe("world");
  });
});
