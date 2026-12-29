import type { PaseoAgentQueueItem } from "@getpaseo/client";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  constantFrom,
  integer,
  nat,
} from "fast-check";
import { act, useEffect } from "react";
import { View } from "react-native";
import type * as KeyboardControllerModule from "react-native-keyboard-controller";
import { afterEach, beforeEach, expect, onTestFinished, test, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { setComfortParts } from "@/appearance/comfort";
import { NO_COMFORT_PARTS } from "@/appearance/comfort/settings";
import type * as AgentQueueModule from "@/agent-queue";
import type { AgentQueueModel, AgentQueueSnapshot } from "@/agent-queue";
import { ComposerStatusLine } from "@/composer/status-line";
import { ComposerTrackBar, ComposerTrackPill } from "@/composer/tracks";
import { useSessionStore } from "@/stores/session-store";
import { find, mountInApp, press, unmountFromApp } from "@/test/mount-in-app";
import { QueueFlightLayer } from "./flight-layer";
import type { QueueFlights } from "./flights";
import { QueueMessageBoxProvider, useOfferMessageBox, useQueueFlights } from "./message-box";
import { ComposerQueuePill } from "./pill";
import { NOTE_SETTLE_MS } from "./settled-notes";

/** The queue as the host holds it: a message he takes back is gone at once. */
const host = vi.hoisted(() => {
  const NOTHING_HELD = { status: "ready", held: false, heldReason: null } as const;
  let queue: AgentQueueSnapshot = {
    ...NOTHING_HELD,
    items: [],
    busy: new Set(),
    takingBack: new Set(),
  };
  const listeners = new Set<() => void>();
  return {
    taken: [] as string[],
    getQueue: () => queue,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    hold(items: readonly PaseoAgentQueueItem[], rest: Partial<AgentQueueSnapshot> = {}) {
      queue = { ...NOTHING_HELD, busy: new Set(), takingBack: new Set(), ...rest, items };
      for (const listener of listeners) listener();
    },
  };
});
vi.mock("@/agent-queue", async (importOriginal) => {
  const real = await importOriginal<typeof AgentQueueModule>();
  const { useSyncExternalStore } = await import("react");
  const take = (messageId: string) => {
    const item = host.getQueue().items.find(({ id }) => id === messageId)!;
    host.taken.push(messageId);
    host.hold(host.getQueue().items.filter(({ id }) => id !== messageId));
    return item;
  };
  const model = {
    getSnapshot: host.getQueue,
    withdraw: async (messageId: string) => ({ withdrawn: true, item: take(messageId) }),
    promote: async (messageId: string) => {
      take(messageId);
      return { promoted: true };
    },
    move: async (messageId: string, toIndex: number) => {
      const items = [...host.getQueue().items];
      const [moved] = items.splice(
        items.findIndex(({ id }) => id === messageId),
        1,
      );
      items.splice(toIndex, 0, moved!);
      host.hold(items);
      return { done: true };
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
  const listeners = new Map<string, Set<(event: { height: number }) => void>>();
  return {
    listen(name: string, listener: (event: { height: number }) => void) {
      const heard = listeners.get(name) ?? new Set();
      listeners.set(name, heard.add(listener));
      return { remove: () => heard.delete(listener) };
    },
    tell(name: string) {
      for (const listener of listeners.get(name) ?? []) listener({ height: 300 });
    },
  };
});
vi.mock("react-native-keyboard-controller", async (importOriginal) => ({
  ...(await importOriginal<typeof KeyboardControllerModule>()),
  KeyboardEvents: { addListener: keyboard.listen },
}));

// A factory runs before the imports of this file, so it has to load the sheet itself.
vi.mock("@gorhom/bottom-sheet", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  ...(await import("@/test/phone-sheet")),
}));

const SERVER_ID = "srv-queue";

function message(index: number, patch: Partial<PaseoAgentQueueItem> = {}): PaseoAgentQueueItem {
  return {
    id: `message-${index}`,
    seq: index + 1,
    enqueuedAt: "2026-12-01T00:00:00.000Z",
    text: `Message ${index}`,
    sender: { kind: "user" },
    held: false,
    state: "queued",
    ...patch,
  };
}

const messages = (count: number) => Array.from({ length: count }, (_, index) => message(index));

/** What a plugin or a script puts in the queue in the owner's name. */
const scriptNote = (index: number) =>
  message(index, {
    id: `note-${index}`,
    text: `<system-agent-home kind="script">\nFrom the post card: ${index}\n</system-agent-home>`,
  });
const finishNotice = (index: number) =>
  message(index, {
    id: `note-${index}`,
    text: "The subagent is done.",
    sender: { kind: "agent_notification", agentId: "sub", title: "Sub", event: "finished" },
  });

const restored = vi.fn();
const listLeft = vi.fn();
const MESSAGE_BOX = {
  onRestore: restored,
  onAlreadySending: () => {},
  onError: (error: unknown) => {
    throw error;
  },
  onListLeft: listLeft,
  readSendButton: () => find<HTMLElement>("send-button") as unknown as View | null,
};
const OTHER_PILL = [{ bucket: "running" as const, text: "a pill that takes its room" }];
const BOX_STYLE = { height: 120 };
const SEND_STYLE = { position: "absolute", right: 8, bottom: 8, width: 32, height: 32 } as const;
let flights: QueueFlights;

function MessageBox() {
  useOfferMessageBox(MESSAGE_BOX);
  const ofThisChat = useQueueFlights();
  useEffect(() => {
    flights = ofThisChat;
  }, [ofThisChat]);
  return (
    <View style={BOX_STYLE}>
      <View style={SEND_STYLE} testID="send-button" />
    </View>
  );
}

function OtherPills({ count }: { count: number }) {
  return Array.from({ length: count }, (_, index) => (
    <ComposerTrackPill key={index} testID={`other-${index}`} segments={OTHER_PILL} panelTitle="">
      {null}
    </ComposerTrackPill>
  ));
}

function Chat({ others }: { others: number }) {
  return (
    <QueueMessageBoxProvider>
      <ComposerStatusLine trailing={null}>
        <ComposerTrackBar>
          <ComposerQueuePill serverId={SERVER_ID} agentId="chat" holds="messages" />
          <OtherPills count={others} />
          <ComposerQueuePill serverId={SERVER_ID} agentId="chat" holds="notes" />
        </ComposerTrackBar>
      </ComposerStatusLine>
      <MessageBox />
      <QueueFlightLayer />
    </QueueMessageBoxProvider>
  );
}

beforeEach(() => {
  const store = useSessionStore.getState();
  store.initializeSession(SERVER_ID, {} as DaemonClient, 1);
  store.updateSessionServerInfo(SERVER_ID, {
    serverId: SERVER_ID,
    hostname: "devbox",
    version: "0.23.0",
    features: { agentMessageQueue: true, agentQueueControls: true },
  });
});

afterEach(() => {
  unmountFromApp();
  restored.mockClear();
  listLeft.mockClear();
  useSessionStore.getState().clearSession(SERVER_ID);
});

async function showChat(items: readonly PaseoAgentQueueItem[], others = 0) {
  host.taken.length = 0;
  host.hold(items);
  await mountInApp(<Chat others={others} />);
}

async function hold(...change: Parameters<typeof host.hold>) {
  await act(async () => host.hold(...change));
}

type RowPart = "edit" | "send now";
const PARTS: Record<RowPart, string> = {
  edit: '[data-testid^="composer-queue-edit-"]',
  "send now": '[aria-label="Send queued message now"]',
};
/** One per row he sees. */
function buttons(part: RowPart): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(PARTS[part])];
}

