import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  integer,
  nat,
  oneof,
  record as recordOf,
} from "fast-check";
import { AppState, type AppStateStatus } from "react-native";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DaemonConnectionError } from "@getpaseo/client/internal/daemon-client";
import { dispatchComposerAgentMessage, enqueueComposerAgentMessage } from "@/composer/actions";
import { createMessageSubmissionWriter } from "@/composer/submission/writer";
import { selectAgentTimelineTurnPresentation, useSessionStore } from "@/stores/session-store";
import { cancelOutboxMessage, createComposerOutbox, startSendOutbox } from "./index";
import { selectMessageWait, selectReturnedEntries, useOutboxStore } from "./store";

const serverId = "host";
const agentId = "agent";

const runtime = vi.hoisted(() => ({
  client: null as unknown,
  listeners: new Set<() => void>(),
  asked: 0,
}));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    getClient: () => runtime.client,
    getSnapshot: () => ({ client: runtime.client }),
    subscribe: (_serverId: string, listener: () => void) => {
      runtime.listeners.add(listener);
      return () => runtime.listeners.delete(listener);
    },
    reconnectNow: () => {
      runtime.asked += 1;
    },
    holdSocketsOpen: () => () => {},
  }),
}));

/** Android's side: a service starts only while the app is on the screen, or just left it. */
const android = vi.hoisted(() => ({ mayStart: true, isServiceRunning: false }));
vi.mock("./keep-alive", () => ({
  registerSendKeepAliveTask: () => {},
  startSendKeepAlive: () => {
    android.isServiceRunning ||= android.mayStart;
  },
  stopSendKeepAlive: () => {
    android.isServiceRunning = false;
  },
}));

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A host that runs a message id once, behind a link that takes time and drops. */
class Host {
  /** What the agent got, in order. */
  taken: string[] = [];
  private readonly ids = new Set<string>();
  private readonly drops = new Set<() => void>();
  isConnected = true;
  /** The messages it says no to. */
  readonly refused = new Set<string>();

  constructor(private readonly linkMs: number) {
    runtime.client = {
      isOwnerOf: this,
      getLastServerInfoMessage: () => null,
      uploadFile: async () => ({ file: null, error: "unused" }),
      sendAgentMessage: (_agent: string, text: string, options: { messageId: string }) =>
        this.call(() => {
          if (this.refused.has(text)) throw new Error("The disk is full");
          if (this.ids.has(options.messageId)) return;
          this.ids.add(options.messageId);
          this.taken.push(text);
        }),
      fetchAgentTimeline: () =>
        this.call(() => ({
          entries: [...this.ids].map((messageId) => ({
            item: { type: "user_message", messageId },
          })),
          hasNewer: false,
          endCursor: null,
        })),
    };
    Object.defineProperty(runtime.client, "isConnected", { get: () => this.isConnected });
  }

  /** Runs on the host after one trip; the answer takes the other. A drop loses what is on its way. */
  private async call<T>(run: () => T): Promise<T> {
    if (!this.isConnected) throw new DaemonConnectionError("Transport not connected");
    let handleDrop = () => {};
    const dropped = new Promise<never>((_resolve, reject) => {
      handleDrop = () =>
        reject(
          new DaemonConnectionError("Connection lost", "DAEMON_CONNECTION_LOST", {
            outcome: "unknown",
          }),
        );
    });
    this.drops.add(handleDrop);
    try {
      await Promise.race([wait(this.linkMs), dropped]);
      const result = run();
      await Promise.race([wait(this.linkMs), dropped]);
      return result;
    } finally {
      this.drops.delete(handleDrop);
    }
  }

  setConnected(isConnected: boolean) {
    this.isConnected = isConnected;
    if (!isConnected) for (const drop of this.drops) drop();
    for (const listener of runtime.listeners) listener();
  }
}

/** The message box, which is free again once the list has the message. */
const box = { onListed: () => {}, onReturned: () => {} };

function send(text: string, forQueue = false, finalText?: Promise<string>) {
  const message = {
    finalText,
    client: null,
    agentId,
    text,
    attachments: [],
    outbox: createComposerOutbox(serverId, agentId, box),
  };
  if (forQueue) return enqueueComposerAgentMessage(message);
  const submission = createMessageSubmissionWriter(serverId);
  return dispatchComposerAgentMessage({ ...message, submission });
}

