import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { View } from "react-native";
import { makeMutable } from "react-native-reanimated";
import { page } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SheetAwareTextInput } from "@/components/ui/text-input/sheet-aware";
import { DEFAULT_APP_SETTINGS } from "@/hooks/use-settings";
import { APP_SETTINGS_QUERY_KEY } from "@/hooks/use-settings/storage";
import { KeyboardShiftContext } from "@/keyboard/shift/internal/context";
import { nextFrames } from "@/test/resize";
import {
  ComposerCardCap,
  ComposerDock,
  useBelowCardProps,
  useKeepMessageBoxInView,
} from "./index.native";

// The browser's own version of this view never moves.
vi.mock("@/keyboard/shift/internal/translate", () =>
  vi.importActual("@/keyboard/shift/internal/translate.android"),
);

const SCREEN = { width: 360, height: 792 };
const KEYBOARD_TOP = 492;
const GAP = 16;
const CARD_GAP = 6;
const TEXT_BOX = { height: 40 };
const MESSAGE_BOX = { height: 120 };
const CARD = { height: 100 };
const BETWEEN = { height: 10 };
const CHAT = { flex: 1, justifyContent: "flex-end" } as const;

const keyboard = {
  shift: makeMutable(0),
  rawHeight: makeMutable(0),
  layoutShift: makeMutable(0),
  isMoving: makeMutable(false),
  bottomInset: makeMutable(0),
};

function MessageBox({ speaking }: { speaking: boolean }) {
  useKeepMessageBoxInView(speaking);
  return (
    <View {...useBelowCardProps()} testID="message-box" style={MESSAGE_BOX}>
      <SheetAwareTextInput testID="message" style={TEXT_BOX} />
    </View>
  );
}

function Chat({ speaking = false, coversForContent = true }) {
  return (
    <KeyboardShiftContext.Provider value={keyboard}>
      <View style={SCREEN}>
        <ComposerDock coversForContent={coversForContent}>
          <View testID="chat" style={CHAT}>
            <SheetAwareTextInput testID="answer" style={TEXT_BOX} />
          </View>
          <View>
            <ComposerCardCap>
              <View testID="card" style={CARD}>
                <SheetAwareTextInput testID="words" style={TEXT_BOX} />
              </View>
            </ComposerCardCap>
            <View style={BETWEEN} />
            <MessageBox speaking={speaking} />
          </View>
        </ComposerDock>
      </View>
    </KeyboardShiftContext.Provider>
  );
}

const client = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity } } });
client.setQueryData(APP_SETTINGS_QUERY_KEY, DEFAULT_APP_SETTINGS);
const wrap = (chat: React.ReactNode) => (
  <QueryClientProvider client={client}>{chat}</QueryClientProvider>
);

const box = (id: string) => screen.getByTestId(id) as HTMLInputElement;
const bottomOf = (id: string) => Math.round(box(id).getBoundingClientRect().bottom);
const topOf = (id: string) => Math.round(box(id).getBoundingClientRect().top);

async function putCursorIn(id: string) {
  await act(async () => {
    box(id).focus();
    await nextFrames();
  });
}

async function moveKeyboard(shift: number) {
  await act(async () => {
    keyboard.layoutShift.value = shift;
    keyboard.shift.value = shift;
    await nextFrames(3);
  });
}

const openKeyboard = () => moveKeyboard(SCREEN.height - KEYBOARD_TOP);
const closeKeyboard = () => moveKeyboard(0);

describe("the keyboard on a phone leaves room for one text box", () => {
  beforeEach(async () => {
    await page.viewport(SCREEN.width, SCREEN.height);
    keyboard.shift.value = 0;
    keyboard.layoutShift.value = 0;
  });
  afterEach(cleanup);

  async function open(props: Parameters<typeof Chat>[0] = {}) {
    const view = render(wrap(<Chat {...props} />));
    await act(() => nextFrames(4));
    return view;
  }

  it("covers the message box while he types in a card, and shows it again as it was", async () => {
    await open();
    const message = box("message");
    message.value = "half a thought";
    message.setSelectionRange(4, 4);
    const atRest = { card: bottomOf("card"), message: bottomOf("message-box") };

    await putCursorIn("words");
    expect(bottomOf("card")).toBe(atRest.card);
    await openKeyboard();
    expect(bottomOf("card")).toBe(KEYBOARD_TOP - CARD_GAP);
    // Not even its edge peeks out.
    expect(topOf("message-box")).toBeGreaterThanOrEqual(KEYBOARD_TOP);

    await closeKeyboard();
    expect({ card: bottomOf("card"), message: bottomOf("message-box") }).toEqual(atRest);
    expect(box("message")).toBe(message);
    expect([message.value, message.selectionStart]).toEqual(["half a thought", 4]);
  });

  it("the card never moves up and down again while the keyboard rises", async () => {
    await open();
    await putCursorIn("words");
    const seen: number[] = [];
    for (let shift = 0; shift <= 300; shift += 30) {
      await moveKeyboard(shift);
      seen.push(bottomOf("card"));
    }
    expect(seen).toEqual(seen.toSorted((a, b) => b - a));
  });

  it("the cursor goes from the message box to a card and back under an open keyboard", async () => {
    await open();
    await putCursorIn("message");
    await openKeyboard();
    expect(bottomOf("message-box")).toBe(KEYBOARD_TOP - GAP);

    await putCursorIn("words");
    await expect.poll(() => bottomOf("card")).toBe(KEYBOARD_TOP - CARD_GAP);

    await putCursorIn("message");
    await expect.poll(() => bottomOf("message-box")).toBe(KEYBOARD_TOP - GAP);
  });

  it("covers the message box and the cards while he types in the chat", async () => {
    await open();
    await putCursorIn("answer");
    await openKeyboard();
    expect(bottomOf("answer")).toBe(KEYBOARD_TOP);
  });

  it("leaves a screen alone whose content belongs to the message box", async () => {
    await open({ coversForContent: false });
    await putCursorIn("answer");
    await openKeyboard();
    expect(bottomOf("message-box")).toBe(KEYBOARD_TOP - GAP);
  });

  it("keeps the message box in view while he speaks into it", async () => {
    const { rerender } = await open({ speaking: true });
    await putCursorIn("words");
    await openKeyboard();
    expect(bottomOf("message-box")).toBe(KEYBOARD_TOP - GAP);

    rerender(wrap(<Chat />));
    await expect.poll(() => bottomOf("card")).toBe(KEYBOARD_TOP - CARD_GAP);
  });

  it("pushes everything up on a wide screen, where there is room", async () => {
    await page.viewport(1200, SCREEN.height);
    await open();
    await putCursorIn("words");
    await openKeyboard();
    expect(bottomOf("message-box")).toBe(KEYBOARD_TOP - GAP);
  });
});