function rowTexts(list = "composer-queue-list"): string[] {
  return [...(find(list)?.querySelectorAll('[role="listitem"]') ?? [])].map(
    (row) => row.textContent ?? "",
  );
}

function rowLabels(): (string | null)[] {
  const row = document.querySelector('[role="listitem"]')!;
  return [...row.querySelectorAll("[aria-label]")].map((part) => part.getAttribute("aria-label"));
}

async function screenOf(width: number, height: number) {
  await page.viewport(width, height);
  await expect.poll(() => window.innerHeight).toBe(height);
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

const pillText = () => find("composer-queue-pill")?.textContent ?? null;
const notesPillText = () => find("composer-queue-notes-pill")?.textContent ?? null;

test("rule: however much waits, one line stands above the message box, with only his count", async () => {
  await screenOf(360, 792);
  await assertProperty(
    asyncProperty(
      array(constantFrom("his", "script", "notice"), { maxLength: 9 }),
      boolean(),
      async (kinds, held) => {
        const items = kinds.map((kind, index) => {
          if (kind === "his") return message(index);
          return kind === "script" ? scriptNote(index) : finishNotice(index);
        });
        unmountFromApp();
        await showChat(items);
        await hold(items, { held });
        const his = items.filter(({ id }) => id.startsWith("message"));
        const notes = items.length - his.length;
        let expected: string | null = his.length === 0 ? null : `${his.length} queued`;
        if (his.length === 1) expected = `Next: ${his[0]!.text}`;
        if (his.length > 0 && held) expected = `Paused · ${his.length}`;
        expect(pillText()).toBe(expected);
        expect(notesPillText()).toBe(
          his.length === 0 && notes > 0 ? `${notes} ${notes === 1 ? "note" : "notes"}` : null,
        );
        if (items.length > 0) {
          const pill = find("composer-queue-pill") ?? find("composer-queue-notes-pill")!;
          expect(pill.getBoundingClientRect().height).toBeLessThanOrEqual(36);
        }
        expect(buttons("send now")).toHaveLength(0);
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);

test("a note that goes out within a second never shows; one that stays does", async () => {
  await screenOf(360, 792);
  await showChat([]);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  onTestFinished(() => void vi.useRealTimers());
  const wait = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));
  for (let index = 0; index < 4; index += 1) {
    await hold([finishNotice(index)]);
    await wait(NOTE_SETTLE_MS - 100);
    expect(notesPillText()).toBeNull();
  }
  await wait(200);
  expect(notesPillText()).toBe("1 note");
  await hold([]);
  expect(notesPillText()).toBeNull();
});

test("a note still shows when its timer comes a little early", async () => {
  await screenOf(360, 792);
  await showChat([]);
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  onTestFinished(() => void vi.useRealTimers());
  let now = performance.now();
  const clock = vi.spyOn(performance, "now").mockImplementation(() => now);
  onTestFinished(() => clock.mockRestore());
  await hold([finishNotice(0)]);
  now += NOTE_SETTLE_MS - 0.5;
  await act(async () => void vi.advanceTimersByTime(NOTE_SETTLE_MS));
  expect(notesPillText()).toBeNull();
  now += 1;
  await act(async () => void vi.advanceTimersByTime(1));
  expect(notesPillText()).toBe("1 note");
});

test("the sheet lists his messages first and the notes apart, with Send now and Remove only", async () => {
  await screenOf(360, 792);
  await showChat([scriptNote(0), message(1), finishNotice(2), message(3)]);
  await press("composer-queue-pill");
  expect(rowTexts()).toEqual(["Message 1", "Message 3"]);
  expect(rowTexts("composer-queue-notes")).toHaveLength(2);
  expect(find("composer-queue-notes")!.textContent).toContain("Notes for the agent · 2");
  await press("composer-queue-menu-note-0");
  const items = page.getByRole("menuitem").elements();
  expect(items.map((item) => item.textContent)).toEqual(["Cancel queued message"]);
  // The page has taken the list's place, so it says which note it is about.
  expect(items[0]!.parentElement!.textContent).toContain("From the post card: 0");
});

test("clearing the notes leaves a message he queued meanwhile, and only a paused queue has Resume", async () => {
  await screenOf(360, 792);
  await showChat([scriptNote(0), finishNotice(1)]);
  await press("composer-queue-notes-pill");
  expect(find("composer-queue-pause-toggle")).toBeNull();
  const confirm = vi.spyOn(window, "confirm").mockImplementation(() => {
    host.hold([...host.getQueue().items, message(2)]);
    return true;
  });
  onTestFinished(() => confirm.mockRestore());
  await press("composer-queue-clear");
  await expect.poll(pillText).toBe("Next: Message 2");
  expect(host.getQueue().items.map(({ id }) => id)).toEqual(["message-2"]);

  await hold([scriptNote(0)], { held: true });
  await expect.poll(notesPillText, { timeout: 3_000 }).toBe("1 note");
  await press("composer-queue-notes-pill");
  expect(find("composer-queue-pause-toggle")?.getAttribute("aria-label")).toBe("Resume queue");
});

test("messages that could not go out say so, and why in the list", async () => {
  await screenOf(360, 792);
  await showChat(messages(3), 1);
  await expect.poll(pillText).toBe("3 queued");
  await hold(messages(3), { held: true, heldReason: "usage limit reached" });
  expect(pillText()).toBe("Not sent · 3");
  await press("composer-queue-pill");
  expect(find("composer-queue-panel")?.textContent).toContain(
    "Could not send: usage limit reached",
  );
  expect(find("composer-queue-pause-toggle")?.getAttribute("aria-label")).toBe("Resume queue");
  await hold(messages(3));
  expect(pillText()).toBe("3 queued");
});

/** Moves a row by its grip, on the keyboard. */
async function moveByKeys(index: number, ...keys: string[]) {
  const grip = find(`composer-queue-drag-message-${index}`)!;
  // The list still grows into place after it opens, and a move is measured.
  let before = "";
  await expect
    .poll(
      () => {
        const last = before;
        before = JSON.stringify(grip.getBoundingClientRect());
        return before === last;
      },
      { interval: 100 },
    )
    .toBe(true);
  grip.focus();
  for (const key of keys) {
    // A pick-up listens for the next key a moment later, and a move is measured.
    await act(async () => {
      await userEvent.keyboard(key);
      await new Promise((resolve) => setTimeout(resolve, 200));
    });
  }
}

test("Clear takes his messages and leaves the agent its notes", async () => {
  await screenOf(360, 792);
  await showChat([message(0), scriptNote(1), message(2), finishNotice(3)]);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  onTestFinished(() => confirm.mockRestore());
  await press("composer-queue-pill");
  await press("composer-queue-clear");
  await expect.poll(() => host.getQueue().items.map(({ id }) => id)).toEqual(["note-1", "note-3"]);
});

test("Clear leaves a note that came while the question stood", async () => {
  await screenOf(360, 792);
  await showChat([message(0), message(1)]);
  const confirm = vi.spyOn(window, "confirm").mockImplementation(() => {
    host.hold([...host.getQueue().items, finishNotice(2)]);
    return true;
  });
  onTestFinished(() => confirm.mockRestore());
  await press("composer-queue-pill");
  await press("composer-queue-clear");
  await expect.poll(() => host.getQueue().items.map(({ id }) => id)).toEqual(["note-2"]);
});

test("on a keyboard the grip moves a row in the open list, and Escape drops the move, not the list", async () => {
  await screenOf(1280, 800);
  await showChat(messages(3));
  await press("composer-queue-pill");
  await moveByKeys(0, " ", "{ArrowDown}", "{Escape}");
  expect(find("composer-queue-panel")).not.toBeNull();
  expect(rowTexts()).toEqual(["Message 0", "Message 1", "Message 2"]);

  await moveByKeys(0, " ", "{ArrowDown}", " ");
  await expect
    .poll(() => host.getQueue().items.map(({ text }) => text))
    .toEqual(["Message 1", "Message 0", "Message 2"]);

  await act(async () => userEvent.keyboard("{Escape}"));
  await expect.poll(() => find("composer-queue-panel")).toBeNull();
});

test("a drop lands where he put it when a message goes out during the drag", async () => {
  await screenOf(1280, 800);
  await showChat(messages(4));
  await press("composer-queue-pill");
  await moveByKeys(3, " ", "{ArrowUp}");
  // What a screen reader hears: he has put it at the place of Message 2.
  await expect
    .poll(() => find("composer-queue-list-live-region")?.textContent)
    .toBe("Moved to position 3 of 4.");
  await hold(host.getQueue().items.slice(1));
  await act(async () => userEvent.keyboard(" "));
  await expect
    .poll(() => host.getQueue().items.map(({ text }) => text))
    .toEqual(["Message 1", "Message 3", "Message 2"]);
});

test("the message box hears of a list that goes under his finger", async () => {
  await screenOf(360, 792);
  await showChat(messages(1));
  await press("composer-queue-pill");
  await act(async () => buttons("send now")[0]!.click());
  expect(host.taken).toEqual(["message-0"]);
  expect(find("composer-queue-panel")).toBeNull();
  expect(listLeft).toHaveBeenCalledTimes(1);

  // The next message has its pill, not an open list.
  await hold([message(1)]);
  expect(pillText()).toBe("Next: Message 1");
  expect(find("composer-queue-panel")).toBeNull();
});

test("a message's page acts at once, also when another message has just left", async () => {
  await screenOf(360, 792);
  await showChat([message(0), message(1), finishNotice(2), finishNotice(3)]);
  await press("composer-queue-pill");
  const choose = async (name: string) =>
    act(async () => (page.getByRole("menuitem", { name }).element() as HTMLElement).click());
  await press("composer-queue-menu-message-0");
  await hold([message(0), message(1), finishNotice(3)]);
  await choose("Cancel queued message");
  expect(host.taken).toEqual(["message-0"]);

  await press("composer-queue-menu-message-1");
  await hold([message(1)]);
  await choose("Edit queued message");
  await expect.poll(() => restored.mock.calls.length).toBe(1);
});

test("on a wide window a row's page goes when there is nowhere left to move", async () => {
  await screenOf(1280, 800);
  await showChat(messages(2));
  await press("composer-queue-pill");
  await press("composer-queue-menu-message-1");
  await expect
    .poll(() => page.getByRole("menuitem", { name: "Move up" }).elements())
    .toHaveLength(1);
  await hold([message(1)]);
  await expect.poll(() => page.getByRole("menuitem").elements()).toHaveLength(0);
  expect(rowTexts()).toEqual(["Message 1"]);
  expect(document.querySelectorAll('[data-menu-surface="true"]')).toHaveLength(1);
});

test("a queue that cannot be read says so in red", async () => {
  await screenOf(360, 792);
  await showChat([]);
  expect(pillText()).toBeNull();
  await hold([], { status: "error" });
  expect(pillText()).toBe("Couldn't load the queue");
  await press("composer-queue-pill");
  expect(find("composer-queue-panel")?.textContent).toContain("Retry");
});

test("moving a message from its menu keeps the notes where they are", async () => {
  await screenOf(360, 792);
  await showChat([scriptNote(0), message(1), finishNotice(2), message(3), message(4)]);
  await press("composer-queue-pill");
  await press("composer-queue-menu-message-4");
  await act(async () =>
    (page.getByRole("menuitem", { name: "Move up" }).element() as HTMLElement).click(),
  );
  // He is back in the list, which shows the new order.
  await expect.poll(() => rowTexts()).toEqual(["Message 1", "Message 4", "Message 3"]);
  expect(host.getQueue().items.map(({ id }) => id)).toEqual([
    "note-0",
    "message-1",
    "note-2",
    "message-4",
    "message-3",
  ]);
});

test("Edit closes the sheet and hands the words to the message box", async () => {
  await screenOf(360, 792);
  await showChat(messages(2));
  await press("composer-queue-pill");
  await press("composer-queue-edit-message-1");
  await expect.poll(() => find("composer-queue-panel")).toBeNull();
  expect(restored).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(restored.mock.calls[0])).toContain("Message 1");
  expect(pillText()).toBe("Next: Message 0");
  // He closed it, so a press on the message box is his own.
  expect(listLeft).not.toHaveBeenCalled();
});

test("rule: tapping Send now more than once in a hurry sends one message", async () => {
  await screenOf(390, 844);
  const pass = fakeClock();
  await assertProperty(
    asyncProperty(
      integer({ min: 3, max: 7 }),
      nat(),
      array(nat(180), { minLength: 1, maxLength: 3 }),
      async (count, pick, gaps) => {
        unmountFromApp();
        await showChat(messages(count));
        await press("composer-queue-pill");
        pass(1_000);
        const row = pick % count;
        const button = buttons("send now")[row]!;
        const spot = button.getBoundingClientRect();
        await act(async () => button.click());
        for (const gap of gaps) {
          pass(gap);
          await pressAt(spot);
        }
        expect(host.taken).toEqual([`message-${row}`]);

        // Once the rows have settled, the next message is a tap away again.
        pass(1_000);
        await act(async () => buttons("send now")[0]!.click());
        expect(host.taken).toHaveLength(2);
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);

test("a phone's row leaves its text the room, with nothing beside Send now but its menu", async () => {
  await screenOf(360, 792);
  await showChat(messages(2));
  await press("composer-queue-pill");
  expect(buttons("edit")[0]!.getBoundingClientRect().width).toBeGreaterThan(210);
  expect(rowLabels()).toEqual([
    "Drag to reorder",
    "Queued message actions",
    "Send queued message now",
  ]);
});

test("a wide window keeps the row's own buttons", async () => {
  await screenOf(1280, 800);
  await showChat(messages(3));
  await press("composer-queue-pill");
  await expect.poll(() => rowTexts()).toHaveLength(3);
  expect(rowLabels()).toEqual([
    "Drag to reorder",
    "Queued message actions",
    "Edit queued message",
    "Send queued message now",
    "Cancel queued message",
  ]);
});

/** Swipes the row of pills to its end; says where it stands. */
async function swipeRowAway(): Promise<HTMLElement> {
  await screenOf(360, 792);
  await showChat([], 4);
  const row = find("composer-track-scroll")!;
  await expect.poll(() => row.scrollWidth - row.clientWidth).toBeGreaterThan(100);
  await act(async () => {
    row.scrollLeft = 1000;
  });
  expect(row.scrollLeft).toBeGreaterThan(100);
  return row;
}
/** What the message box does when he sends a message to the queue. */
function queueHere(rest: PaseoAgentQueueItem[] = [], own = message(0)) {
  flights.queued(own.id);
  return hold([...rest, own], { busy: new Set([own.id]) });
}

test("the row goes back to its start when he queues, not for a note or another device", async () => {
  const row = await swipeRowAway();
  const others = [message(5), finishNotice(6)];
  await hold(others);
  expect(row.scrollLeft).toBeGreaterThan(100);
  await queueHere(others);
  // The host has not answered yet.
  await expect.poll(pillText).toBe("2 queued");
  await expect.poll(() => row.scrollLeft).toBe(0);
});

test("the row waits for the keyboard before it goes back to its start", async () => {
  const row = await swipeRowAway();
  keyboard.tell("keyboardWillHide");
  await queueHere();
  expect(row.scrollLeft).toBeGreaterThan(100);
  keyboard.tell("keyboardDidHide");
  await expect.poll(() => row.scrollLeft).toBe(0);
});

test("the row never moves under his finger", async () => {
  const row = await swipeRowAway();
  const touch = new Touch({ identifier: 1, target: row, clientX: 100, clientY: 20 });
  row.dispatchEvent(
    new TouchEvent("touchstart", { bubbles: true, touches: [touch], changedTouches: [touch] }),
  );
  await queueHere();
  expect(row.scrollLeft).toBeGreaterThan(100);
  row.dispatchEvent(new TouchEvent("touchend", { bubbles: true, changedTouches: [touch] }));
  expect(row.scrollLeft).toBeGreaterThan(100);
});

const frame = () => find("composer-queue-pill-frame")!;
const flying = () => document.querySelectorAll('[data-testid="composer-queue-flight"]');
const isLit = () => find("composer-queue-pill-light") !== null;
const emptiedText = () => find("composer-queue-emptied")?.textContent ?? null;
const deliver = (...ids: string[]) =>
  act(async () =>
    useSessionStore
      .getState()
      .setAgentStreamState(SERVER_ID, "chat", { deliveredQueueMessageIds: ids }),
  );
const dispatching = (index: number) => message(index, { state: "dispatching" });

test("his first message goes from Send to the pill's place, and the pill shows when it is there", async () => {
  await screenOf(360, 792);
  await showChat([], 1);
  await queueHere();
  expect(getComputedStyle(frame()).opacity).toBe("0");
  await expect.poll(() => flying().length, { interval: 5 }).toBe(1);
  const copy = flying()[0]!;
  expect(copy.textContent).toBe("Message 0");
  // Reanimated plays no CSS animation in tests, so the copy stands where its way ends.
  const end = copy.getBoundingClientRect();
  const place = frame().getBoundingClientRect();
  expect([end.x, end.y, end.height]).toEqual([place.x, place.y, place.height]);

  await expect.poll(() => getComputedStyle(frame()).opacity).toBe("1");
  expect(isLit()).toBe(true);
  await expect.poll(() => flying().length).toBe(0);
  await expect.poll(isLit, { timeout: 4_000 }).toBe(false);
});

test("the pill counts a message when it lands, not when he taps", async () => {
  await screenOf(360, 792);
  await showChat([message(5)]);
  await queueHere([message(5)]);
  expect(pillText()).toBe("Next: Message 5");
  await expect.poll(() => flying().length, { interval: 5 }).toBe(1);
  expect(pillText()).toBe("Next: Message 5");
  await expect.poll(pillText).toBe("2 queued");
  expect(isLit()).toBe(true);
});

test("a second message in a hurry ends the first one's way, so two never fly", async () => {
  await screenOf(360, 792);
  await showChat([]);
  let most = 0;
  const watch = new MutationObserver(() => {
    most = Math.max(most, flying().length);
  });
  watch.observe(document.body, { childList: true, subtree: true });
  onTestFinished(() => watch.disconnect());
  await queueHere();
  await expect.poll(() => flying().length, { interval: 5 }).toBe(1);
  await queueHere([message(0)], message(1));
  // The first is there at once.
  expect(getComputedStyle(frame()).opacity).toBe("1");
  expect(pillText()).toBe("Next: Message 0");
  await expect.poll(pillText).toBe("2 queued");
  expect(most).toBe(1);
});

test("with less motion the message is in the pill at once, in colour", async () => {
  onTestFinished(() => act(() => setComfortParts(NO_COMFORT_PARTS)));
  await screenOf(360, 792);
  await showChat([]);
  act(() => setComfortParts({ ...NO_COMFORT_PARTS, lessMotion: true }));
  await queueHere();
  expect(pillText()).toBe("Next: Message 0");
  expect(getComputedStyle(frame()).opacity).toBe("1");
  expect(isLit()).toBe(true);
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(flying()).toHaveLength(0);
  expect(getComputedStyle(frame().firstElementChild!).transform).toMatch(
    /^(none|matrix\(1, 0, 0, 1, 0, 0\))$/,
  );
});

test("only what he queues here stands out: not a queue that was there, another device, or a note", async () => {
  await screenOf(360, 792);
  await showChat([message(0)]);
  expect(isLit()).toBe(false);
  await hold([message(0), message(1)]);
  await hold([message(0), message(1), finishNotice(2), scriptNote(3)]);
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(flying()).toHaveLength(0);
  expect(isLit()).toBe(false);
});

test("the pill says Sent when the agent took the last message, and then goes", async () => {
  await screenOf(360, 792);
  await showChat([dispatching(0)]);
  await deliver("message-0");
  expect(emptiedText()).toBe("Sent");
  expect(isLit()).toBe(true);
  await hold([]);
  expect(emptiedText()).toBe("Sent");
  expect(
    find("composer-queue-emptied")!.closest("button, [role=button], [tabindex='0']"),
  ).toBeNull();
  await expect.poll(emptiedText, { timeout: 4_000 }).toBeNull();
});

test("the queue may let go of a message a moment before the chat shows it", async () => {
  await screenOf(360, 792);
  await showChat([dispatching(0)]);
  await hold([]);
  // No gap, and no claim yet.
  expect(emptiedText()).toBe("Next: Message 0");
  expect(isLit()).toBe(false);
  await deliver("message-0");
  expect(emptiedText()).toBe("Sent");
});

test("a message the agent takes while it is still on its way in the box is Sent too", async () => {
  await screenOf(360, 792);
  await showChat([]);
  await queueHere();
  await expect.poll(() => flying().length, { interval: 5 }).toBe(1);
  // The host has not said yet that the queue has it, and it is already gone.
  await hold([]);
  expect(emptiedText()).toBe("Next: Message 0");
  await deliver("message-0");
  expect(emptiedText()).toBe("Sent");
  await expect.poll(() => flying().length).toBe(0);
});

test("the last message is Sent, also when another left right after it", async () => {
  await screenOf(360, 792);
  await showChat([dispatching(0), message(1)]);
  await hold([message(1)]);
  await hold([message(1)], { takingBack: new Set(["message-1"]) });
  await hold([]);
  await deliver("message-0");
  expect(emptiedText()).toBe("Sent");
});

test("a message he took back too late is Sent", async () => {
  await screenOf(360, 792);
  await showChat([message(0)]);
  await hold([message(0)], { takingBack: new Set(["message-0"]) });
  await hold([]);
  expect(emptiedText()).toBeNull();
  await deliver("message-0");
  expect(emptiedText()).toBe("Sent");
});

test("a message that went anywhere but to the agent is never Sent", async () => {
  await screenOf(360, 792);
  // He took it back.
  await showChat([message(0)]);
  await hold([message(0)], { takingBack: new Set(["message-0"]) });
  await hold([]);
  expect(emptiedText()).toBeNull();
  // Its send failed.
  await queueHere();
  flights!.failed("message-0");
  await hold([]);
  expect(emptiedText()).toBeNull();
  // His other device took it away, or the host gave up on it.
  for (const item of [message(1), dispatching(2)]) {
    await hold([item]);
    await hold([]);
    expect(emptiedText()).not.toBe("Sent");
    await expect.poll(emptiedText).toBeNull();
  }
  // It went out while this chat was out of sight.
  await hold([message(3)], { status: "stale" });
  await deliver("message-3");
  await hold([]);
  expect(emptiedText()).toBeNull();
});

test("with more waiting the number goes down, in colour", async () => {
  await screenOf(360, 792);
  await showChat([dispatching(0), message(1), message(2)]);
  expect(pillText()).toBe("3 queued");
  await deliver("message-0");
  expect(pillText()).toBe("2 queued");
  expect(isLit()).toBe(true);
  expect(emptiedText()).toBeNull();
});

test("a screen reader hears that the message is in the queue, and that it went", async () => {
  await screenOf(360, 792);
  await showChat([message(5)]);
  const said = () => find("composer-queue-said")?.textContent;
  await queueHere([message(5)]);
  await expect.poll(isLit).toBe(true);
  // Its send may still fail.
  expect(said()).toBe("");
  await hold([message(5), message(0)]);
  expect(said()).toBe("Queued, 2 waiting");
  expect(document.activeElement).toBe(document.body);
  await hold([dispatching(0)]);
  await deliver("message-0");
  await expect.poll(said).toBe("Sent");
});
