import { act, cleanup, render } from "@testing-library/react";
import { assert as assertProperty, asyncProperty, constantFrom, integer } from "fast-check";
import React, { useMemo } from "react";
import { StyleSheet, Text, View, type TextInputProps, type ViewStyle } from "react-native";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import {
  resolveComposerCapacity,
  resolveInlineComposerCapacity,
} from "@/composer/dock/internal/capacity";
import { ComposerKeyboardScopeProvider } from "@/composer/keyboard-scope";
import type { TextReplacement } from "@/composer/types";
import { ToastProvider } from "@/contexts/toast-context";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { ViewportProvider } from "@/shell-layout/viewport-provider";
import { useComposerInputHeightStore } from "@/stores/composer-input-height-store";
import { MessageInput } from "./input";

vi.stubGlobal("React", React);

interface Grip {
  onDragStart: () => void;
  onDragMove: (deltaY: number) => void;
  onDragEnd: () => void;
}
const { grip } = vi.hoisted(() => ({ grip: { current: null as Grip | null } }));
vi.mock("./resize-grip", () => ({
  ComposerResizeGrip: (props: Grip) => {
    grip.current = props;
    return null;
  },
}));
vi.mock("@/rich-text/prompt/prompt-editor", () =>
  vi.importActual("@/rich-text/prompt/prompt-editor.tsx"),
);
vi.mock("@/components/ui/text-input/text-input", () =>
  vi.importActual("@/components/ui/text-input/text-input.native.tsx"),
);
// The platform's text view: as tall as its text, inside its own style.
vi.mock("@mattermost/react-native-paste-input", async () => {
  const { forwardRef, useImperativeHandle } = await import("react");
  return {
    default: forwardRef<unknown, TextInputProps>(function NativeTextView(props, ref) {
      useImperativeHandle(ref, () => ({ focus() {}, blur() {}, isFocused: () => false }), []);
      const lines = (props.defaultValue ?? "").split("\n").length;
      return (
        <View
          testID="editor"
          style={[StyleSheet.flatten(props.style) as ViewStyle, { overflow: "hidden" }]}
        >
          <Text style={LINES}>{"line\n".repeat(lines)}</Text>
        </View>
      );
    }),
  };
});

const NOTHING: [] = [];
const getNothing = () => NOTHING;
const DICTATION_TARGET = { key: "draft", sendsTo: "draft", open: null };
const LINES = { lineHeight: 20 };
const noop = () => {};

const DEVICES = [
  { width: 1180, height: 820 },
  { width: 820, height: 1180 },
  { width: 390, height: 844 },
];

/** The room the dock leaves the whole message box over a keyboard this tall (`composer/dock`). */
const roomOver = (keyboardShift: number, { width, height }: (typeof DEVICES)[number]) =>
  resolveInlineComposerCapacity(
    resolveComposerCapacity({
      height: height - 56,
      bottomInset: 0,
      safeAreaBottom: 20,
      keyboardShift,
      keyboardGap: 16,
      centered: false,
    }) - 20,
    width < 600,
  );

function Screen({ height, text, room }: { height: number; text: string; room?: number }) {
  const draft = useMemo<TextReplacement>(
    () => ({ kind: "initial", key: "a:0", documentKey: "a", text }),
    [text],
  );
  const screenStyle = useMemo(() => ({ height: height - 56 }), [height]);
  const roomStyle = useMemo(() => ({ flexShrink: 1, maxHeight: room }), [room]);
  return (
    <CoreRegistriesProvider>
      <ViewportProvider>
        <ToastProvider>
          <ComposerKeyboardScopeProvider isPaneFocused isActiveComposer isCommandCenterTarget>
            <View style={screenStyle}>
              <View testID="room" style={roomStyle}>
                <MessageInput
                  value={text}
                  textReplacement={draft}
                  onChangeText={noop}
                  onSubmit={noop}
                  attachments={NOTHING}
                  getAttachmentMenuItems={getNothing}
                  dictationTarget={DICTATION_TARGET}
                  muteAudioWhileDictating={false}
                  cwd="/workspace"
                  client={null}
                  sendShortcut="enter"
                  defaultSendBehavior="interrupt"
                  alternateSendBehavior="queue"
                  allowEmptySubmit
                  submitButtonTestID="send"
                />
              </View>
            </View>
          </ComposerKeyboardScopeProvider>
        </ToastProvider>
      </ViewportProvider>
    </CoreRegistriesProvider>
  );
}

const drawn = () =>
  act(() => new Promise<void>((done) => requestAnimationFrame(() => setTimeout(done))));
const rect = (id: string) =>
  document.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect();
afterEach(cleanup);

it("rule: with the keyboard up a dragged box fits its room, with Send and all he types in view", async () => {
  await assertProperty(
    asyncProperty(
      constantFrom(...DEVICES),
      integer({ min: 20, max: 700 }),
      integer({ min: 200, max: 420 }),
      constantFrom("", Array.from({ length: 40 }, () => "word").join("\n")),
      async (device, up, keyboard, text) => {
        cleanup();
        useComposerInputHeightStore.setState({ compact: null, wide: null });
        await page.viewport(device.width, device.height);
        const screen = (room?: number) => <Screen height={device.height} text={text} room={room} />;
        const { rerender } = render(screen());
        await drawn();
        act(() => grip.current?.onDragStart());
        act(() => grip.current?.onDragMove(-up));
        act(() => grip.current?.onDragEnd());
        await drawn();
        const dragged = rect("editor").height;

        const room = roomOver(keyboard, device)!;
        rerender(screen(room));
        await drawn();
        const controls = rect("send").bottom - rect("editor").bottom;
        expect(rect("send").top).toBeGreaterThanOrEqual(rect("editor").bottom);
        expect(rect("send").bottom).toBeLessThanOrEqual(rect("room").top + room);
        // It gives up only what it must.
        expect(rect("editor").height).toBeGreaterThanOrEqual(
          Math.min(dragged, room - controls - 60),
        );
        rerender(screen());
        await drawn();
        expect(rect("editor").height).toBe(dragged);
      },
    ),
  );
}, 60_000);
