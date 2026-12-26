import type { PaseoAgentQueueItem } from "@getpaseo/client";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { PortalProvider } from "@gorhom/portal";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  constantFrom,
  integer,
  nat,
} from "fast-check";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { page } from "vitest/browser";
import type { AgentQueueModel, AgentQueueSnapshot } from "@/agent-queue";
import { i18n } from "@/i18n/i18next";
import { KeyboardShiftProvider } from "@/keyboard/shift";
import { useSessionStore } from "@/stores/session-store";
import { ComposerQueueTrack } from "./track";

/** The queue as the host holds it: a message he takes back is gone at once. */
const host = vi.hoisted(() => {
  let queue: AgentQueueSnapshot = { status: "ready", held: false, items: [], busy: new Set() };
  const listeners = new Set<() => void>();
  return {
    taken: [] as string[],
    getQueue: () => queue,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    hold(items: readonly PaseoAgentQueueItem[]) {
      queue = { ...queue, items };
      for (const listener of listeners) listener();
    },
  };
});
vi.mock("@/agent-queue", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/agent-queue")>();
  const { useSyncExternalStore } = await import("react");
  const model = {
    getSnapshot: host.getQueue,
    withdraw: async (messageId: string) => {
      const item = host.getQueue().items.find(({ id }) => id === messageId)!;
      host.taken.push(messageId);
      host.hold(host.getQueue().items.filter(({ id }) => id !== messageId));
      return { withdrawn: true, item };
    },
    promote: async (messageId: string) => {
      host.taken.push(messageId);
      host.hold(host.getQueue().items.filter(({ id }) => id !== messageId));
      return { promoted: true };
    },
  } as unknown as AgentQueueModel;
  const useAgentQueue: typeof real.useAgentQueue = () => ({
    model,
    queue: useSyncExternalStore(host.subscribe, host.getQueue),
  });
  return { ...real, useAgentQueue };
});

/** The phone's keyboard, which a browser does not have. */
const keyboard = vi.hoisted(() => {
  let isUp = false;
  const listeners = new Set<() => void>();
  return {
    isUp: () => isUp,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    show(up: boolean) {
      isUp = up;
      for (const listener of listeners) listener();
    },
  };
});
vi.mock("@/keyboard/shift", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/keyboard/shift")>();
  const { useSyncExternalStore } = await import("react");
  const useKeyboardIsOver = () => useSyncExternalStore(keyboard.subscribe, keyboard.isUp);
  return { ...real, useKeyboardIsOver };
});

const SERVER_ID = "srv-queue";
const SAFE_AREA = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 0, right: 0, bottom: 0, left: 0 },
};

function message(index: number): PaseoAgentQueueItem {
  return {
    id: `message-${index}`,
    seq: index + 1,
    enqueuedAt: "2026-12-01T00:00:00.000Z",
    text: `Message ${index}`,
    sender: { kind: "user" },
    held: false,
    state: "queued",
  };
}

const provider = (name: string) => name;
function ignore() {}

let root: Root;
let container: HTMLDivElement;

beforeEach(async () => {
  // App sources compile against the classic JSX runtime, which expects React on the global.
  vi.stubGlobal("React", React);
  const store = useSessionStore.getState();
  store.initializeSession(SERVER_ID, {} as DaemonClient, 1);
  store.updateSessionServerInfo(SERVER_ID, {
    serverId: SERVER_ID,
    hostname: "devbox",
    version: "0.23.0",
    features: { agentMessageQueue: true, agentQueueControls: true },
  });
  container = document.createElement("div");
  container.style.cssText = "width:390px";
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  useSessionStore.getState().clearSession(SERVER_ID);
});

/** The queue above the message box of a phone, holding `count` messages. */
async function showQueue(count: number) {
  host.taken.length = 0;
  host.hold(Array.from({ length: count }, (_, index) => message(index)));
  await act(async () =>
    root.render(
      <I18nextProvider i18n={i18n}>
        <GestureHandlerRootView>
          <SafeAreaProvider initialMetrics={SAFE_AREA}>
            <KeyboardProvider>
              <KeyboardShiftProvider>
                <PortalProvider>
                  <ComposerQueueTrack
                    serverId={SERVER_ID}
                    agentId="chat"
                    sendBehavior="steer"
                    providerLabel={provider}
                    onRestore={ignore}
                    onAlreadySending={ignore}
                    onError={ignore}
                  />
                </PortalProvider>
              </KeyboardShiftProvider>
            </KeyboardProvider>
          </SafeAreaProvider>
        </GestureHandlerRootView>
      </I18nextProvider>,
    ),
  );
}

