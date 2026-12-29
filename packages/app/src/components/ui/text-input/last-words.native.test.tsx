// @vitest-environment jsdom
import React, { act, createRef, forwardRef, useImperativeHandle } from "react";
import { createRoot, type Root } from "react-dom/client";
import { AppState, Platform, type AppStateStatus } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditingTextInput } from "./text-input.native";
import type { EditingTextInputHandle } from "./types";

interface FakeInput {
  report: (text: string, at: number) => void;
  isHidden: boolean;
}

/** A phone: one input has the focus, and only that one hears the keyboard, which is slow. */
const phone = vi.hoisted(() => ({
  inputs: [] as FakeInput[],
  focused: null as FakeInput | null,
  isKeyboardOpen: true,
  /** What iOS makes of the last word as the input lets go of its focus. */
  settled: null as string | null,
  saysBlur: true,
  closing: new Set<() => void>(),
}));

vi.mock("react-native-keyboard-controller", () => ({
  KeyboardController: {
    isVisible: () => phone.isKeyboardOpen,
    dismiss: async () => {},
    setFocusTo: () => {},
  },
  KeyboardEvents: {
    addListener: (_event: string, run: () => void) => {
      phone.closing.add(run);
      return { remove: () => phone.closing.delete(run) };
    },
  },
}));

vi.mock("@gorhom/bottom-sheet", () => ({ BottomSheetTextInput: () => null }));

vi.mock("@mattermost/react-native-paste-input", () => ({
  default: forwardRef(function NativeInput(
    props: {
      onChange: (event: { timeStamp: number }) => void;
      onChangeText: (text: string) => void;
      onBlur: (event: null) => void;
      autoFocus?: boolean;
      accessibilityElementsHidden?: boolean;
    },
    ref,
  ) {
    const [self] = React.useState<FakeInput>(() => ({ report: () => {}, isHidden: false }));
    const latest = React.useRef(props);
    latest.current = props;
    self.isHidden = props.accessibilityElementsHidden === true;
    self.report = (text, at) => {
      if (phone.focused !== self) return;
      latest.current.onChange({ timeStamp: at });
      latest.current.onChangeText(text);
    };
    const reportBlur = React.useCallback(() => latest.current.onBlur(null), []);
    const lose = () => {
      if (phone.focused !== self) return;
      if (phone.settled !== null) self.report(phone.settled, performance.now());
      phone.focused = null;
      if (phone.saysBlur) reportBlur();
    };
    useImperativeHandle(ref, () => ({
      isFocused: () => phone.focused === self,
      blur: lose,
      clear: () => {},
      focus: () => {
        const last = phone.focused;
        phone.focused = self;
        if (last) blurs.get(last)?.();
      },
    }));
    React.useEffect(() => {
      phone.inputs.push(self);
      blurs.set(self, reportBlur);
      return () => {
        phone.inputs.splice(phone.inputs.indexOf(self), 1);
        if (phone.focused === self) phone.focused = null;
      };
    }, [reportBlur, self]);
    return null;
  }),
}));
const blurs = new Map<FakeInput, () => void>();

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const editor = createRef<EditingTextInputHandle>();
let root: Root;
let changes: string[];
let sent: string[];
const platform = Platform.OS;
const keepChange = (text: string) => void changes.push(text);
const keepSent = (text: string) => void sent.push(text);
const noop = () => {};

beforeEach(() => {
  vi.useFakeTimers();
  Object.assign(Platform, { OS: "android" });
  phone.isKeyboardOpen = true;
  phone.settled = null;
  phone.saysBlur = true;
  changes = [];
  sent = [];
  root = createRoot(document.createElement("div"));
  act(() =>
    root.render(<EditingTextInput ref={editor} onChangeText={keepChange} onPasteImages={noop} />),
  );
  phone.focused = phone.inputs[0]!;
});
afterEach(() => {
  act(() => root.unmount());
  phone.closing.clear();
  Object.assign(Platform, { OS: platform });
  vi.restoreAllMocks();
  vi.useRealTimers();
});

/** `ago` ms ago is when the phone got it: JavaScript may hear it late. */
const type = (text: string, ago = 0) =>
  act(() => phone.focused!.report(text, performance.now() - ago));
/** What the composer does on Send: with or without closing the keyboard. */
function send({ closesKeyboard }: { closesKeyboard: boolean }) {
  act(() => {
    void editor.current!.finishWord!(performance.now())!.then(keepSent);
    if (closesKeyboard) editor.current!.blur();
    editor.current!.reset();
  });
  changes = [];
}
const keyboardCloses = () => act(async () => [...phone.closing].forEach((run) => run()));
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

