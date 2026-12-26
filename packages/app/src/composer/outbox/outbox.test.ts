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
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DaemonConnectionError } from "@getpaseo/client/internal/daemon-client";
import { dispatchComposerAgentMessage, enqueueComposerAgentMessage } from "@/composer/actions";
import { createMessageSubmissionWriter } from "@/composer/submission/writer";
import { selectAgentTimelineTurnPresentation, useSessionStore } from "@/stores/session-store";
import { createTimelineReplica } from "@/timeline/viewed-timeline-sync";
import { cancelOutboxMessage, createComposerOutbox, showLeftMessages } from "./index";
import { selectMessageWait, useOutboxStore } from "./store";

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

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A host that runs a message id once, behind a link that takes time and drops. */
class Host {
  /** What the agent got, in order. */
  taken: string[] = [];
  private readonly ids = new Set<string>();
  private readonly drops = new Set<() => void>();
  isConnected = true;

  constructor(private readonly linkMs: number) {
    runtime.client = {
      isOwnerOf: this,
      getLastServerInfoMessage: () => null,
      uploadFile: async () => ({ file: null, error: "unused" }),
      sendAgentMessage: (_agent: string, text: string, options: { messageId: string }) =>
        this.call(() => {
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

function send(text: string, forQueue = false) {
  const message = {
    client: null,
    agentId,
    text,
    attachments: [],
    outbox: createComposerOutbox(serverId, agentId),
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

/** The chat shows the line only under a message it holds a record of. */
const isRecorded = (id: string) =>
  useSessionStore
    .getState()
    .sessions[serverId]!.messageSubmissions.get(agentId)
    ?.some((submission) => submission.clientMessageId === id) ?? false;
const waitOf = (id: string | undefined) => selectMessageWait(useOutboxStore.getState(), id);

beforeEach(() => {
  vi.useFakeTimers();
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

  expect(rows().every((row) => isRecorded(row.clientMessageId!))).toBe(true);
  expect(rows().map((row) => waitOf(row.clientMessageId))).toEqual(["cancellable", "cancellable"]);

  host.setConnected(true);
  await vi.advanceTimersByTimeAsync(1000);
  expect(host.taken).toEqual(["words", "for the queue"]);
});

it.each(["before", "after"])(
  "still shows that a message waits when the app starts again and the saved chat comes %s it",
  async (order) => {
    const host = new Host(20);
    host.setConnected(false);
    await send("words");
    const saved = rows();
    const sessions = useSessionStore.getState();
    sessions.clearSession(serverId);
    sessions.initializeSession(serverId, null);

    const readSavedChat = () =>
      createTimelineReplica({
        serverId,
        storage: {
          readTimeline: async () => undefined,
          readTimelineSync: () => ({ agentId, items: saved, range: null, hasOlder: false }),
          commitTimeline: () => {},
        },
        prepareAgent: async () => {},
      }).prepare(agentId);
    if (order === "before") readSavedChat();
    showLeftMessages(serverId, agentId);
    if (order === "after") readSavedChat();
    showLeftMessages(serverId, agentId);

    expect(rows().map((row) => row.text)).toEqual(["words"]);
    expect(isRecorded(saved[0]!.clientMessageId!)).toBe(true);
    expect(waitOf(saved[0]!.clientMessageId)).toBe("cancellable");

    cancelOutboxMessage(saved[0]!.clientMessageId!);
    await vi.advanceTimersByTimeAsync(0);
    expect(rows()).toEqual([]);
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
