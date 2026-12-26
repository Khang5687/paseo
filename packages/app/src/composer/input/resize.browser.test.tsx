import { act, cleanup, render } from "@testing-library/react";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  constantFrom,
  integer,
  oneof,
} from "fast-check";
import React, { createRef } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { ComposerKeyboardScopeProvider } from "@/composer/keyboard-scope";
import type { TextReplacement } from "@/composer/types";
import { ToastProvider } from "@/contexts/toast-context";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { ViewportProvider } from "@/shell-layout/viewport-provider";
import { useComposerInputHeightStore } from "@/stores/composer-input-height-store";
import type { UseDictationOptions } from "@/hooks/use-dictation.shared";
import { MessageInput, type MessageInputRef } from "./input";

vi.stubGlobal("React", React);

const noop = () => {};

interface Grip {
  onDragStart: () => void;
  onDragMove: (deltaY: number) => void;
  onDragEnd: () => void;
  onReset: () => void;
}
/** The bar's own gesture is the browser's; the test says what the finger did. */
const { grip } = vi.hoisted(() => ({ grip: { current: null as Grip | null } }));
vi.mock("./resize-grip", () => ({
  ComposerResizeGrip: (props: Grip) => {
    grip.current = props;
    return null;
  },
}));

/** The mic's own work is not in this test; it says which words came. */
const { mic } = vi.hoisted(() => ({
  mic: { isOn: false, onTranscript: (_text: string) => {} },
}));
vi.mock("@/hooks/use-dictation", async (importActual) => ({
  ...(await importActual<typeof import("@/hooks/use-dictation")>()),
  useDictation: ({ onTranscript }: UseDictationOptions) => {
    mic.onTranscript = (text) => onTranscript(text, { requestId: "1" });
    return {
      isRecording: false,
      isRecordingActive: () => mic.isOn,
      isProcessing: false,
      partialTranscript: "",
      volume: 0,
      duration: 0,
      error: null,
      startError: null,
      clearStartError: noop,
      status: { kind: "idle" },
      startDictation: noop,
      cancelDictation: noop,
      confirmDictation: noop,
      retryFailedDictation: noop,
      discardFailedDictation: noop,
      reset: noop,
    };
  },
}));

const NOTHING: [] = [];
const DRAFT: TextReplacement = { kind: "initial", key: "a:0", documentKey: "a", text: "" };
const OTHER_DRAFT: TextReplacement = { kind: "initial", key: "b:0", documentKey: "b", text: "" };

const { onSubmit, onQueue } = { onSubmit: vi.fn(), onQueue: vi.fn() };
const input = createRef<MessageInputRef>();

function Composer({
  draft = DRAFT,
  queues = false,
}: {
  draft?: TextReplacement;
  queues?: boolean;
}) {
  return (
    <CoreRegistriesProvider>
      <ViewportProvider>
        <ToastProvider>
          <ComposerKeyboardScopeProvider isPaneFocused isActiveComposer isCommandCenterTarget>
            <MessageInput
              ref={input}
              value=""
              onChangeText={noop}
              onSubmit={onSubmit}
              onQueue={onQueue}
              isAgentRunning={queues}
              attachments={NOTHING}
              cwd="/workspace"
              attachmentMenuItems={NOTHING}
              client={null}
              sendShortcut="enter"
              defaultSendBehavior={queues ? "queue" : "interrupt"}
              alternateSendBehavior={queues ? "interrupt" : "queue"}
              allowEmptySubmit
              submitButtonTestID="send"
              textReplacement={draft}
            />
          </ComposerKeyboardScopeProvider>
        </ToastProvider>
      </ViewportProvider>
    </CoreRegistriesProvider>
  );
}

const boxHeight = () =>
  Math.round(document.querySelector('[role="textbox"]')!.getBoundingClientRect().height);

/** The box tells its height once it is drawn, and the next drag starts from there. */
const drawn = () =>
  act(() => new Promise<void>((done) => requestAnimationFrame(() => setTimeout(done))));

async function drag(up: number) {
  act(() => grip.current?.onDragStart());
  act(() => grip.current?.onDragMove(-up / 2));
  act(() => grip.current?.onDragMove(-up));
  act(() => grip.current?.onDragEnd());
  await drawn();
}

async function resizeWindow(width: number, height: number) {
  await page.viewport(width, height);
  await drawn();
}

beforeEach(async () => {
  await page.viewport(1180, 820);
  useComposerInputHeightStore.setState({ compact: null, wide: null });
});
afterEach(cleanup);

const STEPS = ["send", "queue", "speak and send", "reset", "phone width", "other height"] as const;

it("rule: an empty box is as tall as he dragged it, until the draft goes or he resets it", async () => {
  const { getByTestId, rerender } = render(<Composer />);
  const small = { wide: boxHeight(), compact: 0 };
  await resizeWindow(390, 820);
  small.compact = boxHeight();
  await assertProperty(
    asyncProperty(
      array(oneof(integer({ min: 20, max: 700 }), constantFrom(...STEPS)), {
        minLength: 1,
        maxLength: 6,
      }),
      async (steps) => {
        let height = 820;
        await resizeWindow(1180, height);
        act(() => grip.current?.onReset());
        await drawn();
        let dragged: number | null = null;
        for (const step of steps) {
          // Never past the part of the window a message box may take.
          const most = () => Math.floor(height * 0.8);
          const sent = onSubmit.mock.calls.length + onQueue.mock.calls.length;
          if (typeof step === "number") {
            dragged = Math.min(Math.min(dragged ?? small.wide, most()) + step, most());
            await drag(step);
          } else if (step === "other height") {
            height = height === 820 ? 500 : 820;
            await resizeWindow(1180, height);
          } else if (step === "phone width") {
            await resizeWindow(390, height);
            expect(boxHeight()).toBe(small.compact);
            await resizeWindow(1180, height);
            dragged = null;
          } else {
            dragged = null;
            if (step === "reset") act(() => grip.current?.onReset());
            else if (step === "speak and send") {
              mic.isOn = true;
              act(() => void input.current?.runKeyboardAction("send"));
              act(() => mic.onTranscript("words he said"));
              mic.isOn = false;
            } else {
              rerender(<Composer queues={step === "queue"} />);
              act(() => getByTestId("send").click());
            }
            await drawn();
            const after = onSubmit.mock.calls.length + onQueue.mock.calls.length;
            expect(after - sent).toBe(step === "reset" ? 0 : 1);
          }
          expect(boxHeight()).toBe(dragged === null ? small.wide : Math.min(dragged, most()));
        }
      },
    ),
  );
  expect(onQueue).toHaveBeenCalled();
}, 60_000);

it("is tall for the draft he dragged it in, and small in the next chat", async () => {
  const { rerender } = render(<Composer />);
  const small = boxHeight();
  await drag(200);
  expect(boxHeight()).toBe(small + 200);
  rerender(<Composer draft={OTHER_DRAFT} />);
  expect(boxHeight()).toBe(small);
});

it("gives up height in a room that is too small, and takes it back", async () => {
  const { container } = render(<Composer />);
  container.style.cssText = "display: flex; flex-direction: column";
  const small = boxHeight();
  await drag(400);
  container.style.maxHeight = "300px";
  const send = document.querySelector('[data-testid="send"]')!;
  expect(send.getBoundingClientRect().bottom).toBeLessThanOrEqual(300);
  expect(send.getBoundingClientRect().top).toBeGreaterThanOrEqual(
    document.querySelector('[role="textbox"]')!.getBoundingClientRect().bottom,
  );
  container.style.maxHeight = "";
  expect(boxHeight()).toBe(small + 400);
});
