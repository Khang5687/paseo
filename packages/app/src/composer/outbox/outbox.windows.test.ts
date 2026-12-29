import { afterEach, expect, it, vi } from "vitest";
import AsyncStorage from "@react-native-async-storage/async-storage";

const serverId = "host";
const agentId = "agent";
const LIST = "paseo-send-outbox";
/** Each window loads the app's modules again. */
const OPENING = { timeout: 30_000 };

const host = vi.hoisted(() => ({
  isConnected: false,
  taken: [] as string[],
  listeners: new Set<() => void>(),
}));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    getClient: () => ({
      isConnected: host.isConnected,
      getLastServerInfoMessage: () => null,
      sendAgentMessage: async (_agent: string, text: string) => void host.taken.push(text),
      fetchAgentTimeline: async () => ({ entries: [], hasNewer: false, endCursor: null }),
    }),
    subscribe: (_serverId: string, listener: () => void) => {
      host.listeners.add(listener);
      return () => host.listeners.delete(listener);
    },
    reconnectNow: () => {},
    holdSocketsOpen: () => () => {},
  }),
}));

function hostReturns(): void {
  host.isConnected = true;
  for (const listener of host.listeners) listener();
}

type StorageListener = (event: { key: string }) => void;
const storageListeners = new Set<StorageListener>();

const settled = () => new Promise<void>((resolve) => setTimeout(resolve, 20));

/** Web Locks as a browser gives them to the windows of one app: a closed window loses its own. */
class BrowserLocks {
  private readonly queues = new Map<string, Array<{ window: object; run: () => void }>>();

  forWindow(window: object) {
    return {
      request: <T>(name: string, hold: () => Promise<T>) =>
        new Promise<T>((resolve, reject) => {
          const queue = this.queues.get(name) ?? [];
          this.queues.set(name, queue);
          const run = () =>
            void hold()
              .then(resolve, reject)
              .finally(() => this.end(name, window));
          queue.push({ window, run });
          if (queue.length === 1) run();
        }),
    };
  }

  close(window: object): void {
    for (const [name, queue] of this.queues) {
      if (queue[0]?.window === window) this.end(name, window);
    }
  }

  private end(name: string, window: object): void {
    const queue = this.queues.get(name) ?? [];
    if (queue[0]?.window !== window) return;
    queue.shift();
    queue[0]?.run();
  }
}

/**
 * Opens the app in one more window: its own memory, the same storage and the same locks. A page
 * over plain http has none.
 */
async function openWindow(locks: BrowserLocks | null) {
  const window = {};
  vi.stubGlobal("navigator", { locks: locks?.forWindow(window) });
  vi.resetModules();
  vi.doMock("@react-native-async-storage/async-storage", () => ({ default: AsyncStorage }));
  const { useSessionStore } = await import("@/stores/session-store");
  useSessionStore.getState().initializeSession(serverId, null);
  const outbox = await import("./index");
  const { useOutboxStore, selectMessageWait } = await import("./store");
  const { dispatchComposerAgentMessage } = await import("@/composer/actions");
  const { createMessageSubmissionWriter } = await import("@/composer/submission/writer");
  vi.stubGlobal("window", {
    addEventListener: (type: string, listener: StorageListener) =>
      type === "storage" && storageListeners.add(listener),
  });
  outbox.startSendOutbox();
  vi.stubGlobal("window", undefined);
  await settled();
  const entries = () => Object.values(useOutboxStore.getState().entries);
  return {
    send: (text: string) =>
      dispatchComposerAgentMessage({
        client: null,
        agentId,
        text,
        attachments: [],
        submission: createMessageSubmissionWriter(serverId),
        outbox: outbox.createComposerOutbox(serverId, agentId),
      }),
    cancelAll: () => entries().forEach(({ id }) => outbox.cancelOutboxMessage(id)),
    waits: () =>
      entries().map(({ id, text }) => [text, selectMessageWait(useOutboxStore.getState(), id)]),
    close: () => locks?.close(window),
  };
}

const savedTexts = async () =>
  Object.values(JSON.parse((await AsyncStorage.getItem(LIST)) ?? "null")?.state.entries ?? {}).map(
    (entry) => (entry as { text: string }).text,
  );

afterEach(async () => {
  vi.unstubAllGlobals();
  await AsyncStorage.clear();
  storageListeners.clear();
  Object.assign(host, { isConnected: false, taken: [], listeners: new Set() });
});

it(
  "sends a waiting message from the window he wrote it in, and from no other",
  OPENING,
  async () => {
    const locks = new BrowserLocks();
    const first = await openWindow(locks);
    await first.send("one");
    const second = await openWindow(locks);
    await second.send("two");
    await settled();

    expect(first.waits()).toEqual([["one", "cancellable"]]);
    expect(second.waits()).toEqual([["two", "cancellable"]]);
    // Neither window writes over the message of the other.
    expect(await savedTexts()).toEqual(["one", "two"]);

    second.cancelAll();
    hostReturns();
    await settled();
    expect(host.taken).toEqual(["one"]);
    expect(await savedTexts()).toEqual(["two"]);
  },
);

it("sends what a closed window left from the one that is still open", OPENING, async () => {
  const locks = new BrowserLocks();
  const first = await openWindow(locks);
  await first.send("one");
  await settled();
  const second = await openWindow(locks);
  expect(second.waits()).toEqual([]);

  first.close();
  await settled();
  expect(second.waits()).toEqual([["one", "cancellable"]]);
});

it.each([
  ["over https", () => new BrowserLocks()],
  ["over plain http", () => null],
])("sends nothing he took back while two tabs are open %s", OPENING, async (_name, open) => {
  const locks = open();
  const first = await openWindow(locks);
  const second = await openWindow(locks);
  await first.send("one");
  await settled();
  // The browser tells the other tabs that the list changed.
  for (const listener of storageListeners) listener({ key: LIST });
  await settled();
  expect(second.waits()).toEqual([]);

  first.cancelAll();
  hostReturns();
  await settled();
  expect(host.taken).toEqual([]);
});