type RowPart = "edit" | "send now" | "menu";
const PARTS: Record<RowPart, string> = {
  edit: '[data-testid^="composer-queue-edit-"]',
  "send now": '[aria-label="Send queued message now"]',
  menu: '[data-testid^="composer-queue-menu-"]',
};
/** One per row he sees. */
function buttons(part: RowPart): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(PARTS[part])];
}

async function screenOf(width: number, height: number) {
  await page.viewport(width, height);
  await expect.poll(() => window.innerHeight).toBe(height);
  // The app hears of the new size in the frame that follows.
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}

/** What a finger at the middle of `spot` presses now. */
async function pressAt(spot: DOMRect) {
  const target = document.elementFromPoint(spot.x + spot.width / 2, spot.y + spot.height / 2);
  await act(async () => (target as HTMLElement | null)?.click());
}

/** Moves the time on without waiting for it. */
function fakeClock() {
  let now = Date.now();
  const clock = vi.spyOn(Date, "now").mockImplementation(() => now);
  onTestFinished(() => clock.mockRestore());
  return (ms: number) => {
    now += ms;
  };
}

test("rule: tapping a queue button more than once in a hurry acts on one message", async () => {
  await screenOf(390, 844);
  const pass = fakeClock();
  await assertProperty(
    asyncProperty(
      integer({ min: 2, max: 7 }),
      nat(),
      constantFrom<RowPart>("edit", "send now"),
      array(nat(180), { minLength: 1, maxLength: 3 }),
      async (count, pick, label, gaps) => {
        await showQueue(count);
        pass(1_000);
        const row = pick % buttons(label).length;
        const button = buttons(label)[row]!;
        const spot = button.getBoundingClientRect();
        await act(async () => button.click());
        for (const gap of gaps) {
          pass(gap);
          await pressAt(spot);
        }
        expect(host.taken).toEqual([`message-${row}`]);

        // Once the rows have settled, the next message is a tap away again.
        pass(1_000);
        await act(async () => buttons(label)[0]!.click());
        expect(host.taken).toHaveLength(2);
      },
    ),
    { numRuns: 25 },
  );
});

test("a message queued right after the last one left is a tap away", async () => {
  await screenOf(390, 844);
  fakeClock();
  await showQueue(1);
  await act(async () => buttons("edit")[0]!.click());
  expect(buttons("edit")).toHaveLength(0);
  await act(async () => host.hold([message(1)]));
  await act(async () => buttons("send now")[0]!.click());
  expect(host.taken).toEqual(["message-0", "message-1"]);
});

test("a phone's row leaves its text the room, and cancels from its menu", async () => {
  await screenOf(360, 792);
  container.style.width = "336px";
  fakeClock();
  await showQueue(2);
  expect(buttons("edit")[0]!.getBoundingClientRect().width).toBeGreaterThan(220);
  await act(async () => buttons("menu")[1]!.click());
  const cancel = () =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent === "Cancel queued message",
    );
  await expect.poll(cancel).toBeDefined();
  await act(async () => cancel()!.click());
  await expect.poll(() => host.taken).toEqual(["message-1"]);
});

test("rule: with the keyboard up a queue is one line until he opens it, and one message stays", async () => {
  const pass = fakeClock();
  onTestFinished(() => keyboard.show(false));
  const toggle = () => page.getByTestId("composer-queue-collapse-toggle").element() as HTMLElement;
  const shown = () => buttons("menu").length;
  await assertProperty(
    asyncProperty(
      integer({ min: 1, max: 9 }),
      boolean(),
      boolean(),
      async (count, opensBefore, windowShrinks) => {
        await screenOf(390, 844);
        await showQueue(count);
        pass(1_000);
        const atRest = count > 3 ? 2 : count;
        expect(shown()).toBe(atRest);
        const isOpen = count > 3 && opensBefore;
        if (isOpen) await act(async () => toggle().click());
        expect(shown()).toBe(isOpen ? count : atRest);

        // Most phones lay the keyboard over the app; some shrink its window instead.
        if (windowShrinks) await screenOf(390, 500);
        else await act(async () => keyboard.show(true));
        expect(shown()).toBe(count === 1 ? 1 : 0);
        if (count > 1) {
          expect(container.getBoundingClientRect().height).toBeLessThan(60);
          await act(async () => toggle().click());
          expect(shown()).toBe(count);
          await act(async () => toggle().click());
          expect(shown()).toBe(0);
        }
        await act(async () => keyboard.show(false));
        await act(async () => root.render(null));
      },
    ),
    { numRuns: 30 },
  );
});
