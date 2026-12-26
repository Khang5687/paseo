import { act, cleanup, render } from "@testing-library/react";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  constantFrom,
  integer,
  oneof,
} from "fast-check";
import React from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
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

const NOTHING: [] = [];
const DRAFT: TextReplacement = { kind: "initial", key: "a:0", documentKey: "a", text: "" };
const OTHER_DRAFT: TextReplacement = { kind: "initial", key: "b:0", documentKey: "b", text: "" };
const noop = () => {};

function Composer({ draft = DRAFT }: { draft?: TextReplacement }) {
  return (
    <CoreRegistriesProvider>
      <ViewportProvider>
        <ToastProvider>
          <ComposerKeyboardScopeProvider isPaneFocused isActiveComposer isCommandCenterTarget>
            <MessageInput
              value=""
              onChangeText={noop}
              onSubmit={noop}
              attachments={NOTHING}
              cwd="/workspace"
              attachmentMenuItems={NOTHING}
              client={null}
              defaultSendBehavior="interrupt"
              alternateSendBehavior="queue"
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

beforeEach(async () => {
  await page.viewport(1180, 820);
  useComposerInputHeightStore.setState({ compact: null, wide: null });
});
afterEach(cleanup);

it("rule: an empty box is as tall as he dragged it, until he sends or resets it", async () => {
  const { getByTestId } = render(<Composer />);
  const small = boxHeight();
  await assertProperty(
    asyncProperty(
      array(oneof(integer({ min: 20, max: 300 }), constantFrom("send", "reset")), {
        minLength: 1,
        maxLength: 6,
      }),
      async (steps) => {
        act(() => grip.current?.onReset());
        await drawn();
        expect(boxHeight()).toBe(small);
        for (const step of steps) {
          if (step === "send") {
            act(() => getByTestId("send").click());
            await drawn();
            expect(boxHeight()).toBe(small);
          } else if (step === "reset") {
            act(() => grip.current?.onReset());
            await drawn();
            expect(boxHeight()).toBe(small);
          } else {
            const before = boxHeight();
            await drag(step);
            // Never past the part of the window a message box may take.
            expect(boxHeight()).toBe(Math.min(before + step, Math.floor(820 * 0.8)));
          }
        }
      },
    ),
  );
});

it("is tall for the draft he dragged it in, and small in the next chat", async () => {
  const { rerender } = render(<Composer />);
  const small = boxHeight();
  await drag(200);
  expect(boxHeight()).toBe(small + 200);
  rerender(<Composer draft={OTHER_DRAFT} />);
  expect(boxHeight()).toBe(small);
});