describe("the last word of a message", () => {
  it.each([
    { atTap: "Eigh", late: ["Eight"], whole: "Eight" },
    { atTap: "Th", late: ["Thr", "Thre", "Three"], whole: "Three" },
    { atTap: "Châm", late: ["Chậm"], whole: "Chậm" },
    { atTap: "đươc", late: ["được"], whole: "được" },
    {
      atTap: "see",
      late: ["see https://paseo.sh/docs/a/long/link"],
      whole: "see https://paseo.sh/docs/a/long/link",
    },
    { atTap: "hi", late: [], whole: "hi" },
  ])("$atTap goes out as $whole", async ({ atTap, late, whole }) => {
    type(atTap);
    send({ closesKeyboard: true });
    // The box is empty at the tap, and stays empty.
    expect(editor.current!.getText()).toBe("");
    expect(phone.inputs.filter((input) => !input.isHidden)).toHaveLength(1);
    // Android 16 closes the keyboard before it has handed over its last letter.
    await keyboardCloses();
    late.forEach(type);
    expect(sent).toEqual([]);
    await wait(200);
    expect(sent).toEqual([whole]);
    expect(changes).toEqual([]);
    expect(editor.current!.getText()).toBe("");
    expect(phone.inputs.map((input) => input.isHidden)).toEqual([false]);
  });

  it("the next message he starts at once keeps its first letter", async () => {
    type("One");
    send({ closesKeyboard: true });
    const next = phone.inputs.find((input) => !input.isHidden)!;
    await act(async () => editor.current!.focus());
    expect(sent).toEqual(["One"]);
    expect(phone.focused).toBe(next);
    type("T");
    expect(editor.current!.getText()).toBe("T");
    await wait(1000);
    expect(sent).toEqual(["One"]);
    expect(editor.current!.getText()).toBe("T");
  });

  it("a queued message leaves the keyboard open and hands the focus on", async () => {
    type("Thre");
    send({ closesKeyboard: false });
    type("Three");
    await wait(200);
    expect(sent).toEqual(["Three"]);
    type("n");
    expect(editor.current!.getText()).toBe("n");
  });

  it("a busy app hears the next message on the old input, and it still starts in the new box", async () => {
    type("Thre");
    send({ closesKeyboard: false });
    // JavaScript was stuck for 300 ms, and hears all of this at once.
    vi.spyOn(performance, "now").mockReturnValue(performance.now() + 300);
    type("Three", 250);
    type("Threen", 80);
    type("Threene", 20);
    expect(editor.current!.getText()).toBe("ne");
    expect(changes).toEqual(["n", "ne"]);
    await wait(200);
    expect(sent).toEqual(["Three"]);
    expect(editor.current!.getText()).toBe("ne");
    // This one was typed in the new box before "ne" was in it.
    type("x", 10_000);
    expect(editor.current!.getText()).toBe("nex");
    type("next");
    expect(editor.current!.getText()).toBe("next");
  });

  it.each([
    { version: 34, message: "Hih", box: "" },
    { version: 35, message: "Hi", box: "h" },
  ])(
    "Android $version takes a key while the keyboard closes",
    async ({ version, message, box }) => {
      vi.spyOn(Platform, "Version", "get").mockReturnValue(version as never);
      type("Hi");
      send({ closesKeyboard: true });
      vi.spyOn(performance, "now").mockReturnValue(performance.now() + 300);
      type("Hih", 50);
      await wait(300);
      expect(sent).toEqual([message]);
      expect(editor.current!.getText()).toBe(box);
    },
  );

  it("a tone that comes very late leaves no letter in the box", async () => {
    type("OK châ");
    send({ closesKeyboard: false });
    vi.spyOn(performance, "now").mockReturnValue(performance.now() + 300);
    type("OK châm", 10);
    expect(editor.current!.getText()).toBe("m");
    type("OK chậm");
    expect(editor.current!.getText()).toBe("");
    await wait(200);
    expect(sent).toEqual(["OK chậm"]);
  });

  it("on iOS a message that stays in the box has the word iOS settled at Send", async () => {
    Object.assign(Platform, { OS: "ios" });
    type("goin");
    phone.settled = "going";
    act(() => {
      void editor.current!.finishWord!(performance.now())!.then(keepSent);
      editor.current!.blur();
    });
    await wait(0);
    expect(sent).toEqual(["going"]);
    expect(editor.current!.getText()).toBe("going");
  });

  it("a closing sign after the limit does not hold the message", async () => {
    type("Eight");
    send({ closesKeyboard: true });
    phone.saysBlur = false;
    await wait(300);
    await keyboardCloses();
    expect(sent).toEqual([]);
    await wait(100);
    expect(sent).toEqual(["Eight"]);
  });

  it("on iOS all the old input says is of the queued message", async () => {
    Object.assign(Platform, { OS: "ios" });
    type("goin");
    send({ closesKeyboard: false });
    // The clock of a touch stands still while an iPhone sleeps, the clock of a change does not.
    type("going", -3_600_000);
    await wait(0);
    expect(sent).toEqual(["going"]);
    expect(editor.current!.getText()).toBe("");
    type("n");
    expect(editor.current!.getText()).toBe("n");
  });

  it("a keyboard that never says it closes holds a message no longer than 0.3 seconds", async () => {
    type("Eigh");
    send({ closesKeyboard: true });
    type("Eight");
    await wait(300);
    expect(sent).toEqual(["Eight"]);
  });

  it("leaving the app inside the wait sends at once what is there", async () => {
    let leave = (_state: AppStateStatus) => {};
    vi.spyOn(AppState, "addEventListener").mockImplementation((_event, listener) => {
      leave = listener;
      return { remove: noop };
    });
    type("Eigh");
    send({ closesKeyboard: true });
    await act(async () => leave("background"));
    expect(sent).toEqual(["Eigh"]);
    expect(editor.current!.getText()).toBe("");
  });

  it("nothing waits when the box has no focus", () => {
    phone.focused = null;
    expect(editor.current!.finishWord!(performance.now())).toBeNull();
  });
});
