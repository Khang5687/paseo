import {
  assert as assertProperty,
  asyncModelRun,
  asyncProperty,
  boolean,
  commands,
  constant,
  constantFrom,
  oneof,
  string,
  tuple,
  type AsyncCommand,
} from "fast-check";
import { beforeEach, expect, test, vi } from "vitest";

/** What the device keeps while the app is closed, and a read of it that has not come back yet. */
const device = vi.hoisted(() => ({
  disk: new Map<string, string>(),
  reading: Promise.resolve(),
  finishReading: () => {},
}));

vi.mock("@react-native-async-storage/async-storage", () => ({
  default: {
    getItem: async (key: string) => {
      const kept = device.disk.get(key) ?? null;
      await device.reading;
      return kept;
    },
    setItem: async (key: string, value: string) => void device.disk.set(key, value),
    removeItem: async (key: string) => void device.disk.delete(key),
  },
}));

type Store = typeof import("./reply-store");

/** The board of an app that just started, on the device's own disk. */
async function openApp(slowDisk = false): Promise<Store> {
  vi.resetModules();
  device.finishReading = () => {};
  device.reading = slowDisk
    ? new Promise((resolve) => {
        device.finishReading = () => resolve();
      })
    : Promise.resolve();
  const store = await import("./reply-store");
  if (!slowDisk) await readDisk(store);
  return store;
}

async function readDisk({ useBoardReplies }: Store): Promise<void> {
  device.finishReading();
  await vi.waitFor(() => expect(useBoardReplies.persist.hasHydrated()).toBe(true));
}

function replyTo(chat: string, text: string) {
  return {
    key: `omen:${chat}`,
    serverId: "omen",
    workspaceId: chat,
    agentId: `agent-${chat}`,
    projectName: chat === "a" ? null : "paseo",
    title: chat,
    text,
  };
}

const waitingWords = ({ useBoardReplies }: Store) =>
  Object.fromEntries(
    Object.values(useBoardReplies.getState().replies).map((reply) => [
      reply.workspaceId,
      reply.text,
    ]),
  );

const openBoxes = ({ useBoardReplies }: Store) =>
  new Set([...useBoardReplies.getState().replying].map((key) => key.slice("omen:".length)));

beforeEach(() => device.disk.clear());

/** The words he last left for each chat, and the chats whose words the app still has to read. */
interface Wanted {
  words: Record<string, string>;
  unread: Set<string> | null;
}
interface App {
  store: Store;
}

class Type implements AsyncCommand<Wanted, App> {
  constructor(
    readonly chat: string,
    readonly text: string,
  ) {}
  check = () => true;
  async run(wanted: Wanted, app: App): Promise<void> {
    app.store.saveBoardReply(replyTo(this.chat, this.text));
    if (this.text.trim()) wanted.words[this.chat] = this.text;
    else delete wanted.words[this.chat];
    wanted.unread?.delete(this.chat);
    expectWaiting(wanted, app);
  }
  toString = () => `types ${JSON.stringify(this.text)} to ${this.chat}`;
}

/** What SEND does with a reply that went out, and the review's Take out. */
class TakeOut implements AsyncCommand<Wanted, App> {
  constructor(readonly chat: string) {}
  check = () => true;
  async run(wanted: Wanted, app: App): Promise<void> {
    app.store.takeOutBoardReply(`omen:${this.chat}`);
    delete wanted.words[this.chat];
    wanted.unread?.delete(this.chat);
    expectWaiting(wanted, app);
  }
  toString = () => `sends or takes out the reply to ${this.chat}`;
}

class Restart implements AsyncCommand<Wanted, App> {
  constructor(readonly slowDisk: boolean) {}
  // Words typed while the disk is still being read are not on it yet, so that app has to live on.
  check = (wanted: Readonly<Wanted>) => wanted.unread === null;
  async run(wanted: Wanted, app: App): Promise<void> {
    app.store = await openApp(this.slowDisk);
    if (this.slowDisk) {
      wanted.unread = new Set(Object.keys(wanted.words));
    } else {
      expect(openBoxes(app.store)).toEqual(new Set(Object.keys(wanted.words)));
    }
    expectWaiting(wanted, app);
  }
  toString = () => (this.slowDisk ? "restarts, the disk is slow" : "restarts");
}

class DiskRead implements AsyncCommand<Wanted, App> {
  check = (wanted: Readonly<Wanted>) => wanted.unread !== null;
  async run(wanted: Wanted, app: App): Promise<void> {
    await readDisk(app.store);
    for (const chat of wanted.unread ?? []) expect(openBoxes(app.store)).toContain(chat);
    wanted.unread = null;
    expectWaiting(wanted, app);
  }
  toString = () => "the disk is read";
}

function expectWaiting(wanted: Wanted, app: App): void {
  const shown = Object.entries(wanted.words).filter(([chat]) => !wanted.unread?.has(chat));
  expect(waitingWords(app.store)).toEqual(Object.fromEntries(shown));
}

const chats = constantFrom("a", "b", "c");
const words = oneof(
  constantFrom("", "   ", "ok", "Q2 b", "có, làm đi 👍", "one\n\ntwo", "long ".repeat(400)),
  string(),
);

test("rule: a typed reply waits for SEND until it is sent or taken out, also after the app restarts", async () => {
  await assertProperty(
    asyncProperty(
      commands(
        [
          tuple(chats, words).map(([chat, text]) => new Type(chat, text)),
          chats.map((chat) => new TakeOut(chat)),
          boolean().map((slowDisk) => new Restart(slowDisk)),
          constant(new DiskRead()),
        ],
        { maxCommands: 12 },
      ),
      async (steps) => {
        device.disk.clear();
        const store = await openApp();
        await asyncModelRun(() => ({ model: { words: {}, unread: null }, real: { store } }), steps);
      },
    ),
  );
});

test("a reply typed while a slow disk is still read is there after a restart", async () => {
  const before = await openApp(true);
  before.saveBoardReply(replyTo("a", "Ship it"));
  await readDisk(before);

  expect(waitingWords(await openApp())).toEqual({ a: "Ship it" });
});

test("a reply typed before a reload is still there, with its box open", async () => {
  const before = await openApp();
  before.setReplying("omen:a", true);
  before.saveBoardReply(replyTo("a", "Ship it"));

  const after = await openApp();

  expect(waitingWords(after)).toEqual({ a: "Ship it" });
  expect(openBoxes(after)).toEqual(new Set(["a"]));
});
