import { array, assert as assertProperty, asyncProperty, constantFrom, record } from "fast-check";
import { act } from "react";
import { makeMutable } from "react-native-reanimated";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { page } from "vitest/browser";
import { CommandCenterProvider } from "@/command-center/provider";
import { Composer } from "@/composer";
import { KeyboardShiftContext } from "@/keyboard/shift/internal/context";
import { useSessionStore } from "@/stores/session-store";
import { makeChat, workFields } from "@/test/chat-family";
import { createConnectedHostClient, createHostConnection } from "@/test/connected-host";
import { find, mountInApp, unmountFromApp } from "@/test/mount-in-app";
import { seedSessionHostClient } from "@/test/seed-session";

const HOST = "omen";
const CHAT = "chat-1";
const NO_TEXT = { getSnapshot: () => "", subscribe: () => () => {} };
const REPLACEMENT = { kind: "initial" as const, key: "chat:0", documentKey: "chat", text: "" };
const noop = () => {};
const DICTATION_TARGET = { key: CHAT, sendsTo: CHAT, open: null };
const NO_ATTACHMENTS: [] = [];
const firstRevision = () => 0;

const NO_KEYBOARD = {
  shift: makeMutable(0),
  rawHeight: makeMutable(0),
  layoutShift: makeMutable(0),
  isMoving: makeMutable(false),
  bottomInset: makeMutable(0),
};

const connection = createHostConnection();
let stops = 0;

beforeAll(async () => {
  await seedSessionHostClient(
    HOST,
    createConnectedHostClient({
      serverId: HOST,
      connection,
      answers: {
        cancelAgent: async () => {
          stops += 1;
        },
      },
    }),
  );
});
afterAll(unmountFromApp);
beforeEach(() => page.viewport(390, 844));

async function openRunningChat(): Promise<void> {
  const chat = makeChat({
    id: CHAT,
    serverId: HOST,
    ...workFields({ working: true, jobs: 0, jobsReportedAs: "summary" }),
  });
  useSessionStore.getState().setAgents(HOST, () => new Map([[CHAT, chat]]));
  await mountInApp(
    <CommandCenterProvider>
      <KeyboardShiftContext.Provider value={NO_KEYBOARD}>
        <Composer
          agentId={CHAT}
          serverId={HOST}
          dictationTarget={DICTATION_TARGET}
          isPaneFocused
          textSource={NO_TEXT}
          onChangeText={noop}
          onReplaceText={noop}
          onReturnDraft={noop}
          textReplacement={REPLACEMENT}
          attachments={NO_ATTACHMENTS}
          onChangeAttachments={noop}
          cwd="/repo"
          getDraftRevision={firstRevision}
          clearDraft={noop}
        />
      </KeyboardShiftContext.Provider>
    </CommandCenterProvider>,
  );
}

const BUTTONS = {
  attach: () => find("message-input-attach-button"),
  stop: () => document.querySelector<HTMLElement>('[aria-label^="Stop"], [aria-label^="Cancel"]'),
};

const isMenuOpen = () => BUTTONS.attach()?.getAttribute("aria-expanded") === "true";

const toastText = () => find("app-toast-message")?.textContent ?? null;

it("rule: attach and Stop say which computer is not connected, and do their job once it is", async () => {
  await assertProperty(
    asyncProperty(
      array(
        record({
          button: constantFrom(...(Object.keys(BUTTONS) as (keyof typeof BUTTONS)[])),
          connected: constantFrom(true, false),
        }),
        { minLength: 1, maxLength: 4 },
      ),
      async (presses) => {
        for (const { button, connected } of presses) {
          await openRunningChat();
          act(() => (connected ? connection.reconnect() : connection.disconnect()));
          const stopsBefore = stops;
          await expect.poll(BUTTONS[button]).not.toBeNull();
          await act(async () => BUTTONS[button]()?.click());
          if (connected) {
            expect(toastText()).toBeNull();
            if (button === "stop") expect(stops).toBe(stopsBefore + 1);
            else await expect.poll(isMenuOpen).toBe(true);
          } else {
            await expect.poll(toastText).toBe("omen is not connected");
            expect(stops).toBe(stopsBefore);
            expect(isMenuOpen()).toBe(false);
          }
        }
      },
    ),
    { numRuns: 15 },
  );
}, 60_000);