function rows() {
  const session = useSessionStore.getState().sessions[serverId]!;
  return [
    ...(session.agentStreamTail.get(agentId) ?? []),
    ...(session.agentStreamHead.get(agentId) ?? []),
  ].flatMap((item) => (item.kind === "user_message" ? [item] : []));
}

const waitOf = (id: string | undefined) => selectMessageWait(useOutboxStore.getState(), id);

function openEmptyChat() {
  useOutboxStore.setState({ entries: {}, waiting: {}, unanswered: {} });
  const sessions = useSessionStore.getState();
  sessions.clearSession(serverId);
  sessions.initializeSession(serverId, null);
  sessions.updateSessionServerInfo(serverId, {
    serverId,
    hostname: null,
    version: null,
    features: { canonicalSubmittedPrompts: true },
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  openEmptyChat();
});
afterEach(() => vi.useRealTimers());

const step = oneof(
  { weight: 4, arbitrary: recordOf({ send: boolean() }) },
  { weight: 2, arbitrary: recordOf({ connected: boolean() }) },
  { weight: 1, arbitrary: recordOf({ cancel: nat(5) }) },
  { weight: 3, arbitrary: recordOf({ pass: integer({ min: 1, max: 400 }) }) },
);

it("rule: every message reaches the agent once and in order, or he took it back", async () => {
  await assertProperty(
    asyncProperty(
      array(step, { minLength: 3, maxLength: 25 }),
      integer({ min: 1, max: 300 }),
      async (steps, linkMs) => {
        useOutboxStore.setState({ entries: {}, waiting: {}, unanswered: {} });
        const host = new Host(linkMs);
        const sent: string[] = [];
        const takenBack = new Set<string>();
        for (const action of steps) {
          if ("send" in action) {
            const text = `message ${sent.length}`;
            sent.push(text);
            void send(text, action.send);
          } else if ("connected" in action) {
            host.setConnected(action.connected);
          } else if ("cancel" in action) {
            const entry = Object.values(useOutboxStore.getState().entries).find(
              ({ text, failure }) => text === sent[action.cancel] && failure === null,
            );
            if (entry && waitOf(entry.id) === "cancellable") {
              cancelOutboxMessage(entry.id);
              takenBack.add(entry.text);
            }
          } else {
            await vi.advanceTimersByTimeAsync(action.pass);
          }
          await vi.advanceTimersByTimeAsync(0);
          if (host.isConnected) continue;
          // With the host away, each message it does not have says that it waits.
          const waits = Object.values(useOutboxStore.getState().entries).filter(
            ({ text, failure }) => failure === null && !host.taken.includes(text),
          );
          expect(waits.map(({ id }) => waitOf(id))).not.toContain(null);
        }
        host.setConnected(true);
        await vi.advanceTimersByTimeAsync(60_000);

        expect(host.taken).toEqual(sent.filter((text) => !takenBack.has(text)));
        // What he took back waits for the chat's composer, and nothing else is left.
        const left = Object.values(useOutboxStore.getState().entries);
        expect(left.map(({ text, failure }) => [text, failure]).toSorted()).toEqual(
          [...takenBack].map((text) => [text, ""]).toSorted(),
        );
      },
    ),
    { numRuns: 300 },
  );
});

it("rule: a refused message comes back with every one behind it, and none is lost or passes it", async () => {
  await assertProperty(
    asyncProperty(
      array(
        oneof(
          { weight: 4, arbitrary: recordOf({ send: boolean(), isRefused: boolean() }) },
          { weight: 1, arbitrary: recordOf({ connected: boolean() }) },
          { weight: 3, arbitrary: recordOf({ pass: integer({ min: 1, max: 400 }) }) },
        ),
        { minLength: 2, maxLength: 12 },
      ),
      integer({ min: 1, max: 300 }),
      async (steps, linkMs) => {
        openEmptyChat();
        const host = new Host(linkMs);
        const sent: string[] = [];
        for (const action of steps) {
          if ("send" in action) {
            const text = `message ${sent.length}`;
            sent.push(text);
            if (action.isRefused) host.refused.add(text);
            void send(text, action.send);
          } else if ("connected" in action) {
            host.setConnected(action.connected);
          } else {
            await vi.advanceTimersByTimeAsync(action.pass);
          }
          await vi.advanceTimersByTimeAsync(0);
        }
        host.setConnected(true);
        await vi.advanceTimersByTimeAsync(60_000);

        const back = selectReturnedEntries(useOutboxStore.getState(), { serverId, agentId });
        const backTexts = back.map(({ text }) => text);
        // Each one is with the agent or on its way back, in the order he wrote them.
        expect([...host.taken, ...backTexts].toSorted()).toEqual(sent.toSorted());
        expect(host.taken).toEqual(sent.filter((text) => !backTexts.includes(text)));
        expect(backTexts).toEqual(sent.filter((text) => backTexts.includes(text)));
        for (const { text, failure } of back) {
          expect(failure).toBe(host.refused.has(text) && failure !== "" ? "The disk is full" : "");
        }
        // One that only came along stands behind a refused one.
        expect(back[0]?.failure ?? "The disk is full").toBe("The disk is full");
        expect(Object.keys(useOutboxStore.getState().entries)).toHaveLength(back.length);
        // The box takes them off the list, also off the saved one.
        for (const { id } of back) useOutboxStore.getState().remove(id);
      },
    ),
    { numRuns: 100 },
  );
});

it("tells the box at once that the list has the message, and once that the host refused it", async () => {
  const host = new Host(100);
  host.refused.add("first");
  const told: string[] = [];
  const sendFromBox = (text: string) =>
    dispatchComposerAgentMessage({
      client: null,
      agentId,
      text,
      attachments: [],
      outbox: createComposerOutbox(serverId, agentId, {
        onListed: () => told.push(`${text} listed`),
        onReturned: () => told.push(`${text} refused`),
      }),
      submission: createMessageSubmissionWriter(serverId),
    });
  const first = sendFromBox("first");
  const second = sendFromBox("second");
  await vi.advanceTimersByTimeAsync(0);
  expect(told).toEqual(["first listed", "second listed"]);
  expect(rows().map((row) => row.text)).toEqual(["first", "second"]);

  await vi.advanceTimersByTimeAsync(1000);
  expect(told).toEqual(["first listed", "second listed", "first refused"]);
  await expect(Promise.all([first, second])).resolves.toEqual(["waiting", "waiting"]);
  // Both left the chat for the box.
  expect(rows()).toEqual([]);
});

it("answers on their way do not come back with a refused message", async () => {
  const host = new Host(100);
  host.refused.add("words");
  void send("words");
  void dispatchComposerAgentMessage({
    client: null,
    agentId,
    text: "Q1 yes",
    attachments: [],
    questionIds: ["Q1"],
    outbox: createComposerOutbox(serverId, agentId),
    submission: createMessageSubmissionWriter(serverId),
  });
  await vi.advanceTimersByTimeAsync(5000);
  expect(host.taken).toEqual(["Q1 yes"]);
  const back = selectReturnedEntries(useOutboxStore.getState(), { serverId, agentId });
  expect(back.map(({ text }) => text)).toEqual(["words"]);
});

it("shows a message sent with no host in the chat until the host has it", async () => {
  const host = new Host(20);
  host.setConnected(false);

  await expect(send("words")).resolves.toBe("waiting");
  await expect(send("for the queue", true)).resolves.toBeNull();

  expect(rows().map((row) => row.text)).toEqual(["words", "for the queue"]);
  expect(rows().map((row) => waitOf(row.clientMessageId))).toEqual(["cancellable", "cancellable"]);
  // A message that did not leave starts no turn.
  const submissions = () => useSessionStore.getState().sessions[serverId]!.messageSubmissions;
  expect(
    submissions()
      .get(agentId)
      ?.every((submission) => submission.waitsForHost),
  ).toBe(true);
  // So the chat shows no work under it.
  const session = useSessionStore.getState().sessions[serverId];
  expect(selectAgentTimelineTurnPresentation(session, agentId).isActive).toBe(false);
  expect(runtime.asked).toBeGreaterThan(0);

  host.setConnected(true);
  await vi.advanceTimersByTimeAsync(1000);
  expect(host.taken).toEqual(["words", "for the queue"]);
  expect(rows().map((row) => waitOf(row.clientMessageId))).toEqual([null, null]);
});

it("shows what he sends before the host answered this run of the app", async () => {
  const sessions = useSessionStore.getState();
  sessions.clearSession(serverId);
  sessions.initializeSession(serverId, null);
  const host = new Host(20);
  host.setConnected(false);
  await send("words");
  await send("for the queue", true);

  // The chat shows the line under a message it holds a record of.
  const recorded = () =>
    useSessionStore
      .getState()
      .sessions[serverId]!.messageSubmissions.get(agentId)
      ?.map((submission) => submission.clientMessageId);
  expect(recorded()).toEqual(rows().map((row) => row.clientMessageId));
  expect(rows().map((row) => waitOf(row.clientMessageId))).toEqual(["cancellable", "cancellable"]);

  host.setConnected(true);
  await vi.advanceTimersByTimeAsync(1000);
  expect(host.taken).toEqual(["words", "for the queue"]);
});

it("keeps the phone's app going when he leaves it with a message on its way into a dead link", async () => {
  let changeAppState = (_state: AppStateStatus) => {};
  const listen = vi.spyOn(AppState, "addEventListener").mockImplementation((_type, listener) => {
    changeAppState = listener;
    return { remove: () => {} };
  });
  startSendOutbox();
  listen.mockRestore();
  const host = new Host(20);
  void send("words");
  await vi.advanceTimersByTimeAsync(5);
  // Words on a live link need no service.
  expect(android.isServiceRunning).toBe(false);

  changeAppState("background");
  await vi.advanceTimersByTimeAsync(5);
  android.mayStart = false;
  host.setConnected(false);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(android.isServiceRunning).toBe(true);

  host.setConnected(true);
  await vi.advanceTimersByTimeAsync(1000);
  expect(host.taken).toEqual(["words"]);
  expect(android.isServiceRunning).toBe(false);

  changeAppState("active");
  android.mayStart = true;
  void send("more words");
  await vi.advanceTimersByTimeAsync(5);
  expect(android.isServiceRunning).toBe(false);
  await vi.advanceTimersByTimeAsync(1000);
  expect(host.taken).toEqual(["words", "more words"]);
});

it.each([false, true])(
  "rule: a message is saved at Send, and leaves with the keyboard's last letter in its place (queue: %s)",
  async (forQueue) => {
    const host = new Host(10);
    let hear = (_text: string) => {};
    const finalText = new Promise<string>((resolve) => {
      hear = resolve;
    });
    const saved = () => Object.values(useOutboxStore.getState().entries).map((entry) => entry.text);
    void send("Châ", forQueue, finalText);
    void send("rồi", forQueue);
    await vi.advanceTimersByTimeAsync(5);
    // An app that is closed now sends this when it opens again.
    expect(saved()).toEqual(["Châ", "rồi"]);
    expect(host.taken).toEqual([]);

    hear("Chậm");
    await vi.advanceTimersByTimeAsync(5);
    expect(saved()).toEqual(["Chậm", "rồi"]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(host.taken).toEqual(["Chậm", "rồi"]);
    expect(saved()).toEqual([]);
  },
);

it("offers no Cancel once the message may have arrived", async () => {
  const host = new Host(100);
  void send("words");
  await vi.advanceTimersByTimeAsync(150);
  host.setConnected(false);
  await vi.advanceTimersByTimeAsync(0);

  const [row] = rows();
  expect(waitOf(row?.clientMessageId)).toBe("may-have-arrived");
  cancelOutboxMessage(row!.clientMessageId!);
  host.setConnected(true);
  await vi.advanceTimersByTimeAsync(1000);
  expect(host.taken).toEqual(["words"]);
});

it("rule: a message its host leaves unanswered for 3 s says so, and the host has to show it lives", async () => {
  await assertProperty(
    asyncProperty(
      integer({ min: 1, max: 4000 }),
      integer({ min: 1, max: 9000 }),
      async (linkMs, at) => {
        useOutboxStore.setState({ entries: {}, waiting: {}, unanswered: {} });
        const host = new Host(linkMs);
        runtime.asked = 0;
        void send("words");
        await vi.advanceTimersByTimeAsync(at);

        const isAnswered = at >= 2 * linkMs;
        const [entry] = Object.values(useOutboxStore.getState().entries);
        expect(waitOf(entry?.id)).toBe(!isAnswered && at >= 3000 ? "sending" : null);
        expect(runtime.asked).toBe(2 * linkMs >= 3000 && at >= 3000 ? 1 : 0);
        await vi.advanceTimersByTimeAsync(60_000);
        expect(host.taken).toEqual(["words"]);
        expect(useOutboxStore.getState().unanswered).toEqual({});
      },
    ),
  );
});

it("says when the message goes out once the silent host turns out to be away", async () => {
  const host = new Host(100_000);
  void send("words");
  await vi.advanceTimersByTimeAsync(4000);
  const [row] = rows();
  expect(waitOf(row!.clientMessageId)).toBe("sending");

  host.setConnected(false);
  await vi.advanceTimersByTimeAsync(5000);
  expect(waitOf(row!.clientMessageId)).toBe("may-have-arrived");
});
