/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import {
  array,
  assert as assertProperty,
  boolean,
  constantFrom,
  oneof,
  property,
  string,
  tuple,
  uniqueArray,
} from "fast-check";
import { afterEach, describe, expect, it, onTestFinished } from "vitest";

import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { WorkspaceDescriptorPayload } from "@getpaseo/protocol/messages";
import { wrapSpokenInput } from "@getpaseo/protocol/voice/spoken-input";

import {
  normalizeWorkspaceDescriptor,
  selectAgentLoadingWait,
  selectAgentSentMessages,
  selectAgentTimelineTurnPresentation,
  selectAgentTurnPresentation,
  selectAgentTimelineState,
  toDaemonServerInfo,
  useSessionStore,
  useSessionStreamStore,
  type Agent,
  type WorkspaceDescriptor,
} from "./session-store";
import type { StreamItem } from "../types/stream";
import { reduceTurnLiveness, type TurnLivenessTransition } from "@/timeline/turn-liveness";

function createTestAgent(agentId: string): Agent {
  return {
    serverId: "test-server",
    id: agentId,
    provider: "codex",
    status: "idle",
    turn: { phase: "idle", cancellationRequestId: null },
    createdAt: new Date(0),
    updatedAt: new Date(0),
    lastUserMessageAt: null,
    lastActivityAt: new Date(0),
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: false,
      supportsMcpServers: false,
      supportsReasoningStream: false,
      supportsToolInvocations: false,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: null,
    cwd: "/repo",
    model: null,
    parentAgentId: null,
    labels: {},
  };
}

function applyTestTurn(
  serverId: string,
  agentId: string,
  transition: TurnLivenessTransition | readonly TurnLivenessTransition[],
): void {
  useSessionStore.getState().setAgents(serverId, (agents) => {
    const agent = agents.get(agentId) ?? createTestAgent(agentId);
    const transitions = Array.isArray(transition) ? transition : [transition];
    const turn = transitions.reduce(reduceTurnLiveness, agent.turn);
    const next = new Map(agents);
    next.set(agentId, { ...agent, status: turn.phase === "open" ? "running" : "idle", turn });
    return next;
  });
}

function createWorkspace(
  input: Partial<WorkspaceDescriptor> & Pick<WorkspaceDescriptor, "id">,
): WorkspaceDescriptor {
  return {
    createdAt: null,
    lastUserMessageAt: null,
    id: input.id,
    projectId: input.projectId ?? "project-1",
    projectDisplayName: input.projectDisplayName ?? "Project 1",
    projectCustomName: input.projectCustomName ?? null,
    projectRootPath: input.projectRootPath ?? "/repo",
    workspaceDirectory: input.workspaceDirectory ?? "/repo",
    projectKind: input.projectKind ?? "git",
    workspaceKind: input.workspaceKind ?? "local_checkout",
    name: input.name ?? "main",
    status: input.status ?? "done",
    statusEnteredAt: input.statusEnteredAt ?? null,
    archivingAt: input.archivingAt ?? null,
    diffStat: input.diffStat ?? null,
    scripts: input.scripts ?? [],
  };
}

afterEach(() => {
  useSessionStore.getState().clearSession("test-server");
});

function initializeTestSession(): void {
  useSessionStore.getState().initializeSession("test-server", null as unknown as DaemonClient);
}

function getTestSessionReferences() {
  const state = useSessionStore.getState();
  const session = state.sessions["test-server"];
  if (!session) {
    throw new Error("test session is not initialized");
  }
  return {
    sessions: state.sessions,
    session,
    workspaces: session.workspaces,
  };
}

function submittedMessage(clientMessageId: string): Extract<StreamItem, { kind: "user_message" }> {
  return {
    kind: "user_message",
    id: clientMessageId,
    clientMessageId,
    text: clientMessageId,
    timestamp: new Date("2026-07-31T10:00:00.000Z"),
  };
}

function hasSubmittedMessage(items: readonly StreamItem[] | undefined, clientMessageId: string) {
  return items?.some(
    (item) => item.kind === "user_message" && item.clientMessageId === clientMessageId,
  );
}

function permutations<T>(values: readonly T[]): T[][] {
  if (values.length === 0) return [[]];
  return values.flatMap((value, index) =>
    permutations([...values.slice(0, index), ...values.slice(index + 1)]).map((suffix) =>
      [value].concat(suffix),
    ),
  );
}

function taskTexts(tasks: ReadonlyArray<{ text: string }>): string[] {
  return tasks.map((task) => task.text);
}

describe("who hears a write", () => {
  const serverId = "test-server";
  const agentId = "agent-1";
  const cursor = (endSeq: number) => ({ epoch: "epoch-1", startSeq: 1, endSeq });
  const reply = (text: string): StreamItem => ({
    kind: "assistant_message",
    id: "reply-1",
    text,
    timestamp: new Date(0),
  });

  function countNotifications() {
    initializeTestSession();
    const heard = { store: 0, stream: 0 };
    onTestFinished(useSessionStore.subscribe(() => void (heard.store += 1)));
    onTestFinished(useSessionStreamStore.subscribe(() => void (heard.stream += 1)));
    return heard;
  }

  function countSelections() {
    const selected = { store: 0, stream: 0 };
    renderHook(() => {
      useSessionStore(() => void (selected.store += 1));
      useSessionStreamStore(() => void (selected.stream += 1));
    });
    return selected;
  }

  it("tells only stream readers about rows and the timeline cursor", () => {
    const heard = countNotifications();
    const store = useSessionStore.getState();

    store.setAgentStreamState(serverId, agentId, { head: [reply("One")], cursor: cursor(1) });
    store.setAgentStreamState(serverId, agentId, { tail: [reply("One")], head: [] });
    store.setAgentStreamTail(serverId, new Map());
    store.setAgentStreamHead(serverId, new Map([[agentId, [reply("Two")]]]));
    store.clearAgentStreamHead(serverId, agentId);
    store.setAgentTimelineCursor(serverId, new Map([[agentId, cursor(2)]]));

    expect(heard).toEqual({ store: 0, stream: 6 });
    const session = useSessionStore.getState().sessions[serverId];
    expect(session?.agentTimelineCursor.get(agentId)?.endSeq).toBe(2);
  });

  it("tells everyone when the same write brings tasks, an acknowledged or a delivered message", () => {
    const heard = countNotifications();
    const store = useSessionStore.getState();

    store.setAgentStreamState(serverId, agentId, {
      head: [reply("One")],
      taskSnapshot: [{ text: "Inspect", status: "pending", completed: false }],
    });
    expect(heard).toEqual({ store: 1, stream: 1 });

    store.beginAgentMessageSubmission(serverId, agentId, {
      kind: "user_message",
      id: "client-1",
      clientMessageId: "client-1",
      text: "Go on",
      timestamp: new Date(0),
    });
    expect(heard).toEqual({ store: 2, stream: 2 });

    store.setAgentStreamState(serverId, agentId, {
      head: [reply("Two")],
      acknowledgedClientMessageIds: ["client-1"],
    });
    expect(heard).toEqual({ store: 3, stream: 3 });

    store.setAgentStreamState(serverId, agentId, {
      head: [reply("Three")],
      deliveredQueueMessageIds: ["queued-1"],
    });
    expect(heard).toEqual({ store: 4, stream: 4 });
  });

  it("tells everyone when a session is added or removed", () => {
    const heard = countNotifications();
    const store = useSessionStore.getState();

    store.initializeSession("other-server", null);
    store.clearSession("other-server");

    expect(heard).toEqual({ store: 2, stream: 2 });
  });

  it("runs a selector of the default hook only for the writes it may read", () => {
    initializeTestSession();
    const selected = countSelections();
    const mounted = { ...selected };

    act(() =>
      useSessionStore.getState().setAgentStreamState(serverId, agentId, { head: [reply("One")] }),
    );
    expect(selected.store).toBe(mounted.store);
    expect(selected.stream).toBeGreaterThan(mounted.stream);

    act(() => useSessionStore.getState().setIsPlayingAudio(serverId, true));
    expect(selected.store).toBeGreaterThan(mounted.store);
  });

  it("gives a listener the newest state when an earlier one wrote again", () => {
    initializeTestSession();
    const playing: boolean[] = [];
    const isPlaying = (state: { sessions: Record<string, { isPlayingAudio: boolean }> }) =>
      state.sessions[serverId]?.isPlayingAudio === true;
    onTestFinished(
      useSessionStore.subscribe((state) => {
        if (isPlaying(state)) state.setIsPlayingAudio(serverId, false);
      }),
    );
    onTestFinished(useSessionStore.subscribe(isPlaying, (value) => playing.push(value)));
    onTestFinished(useSessionStore.subscribe((state) => void playing.push(isPlaying(state))));

    useSessionStore.getState().setIsPlayingAudio(serverId, true);

    expect(playing).toEqual([false, false]);
  });
});

describe("agent task state", () => {
  it("notifies the task subscriber only when its task snapshot changes", () => {
    initializeTestSession();
    const snapshots: string[][] = [];
    const unsubscribe = useSessionStore.subscribe(
      (state) => state.sessions["test-server"]?.agentTasks.get("agent-1") ?? [],
      (tasks) => snapshots.push(taskTexts(tasks)),
    );

    const tasks = [{ id: "1", text: "Inspect", status: "pending" as const, completed: false }];
    useSessionStore
      .getState()
      .setAgentStreamState("test-server", "agent-1", { taskSnapshot: tasks });
    useSessionStore.getState().setIsPlayingAudio("test-server", true);
    useSessionStore
      .getState()
      .setAgentStreamState("test-server", "agent-1", { taskSnapshot: [...tasks] });
    useSessionStore.getState().setAgentStreamState("test-server", "agent-1", {
      taskSnapshot: [{ ...tasks[0], status: "completed", completed: true }],
    });
    unsubscribe();

    expect(snapshots).toEqual([["Inspect"], ["Inspect"]]);
  });

  it("restores the latest task snapshot from an authoritative timeline", () => {
    initializeTestSession();
    const todo: StreamItem = {
      kind: "todo_list",
      id: "todo-1",
      provider: "codex",
      timestamp: new Date("2026-08-11T10:00:00.000Z"),
      activity: { type: "started", task: "Verify" },
      items: [{ text: "Verify", status: "in_progress", completed: false }],
    };

    useSessionStore.getState().applyAgentTimelineResponseState("test-server", "agent-1", {
      items: [todo],
      head: [],
      range: null,
      older: "none",
      newer: false,
      synchronized: true,
      acknowledgedClientMessageIds: [],
    });

    expect(useSessionStore.getState().sessions["test-server"]?.agentTasks.get("agent-1")).toEqual(
      todo.items,
    );
  });
});

it("rule: my sent messages are offered again, a script's never", () => {
  const words = oneof(
    constantFrom(
      "run the tests",
      "<b>bold</b>",
      "Đổi màu 🙂",
      "[agent] hi",
      "line one\n\nline two",
    ),
    string({ minLength: 1 }).filter((text) => text.trim() === text && text !== ""),
  );
  const message = tuple(words, constantFrom("mine", "mine, spoken", "a script's"));
  const run = property(
    uniqueArray(message, { selector: ([text]) => text, maxLength: 6 }),
    (all) => {
      initializeTestSession();
      const raw = all.map(([text, from]) => {
        if (from === "mine") return text;
        if (from === "mine, spoken") return wrapSpokenInput(text, "dictation");
        return `<system-agent-home kind="script">\n${text}\n</system-agent-home>`;
      });
      useSessionStore.getState().applyAgentTimelineResponseState("test-server", "agent-1", {
        items: raw.map((text, index) => ({ ...submittedMessage(`m${index}`), text })),
        head: [],
        range: { epoch: "epoch-1", startSeq: 1, endSeq: raw.length + 1 },
        older: "none",
        newer: false,
        synchronized: true,
        acknowledgedClientMessageIds: [],
      });
      const mine = all.filter(([, from]) => from !== "a script's").map(([text]) => text);
      expect(
        selectAgentSentMessages(useSessionStore.getState().sessions["test-server"], "agent-1"),
      ).toEqual(mine.toReversed());
    },
  );
  assertProperty(run);
});

describe("agent timeline state", () => {
  it("commits canonical items, range, and older availability as one synced state", () => {
    initializeTestSession();
    const items: StreamItem[] = [
      {
        kind: "assistant_message",
        id: "canonical-row",
        text: "canonical",
        timestamp: new Date("2026-07-27T10:00:00.000Z"),
      },
    ];

    useSessionStore.getState().applyAgentTimelineResponseState("test-server", "agent-1", {
      items,
      head: [],
      range: { epoch: "epoch-1", startSeq: 51, endSeq: 100 },
      older: "available",
      newer: false,
      synchronized: true,
      acknowledgedClientMessageIds: [],
    });

    expect(
      selectAgentTimelineState(useSessionStore.getState().sessions["test-server"], "agent-1"),
    ).toEqual({
      status: "synced",
      items,
      range: { epoch: "epoch-1", startSeq: 51, endSeq: 100 },
      older: "available",
      newer: "none",
    });
  });

  it("represents an empty authoritative timeline without inventing a range", () => {
    initializeTestSession();
    useSessionStore.getState().applyAgentTimelineResponseState("test-server", "agent-1", {
      items: [],
      head: [],
      range: null,
      older: "none",
      newer: false,
      synchronized: true,
      acknowledgedClientMessageIds: [],
    });

    expect(
      selectAgentTimelineState(useSessionStore.getState().sessions["test-server"], "agent-1"),
    ).toEqual({ status: "synced", items: [], range: null, older: "none", newer: "none" });
  });

  it("lists sent messages newest first, including the live head", () => {
    initializeTestSession();
    const sent = (id: string, text: string) => ({ ...submittedMessage(id), text });
    useSessionStore.getState().applyAgentTimelineResponseState("test-server", "agent-1", {
      items: [sent("m1", "fix the auth bug"), sent("m2", "add tests"), sent("m3", "add tests")],
      head: [sent("m4", "  "), sent("m5", "refactor the wrong module")],
      range: { epoch: "epoch-1", startSeq: 1, endSeq: 5 },
      older: "none",
      newer: false,
      synchronized: true,
      acknowledgedClientMessageIds: [],
    });

    expect(
      selectAgentSentMessages(useSessionStore.getState().sessions["test-server"], "agent-1"),
    ).toEqual(["refactor the wrong module", "add tests", "fix the auth bug"]);
    expect(selectAgentSentMessages(undefined, "agent-1")).toEqual([]);
  });

  it("preserves older availability when an applied response leaves it unchanged", () => {
    initializeTestSession();
    const store = useSessionStore.getState();
    store.applyAgentTimelineResponseState("test-server", "agent-1", {
      items: [],
      head: [],
      range: { epoch: "epoch-1", startSeq: 200, endSeq: 240 },
      older: "available",
      newer: false,
      synchronized: true,
      acknowledgedClientMessageIds: [],
    });

    store.applyAgentTimelineResponseState("test-server", "agent-1", {
      items: [],
      head: [],
      range: { epoch: "epoch-1", startSeq: 200, endSeq: 240 },
      older: "unchanged",
      newer: false,
      synchronized: false,
      acknowledgedClientMessageIds: [],
    });

    expect(
      selectAgentTimelineState(useSessionStore.getState().sessions["test-server"], "agent-1"),
    ).toEqual({
      status: "synced",
      items: [],
      range: { epoch: "epoch-1", startSeq: 200, endSeq: 240 },
      older: "available",
      newer: "none",
    });
  });

  it("stores turn liveness transitions without duplicating their policy", () => {
    initializeTestSession();
    const store = useSessionStore.getState();
    applyTestTurn("test-server", "agent-1", {
      type: "snapshot",
      activeTurn: { turnId: "turn-1", startedAt: null },
    });
    expect(store.getSession("test-server")?.agents.get("agent-1")?.turn).toEqual({
      phase: "open",
      turnId: "turn-1",
      startedAt: null,
      cancellationRequestId: null,
    });

    applyTestTurn("test-server", "agent-1", {
      type: "snapshot",
      activeTurn: null,
    });
    expect(store.getSession("test-server")?.agents.get("agent-1")?.turn).toEqual({
      phase: "idle",
      cancellationRequestId: null,
    });
  });
});

describe("what a loading agent pane waits on", () => {
  const session = () => useSessionStore.getState().sessions["test-server"];
  const wait = (agentId = "agent-1") => selectAgentLoadingWait(session(), agentId);

  it("waits on the cache for an agent until the cached directory is read", () => {
    initializeTestSession();

    expect(wait()).toEqual({ waitingFor: "agent", source: "cache" });
  });

  it("waits on the host for an agent the cached directory did not have", () => {
    initializeTestSession();
    useSessionStore.getState().markCachedDirectoryRestored("test-server");

    expect(wait()).toEqual({ waitingFor: "agent", source: "host" });
  });

  it("waits on the history cache for a cached agent once the directory is read", () => {
    initializeTestSession();
    useSessionStore
      .getState()
      .setAgents("test-server", new Map([["agent-1", createTestAgent("agent-1")]]));
    useSessionStore.getState().markCachedDirectoryRestored("test-server");

    expect(wait()).toEqual({ waitingFor: "history", source: "cache" });
  });

  it("waits on the host for history the cache did not have", () => {
    initializeTestSession();
    useSessionStore
      .getState()
      .setAgents("test-server", new Map([["agent-1", createTestAgent("agent-1")]]));
    useSessionStore.getState().markCachedTimelineRestored("test-server", "agent-1");

    expect(wait()).toEqual({ waitingFor: "history", source: "host" });
  });
});

describe("message submission ordering", () => {
  const agentId = "agent-1";
  const clientMessageId = "client-1";
  const startedAt = new Date("2026-07-31T10:00:01.000Z");
  const steps = [
    "accept",
    "canonical-row",
    "stream-open",
    "snapshot-idle",
    "snapshot-open",
    "stream-close",
  ] as const;

  function applyStep(step: (typeof steps)[number]): void {
    const store = useSessionStore.getState();
    if (step === "accept") {
      store.acceptAgentMessageSubmission("test-server", agentId, clientMessageId);
      return;
    }
    if (step === "canonical-row") {
      store.setAgentStreamState("test-server", agentId, {
        acknowledgedClientMessageIds: [clientMessageId],
      });
      return;
    }
    if (step === "stream-open") {
      applyTestTurn("test-server", agentId, {
        type: "stream_open",
        turn: { turnId: "turn-1", startedAt },
      });
      return;
    }
    if (step === "snapshot-open") {
      applyTestTurn("test-server", agentId, {
        type: "snapshot",
        activeTurn: { turnId: "turn-1", startedAt },
      });
      return;
    }
    if (step === "snapshot-idle") {
      applyTestTurn("test-server", agentId, {
        type: "snapshot",
        activeTurn: null,
      });
      return;
    }
    applyTestTurn("test-server", agentId, {
      type: "stream_close",
      turnId: "turn-1",
    });
  }

  it("keeps every ordering active until its canonical row and settles at quiescence", () => {
    const continuityViolations: string[] = [];
    const settlementViolations: string[] = [];

    for (const ordering of permutations(steps)) {
      useSessionStore.getState().clearSession("test-server");
      initializeTestSession();
      useSessionStore
        .getState()
        .beginAgentMessageSubmission("test-server", agentId, submittedMessage(clientMessageId));
      let canonicalObserved = false;

      for (const step of ordering) {
        applyStep(step);
        canonicalObserved ||= step === "canonical-row";
        const presentation = selectAgentTurnPresentation(
          useSessionStore.getState().sessions["test-server"],
          agentId,
        );
        if (!canonicalObserved && !presentation.isActive) {
          continuityViolations.push(`${ordering.join(" → ")}: inactive after ${step}`);
        }
      }

      const store = useSessionStore.getState();
      store.acceptAgentMessageSubmission("test-server", agentId, clientMessageId);
      store.setAgentStreamState("test-server", agentId, {
        acknowledgedClientMessageIds: [clientMessageId],
      });
      applyTestTurn("test-server", agentId, [
        { type: "stream_close", turnId: "turn-1" },
        { type: "snapshot", activeTurn: null },
      ]);
      const settled = selectAgentTurnPresentation(
        useSessionStore.getState().sessions["test-server"],
        agentId,
      );
      if (settled.isActive) settlementViolations.push(ordering.join(" → "));
    }

    expect({ continuityViolations, settlementViolations }).toEqual({
      continuityViolations: [],
      settlementViolations: [],
    });
  });

  it("publishes the optimistic row and active presentation in one store notification", () => {
    initializeTestSession();
    const notifications: Array<{ hasOptimisticRow: boolean; isActive: boolean }> = [];
    const unsubscribe = useSessionStreamStore.subscribe((state) => {
      const session = state.sessions["test-server"];
      notifications.push({
        hasOptimisticRow:
          hasSubmittedMessage(session?.agentStreamTail.get(agentId), clientMessageId) === true,
        isActive: selectAgentTurnPresentation(session, agentId).isActive,
      });
    });

    useSessionStore
      .getState()
      .beginAgentMessageSubmission("test-server", agentId, submittedMessage(clientMessageId));
    unsubscribe();

    expect(notifications).toEqual([{ hasOptimisticRow: true, isActive: true }]);
  });

  it("keeps another unacknowledged submission active after one row is acknowledged", () => {
    initializeTestSession();
    const store = useSessionStore.getState();
    store.beginAgentMessageSubmission("test-server", agentId, submittedMessage(clientMessageId));
    store.beginAgentMessageSubmission("test-server", agentId, submittedMessage("client-2"));
    store.acceptAgentMessageSubmission("test-server", agentId, clientMessageId);
    store.setAgentStreamState("test-server", agentId, {
      acknowledgedClientMessageIds: [clientMessageId],
    });

    expect(
      selectAgentTurnPresentation(useSessionStore.getState().sessions["test-server"], agentId)
        .isActive,
    ).toBe(true);
  });

  describe("on a link too slow to bring the sent message back", () => {
    const FIRST_PROMPT_AT = new Date("2026-12-23T04:34:21.000Z");
    const SECOND_PROMPT_AT = new Date("2026-12-23T04:38:20.000Z");

    /** The agent's row reaches the app: idle, with the host's last message at the given time. */
    function idleRowArrives(lastUserMessageAt: Date | null): void {
      useSessionStore.getState().setAgents("test-server", (agents) => {
        const agent = agents.get(agentId) ?? createTestAgent(agentId);
        return new Map(agents).set(agentId, { ...agent, lastUserMessageAt });
      });
    }
    function turns() {
      const session = useSessionStore.getState().sessions["test-server"];
      return {
        composer: selectAgentTurnPresentation(session, agentId).isActive,
        chat: selectAgentTimelineTurnPresentation(session, agentId),
      };
    }

    it("drops Stop once the agent's row says it took the message and is idle", () => {
      initializeTestSession();
      idleRowArrives(FIRST_PROMPT_AT);
      const store = useSessionStore.getState();
      store.beginAgentMessageSubmission("test-server", agentId, submittedMessage(clientMessageId));
      expect(turns()).toMatchObject({
        composer: true,
        chat: { isActive: true, isAwaitingMessages: false },
      });

      idleRowArrives(SECOND_PROMPT_AT);
      expect(turns()).toMatchObject({
        composer: false,
        chat: { isActive: true, isAwaitingMessages: true },
      });

      store.setAgentStreamState("test-server", agentId, {
        acknowledgedClientMessageIds: [clientMessageId],
      });
      expect(turns()).toMatchObject({
        composer: false,
        chat: { isActive: false, isAwaitingMessages: false },
      });
    });

    // The agent's row and the chat's messages come over their own streams, each in order. Every
    // message is sent once the row told of the one before it.
    function followNews(isNewChat: boolean, allNews: string[]): void {
      useSessionStore.getState().clearSession("test-server");
      initializeTestSession();
      const store = useSessionStore.getState();
      const taken: string[] = [];
      let sent = 0;
      let works = false;
      const app = { knows: 0, sawWork: false, acknowledged: 0 };
      const promptedAt = () =>
        isNewChat && taken.length === 0
          ? null
          : new Date(FIRST_PROMPT_AT.getTime() + taken.length * 1000);
      idleRowArrives(promptedAt());
      for (const step of allNews) {
        if (step === "send" && app.knows === sent && !app.sawWork) {
          sent += 1;
          store.beginAgentMessageSubmission("test-server", agentId, submittedMessage(`m${sent}`));
        } else if (step === "agent takes" && taken.length < sent && !works) {
          taken.push(`m${taken.length + 1}`);
          works = true;
        } else if (step === "agent ends") {
          works = false;
        } else if (step === "row") {
          const turn = { turnId: `turn-${taken.length}`, startedAt: null };
          idleRowArrives(promptedAt());
          applyTestTurn("test-server", agentId, {
            type: "snapshot",
            activeTurn: works ? turn : null,
          });
          app.knows = taken.length;
          app.sawWork = works;
        } else if (step === "messages") {
          store.setAgentStreamState("test-server", agentId, {
            acknowledgedClientMessageIds: taken.slice(app.acknowledged),
          });
          app.acknowledged = taken.length;
        }
        const waits = Math.max(app.knows, app.acknowledged) < sent;
        expect(turns().composer).toBe(app.sawWork || waits);
        expect(turns().chat.isActive).toBe(app.sawWork || app.acknowledged < sent);
      }
    }

    it("rule: Stop shows while the agent works or has not taken my message, however late the messages come", () => {
      const news = constantFrom("send", "agent takes", "agent ends", "row", "row", "messages");
      const allNews = array(news, { minLength: 4, maxLength: 24 });
      assertProperty(property(boolean(), allNews, followNews));
    });

    it("keeps Stop while the row is still the one from before the message", () => {
      initializeTestSession();
      idleRowArrives(FIRST_PROMPT_AT);
      const store = useSessionStore.getState();
      store.beginAgentMessageSubmission("test-server", agentId, submittedMessage(clientMessageId));
      store.acceptAgentMessageSubmission("test-server", agentId, clientMessageId);

      idleRowArrives(FIRST_PROMPT_AT);

      expect(turns()).toMatchObject({
        composer: true,
        chat: { isActive: true, isAwaitingMessages: false },
      });
    });
  });

  it("reconciles a created-agent row without creating a submission transaction", () => {
    initializeTestSession();
    const message = submittedMessage(clientMessageId);

    const handedOff = useSessionStore
      .getState()
      .handoffCreatedAgentUserMessage("test-server", agentId, message);

    const session = useSessionStore.getState().sessions["test-server"];
    expect({
      handedOff,
      tail: session?.agentStreamTail.get(agentId),
      head: session?.agentStreamHead.get(agentId) ?? [],
      submissions: session?.messageSubmissions.get(agentId) ?? [],
    }).toEqual({
      handedOff: true,
      tail: [message],
      head: [],
      submissions: [],
    });
  });
});

describe("normalizeWorkspaceDescriptor", () => {
  it("normalizes workspace scripts and invalid activity timestamps", () => {
    const scripts = [
      {
        scriptName: "web",
        type: "service" as const,
        hostname: "web.paseo.localhost",
        port: 3000,
        proxyUrl: "http://web.paseo.localhost:6767",
        lifecycle: "running" as const,
        health: "healthy" as const,
        exitCode: null,
        terminalId: null,
      },
    ];
    const workspace = normalizeWorkspaceDescriptor({
      id: "1",
      projectId: "1",
      projectDisplayName: "Project 1",
      projectRootPath: "/repo",
      workspaceDirectory: "/repo",
      projectKind: "git",
      workspaceKind: "checkout",
      name: "main",
      archivingAt: null,
      status: "running",
      statusEnteredAt: null,
      activityAt: "not-a-date",
      diffStat: null,
      scripts,
    });

    expect(workspace.scripts).toEqual([
      {
        scriptName: "web",
        type: "service",
        hostname: "web.paseo.localhost",
        port: 3000,
        proxyUrl: "http://web.paseo.localhost:6767",
        lifecycle: "running",
        health: "healthy",
        exitCode: null,
        terminalId: null,
      },
    ]);
    expect(workspace.scripts).not.toBe(scripts);
  });

  it("canonicalizes the workspace directory and treats a blank one as empty", () => {
    const canonical = normalizeWorkspaceDescriptor({
      id: "1",
      projectId: "1",
      projectDisplayName: "Project 1",
      projectRootPath: "/repo",
      workspaceDirectory: "/repo/app/",
      projectKind: "git",
      workspaceKind: "checkout",
      name: "main",
      archivingAt: null,
      status: "done",
      statusEnteredAt: null,
      activityAt: null,
      diffStat: null,
      scripts: [],
    });
    expect(canonical.workspaceDirectory).toBe("/repo/app");

    const blank = normalizeWorkspaceDescriptor({
      id: "1",
      projectId: "1",
      projectDisplayName: "Project 1",
      projectRootPath: "/repo",
      workspaceDirectory: "   ",
      projectKind: "git",
      workspaceKind: "checkout",
      name: "main",
      archivingAt: null,
      status: "done",
      statusEnteredAt: null,
      activityAt: null,
      diffStat: null,
      scripts: [],
    });
    expect(blank.workspaceDirectory).toBe("");
  });

  it("preserves persisted workspace branch for cold-start fallback", () => {
    const withBranch = normalizeWorkspaceDescriptor({
      id: "1",
      projectId: "1",
      projectDisplayName: "Project 1",
      projectRootPath: "/repo",
      workspaceDirectory: "/repo",
      projectKind: "git",
      workspaceKind: "worktree",
      name: "feat/idle",
      branch: "feat/idle",
      archivingAt: null,
      status: "done",
      statusEnteredAt: null,
      activityAt: null,
      diffStat: null,
      scripts: [],
    });
    expect(withBranch.branch).toBe("feat/idle");
  });

  it("preserves informational workspace parentage", () => {
    const payload = {
      id: "child",
      parentWorkspaceId: "parent",
      projectId: "1",
      projectDisplayName: "Project 1",
      projectRootPath: "/repo",
      workspaceDirectory: "/repo",
      projectKind: "git",
      workspaceKind: "checkout",
      name: "main",
      archivingAt: null,
      status: "done",
      statusEnteredAt: null,
      activityAt: null,
      diffStat: null,
      scripts: [],
    } as WorkspaceDescriptorPayload;

    const workspace = normalizeWorkspaceDescriptor(payload);

    expect(workspace.parentWorkspaceId).toBe("parent");
    expect(
      normalizeWorkspaceDescriptor({ ...payload, parentWorkspaceId: undefined }).parentWorkspaceId,
    ).toBeUndefined();
  });

  it("defaults missing scripts to an empty array", () => {
    const payload = {
      id: "1",
      projectId: "1",
      projectDisplayName: "Project 1",
      projectRootPath: "/repo",
      workspaceDirectory: "/repo",
      projectKind: "git",
      workspaceKind: "checkout",
      name: "main",
      archivingAt: null,
      status: "done",
      statusEnteredAt: null,
      activityAt: null,
      diffStat: null,
      scripts: [],
    } as WorkspaceDescriptorPayload;

    const workspace = normalizeWorkspaceDescriptor(payload);

    expect(workspace.scripts).toEqual([]);
  });

  it("defaults missing archivingAt to null", () => {
    const payload = {
      id: "1",
      projectId: "1",
      projectDisplayName: "Project 1",
      projectRootPath: "/repo",
      workspaceDirectory: "/repo",
      projectKind: "git",
      workspaceKind: "checkout",
      name: "main",
      status: "done",
      activityAt: null,
      diffStat: null,
      scripts: [],
    } as unknown as WorkspaceDescriptorPayload;

    const workspace = normalizeWorkspaceDescriptor(payload);

    expect(workspace.archivingAt).toBeNull();
  });

  it("normalizes statusEnteredAt strings to Date and missing or null values to null", () => {
    const basePayload = {
      id: "1",
      projectId: "1",
      projectDisplayName: "Project 1",
      projectRootPath: "/repo",
      workspaceDirectory: "/repo",
      projectKind: "git",
      workspaceKind: "checkout",
      name: "main",
      status: "running",
      activityAt: null,
      diffStat: null,
      scripts: [],
    } satisfies Omit<WorkspaceDescriptorPayload, "statusEnteredAt" | "archivingAt">;

    const withString = normalizeWorkspaceDescriptor({
      ...basePayload,
      archivingAt: null,
      statusEnteredAt: "2026-05-12T09:30:00.000Z",
    });
    const withNull = normalizeWorkspaceDescriptor({
      ...basePayload,
      archivingAt: null,
      statusEnteredAt: null,
    });
    const missing = normalizeWorkspaceDescriptor({
      ...basePayload,
      archivingAt: null,
    } as unknown as WorkspaceDescriptorPayload);

    expect(withString.statusEnteredAt).toEqual(new Date("2026-05-12T09:30:00.000Z"));
    expect(withNull.statusEnteredAt).toBeNull();
    expect(missing.statusEnteredAt).toBeNull();
  });

  it("preserves project placement from workspace descriptor payloads", () => {
    const workspace = normalizeWorkspaceDescriptor({
      id: "1",
      projectId: "remote:github.com/acme/app",
      projectDisplayName: "acme/app",
      projectRootPath: "/repo/app",
      workspaceDirectory: "/repo/app",
      projectKind: "git",
      workspaceKind: "local_checkout",
      name: "main",
      archivingAt: null,
      status: "done",
      statusEnteredAt: null,
      activityAt: null,
      diffStat: null,
      scripts: [],
      project: {
        projectKey: "remote:github.com/acme/app",
        projectName: "acme/app",
        checkout: {
          cwd: "/repo/app",
          isGit: true,
          currentBranch: "main",
          remoteUrl: "https://github.com/acme/app.git",
          worktreeRoot: "/repo/app",
          isPaseoOwnedWorktree: false,
          mainRepoRoot: null,
        },
      },
    });

    expect(workspace.project).toEqual({
      projectKey: "remote:github.com/acme/app",
      projectName: "acme/app",
      checkout: {
        cwd: "/repo/app",
        isGit: true,
        currentBranch: "main",
        remoteUrl: "https://github.com/acme/app.git",
        worktreeRoot: "/repo/app",
        isPaseoOwnedWorktree: false,
        mainRepoRoot: null,
      },
    });
  });
});

describe("mergeWorkspaces", () => {
  it("preserves scripts on merged workspace entries", () => {
    const store = useSessionStore.getState();
    store.initializeSession("test-server", null as unknown as DaemonClient);
    store.setWorkspaces(
      "test-server",
      new Map([["/repo/main", createWorkspace({ id: "/repo/main", scripts: [] })]]),
    );

    store.mergeWorkspaces("test-server", [
      createWorkspace({
        id: "/repo/main",
        scripts: [
          {
            scriptName: "web",
            type: "service",
            hostname: "web.paseo.localhost",
            port: 3000,
            proxyUrl: "http://web.paseo.localhost:6767",
            lifecycle: "running",
            health: "healthy",
            exitCode: null,
            terminalId: null,
          },
        ],
      }),
    ]);

    expect(store.getSession("test-server")?.workspaces.get("/repo/main")?.scripts).toEqual([
      {
        scriptName: "web",
        type: "service",
        hostname: "web.paseo.localhost",
        port: 3000,
        proxyUrl: "http://web.paseo.localhost:6767",
        lifecycle: "running",
        health: "healthy",
        exitCode: null,
        terminalId: null,
      },
    ]);
  });

  it("clears a pending restore without replacing the map for an equal descriptor", () => {
    const store = useSessionStore.getState();
    initializeTestSession();
    const workspace = createWorkspace({ id: "/repo/main" });
    store.mergeWorkspaces("test-server", [workspace]);
    store.setWorkspaceRestoreStatus("test-server", workspace.id, "restoring");
    const before = getTestSessionReferences();

    store.mergeWorkspaces("test-server", [{ ...workspace, scripts: [...workspace.scripts] }]);

    const session = store.getSession("test-server");
    expect(session?.restoringWorkspaces.has(workspace.id)).toBe(false);
    expect(session?.workspaces).toBe(before.workspaces);
  });

  it("preserves identity when merging content-equal workspace descriptors", () => {
    const store = useSessionStore.getState();
    initializeTestSession();
    const workspace = createWorkspace({ id: "/repo/main" });

    store.mergeWorkspaces("test-server", [workspace]);
    const first = getTestSessionReferences();

    store.mergeWorkspaces("test-server", [{ ...workspace, scripts: [...workspace.scripts] }]);
    const second = getTestSessionReferences();

    expect(second.sessions).toBe(first.sessions);
    expect(second.session).toBe(first.session);
    expect(second.workspaces).toBe(first.workspaces);
    expect(second.workspaces.get("/repo/main")).toBe(first.workspaces.get("/repo/main"));
  });

  it("preserves unaffected workspace entry identity when one workspace changes", () => {
    const store = useSessionStore.getState();
    initializeTestSession();
    const workspaceA = createWorkspace({ id: "/repo/a", name: "main" });
    const workspaceB = createWorkspace({ id: "/repo/b", name: "feature" });

    store.mergeWorkspaces("test-server", [workspaceA, workspaceB]);
    const before = getTestSessionReferences();
    const beforeA = before.workspaces.get("/repo/a");
    const beforeB = before.workspaces.get("/repo/b");

    store.mergeWorkspaces("test-server", [{ ...workspaceA, status: "running" }]);
    const after = getTestSessionReferences();

    expect(after.sessions).not.toBe(before.sessions);
    expect(after.session).not.toBe(before.session);
    expect(after.workspaces).not.toBe(before.workspaces);
    expect(after.workspaces.get("/repo/a")).not.toBe(beforeA);
    expect(after.workspaces.get("/repo/b")).toBe(beforeB);
  });

  it("uses incoming null diff stat as authoritative", () => {
    const store = useSessionStore.getState();
    initializeTestSession();
    const workspace = createWorkspace({
      id: "/repo/main",
      diffStat: { additions: 2, deletions: 1 },
    });
    store.mergeWorkspaces("test-server", [workspace]);
    const before = getTestSessionReferences();

    store.mergeWorkspaces("test-server", [{ ...workspace, diffStat: null }]);
    const after = getTestSessionReferences();

    expect(after.sessions).not.toBe(before.sessions);
    expect(after.session).not.toBe(before.session);
    expect(after.workspaces).not.toBe(before.workspaces);
    expect(after.workspaces.get(workspace.id)?.diffStat).toBeNull();
  });
});

describe("setWorkspaces", () => {
  it("preserves identity when replacing workspaces with content-equal entries", () => {
    const store = useSessionStore.getState();
    initializeTestSession();
    const workspace = createWorkspace({ id: "/repo/main" });
    store.setWorkspaces("test-server", new Map([[workspace.id, workspace]]));
    const before = getTestSessionReferences();

    store.setWorkspaces(
      "test-server",
      new Map([[workspace.id, { ...workspace, scripts: [...workspace.scripts] }]]),
    );
    const after = getTestSessionReferences();

    expect(after.sessions).toBe(before.sessions);
    expect(after.session).toBe(before.session);
    expect(after.workspaces).toBe(before.workspaces);
    expect(after.workspaces.get(workspace.id)).toBe(before.workspaces.get(workspace.id));
  });
});

describe("removeWorkspace", () => {
  it("preserves identity when removing a missing workspace", () => {
    const store = useSessionStore.getState();
    initializeTestSession();
    const workspace = createWorkspace({ id: "/repo/main" });
    store.setWorkspaces("test-server", new Map([[workspace.id, workspace]]));
    const before = getTestSessionReferences();

    store.removeWorkspace("test-server", "/repo/missing");
    const after = getTestSessionReferences();

    expect(after.sessions).toBe(before.sessions);
    expect(after.session).toBe(before.session);
    expect(after.workspaces).toBe(before.workspaces);
  });
});

describe("setAgentOverlay", () => {
  it("rolls back cleanly when an overlaid agent moves from agentDetails to agents mid-write", () => {
    const store = useSessionStore.getState();
    initializeTestSession();
    const initial = { ...createTestAgent("agent-1"), thinkingOptionId: "low" };
    store.setAgentDetails("test-server", new Map([["agent-1", initial]]));

    // User edits thinking while the agent is only in agentDetails.
    store.setAgentOverlay("test-server", "agent-1", (agent) => ({
      ...agent,
      thinkingOptionId: "high",
    }));
    expect(
      useSessionStore.getState().sessions["test-server"]?.agentDetails.get("agent-1")
        ?.thinkingOptionId,
    ).toBe("high");

    // Directory accept promotes the agent into `agents`, then clears `agentDetails`.
    store.setAgents("test-server", new Map([["agent-1", initial]]));
    store.setAgentDetails("test-server", new Map());
    expect(
      useSessionStore.getState().sessions["test-server"]?.agents.get("agent-1")?.thinkingOptionId,
    ).toBe("high");

    // Write fails -> clearing the overlay rolls `agents` back to the daemon value ("low").
    store.setAgentOverlay("test-server", "agent-1", null);
    expect(
      useSessionStore.getState().sessions["test-server"]?.agents.get("agent-1")?.thinkingOptionId,
    ).toBe("low");
  });
});

describe("updateSessionServerInfo", () => {
  it("preserves and updates password status, auth mode, and permissions", () => {
    const store = useSessionStore.getState();
    initializeTestSession();

    store.updateSessionServerInfo("test-server", {
      serverId: "srv-1",
      hostname: "devbox",
      version: "0.19.0",
      passwordConfigured: false,
      passwordManagedByEnv: false,
      localCredentialAuth: true,
      permissions: ["daemon.manage", "access.manage"],
      features: { daemonPasswordManagement: true },
    });

    const first = useSessionStore.getState().sessions["test-server"]?.serverInfo;
    expect(first?.passwordConfigured).toBe(false);
    expect(first?.passwordManagedByEnv).toBe(false);
    expect(first?.localCredentialAuth).toBe(true);
    expect(first?.permissions).toEqual(["daemon.manage", "access.manage"]);

    // Content-equal update keeps session identity stable.
    const beforeSame = getTestSessionReferences();
    store.updateSessionServerInfo("test-server", {
      serverId: "srv-1",
      hostname: "devbox",
      version: "0.19.0",
      passwordConfigured: false,
      passwordManagedByEnv: false,
      localCredentialAuth: true,
      permissions: ["daemon.manage", "access.manage"],
      features: { daemonPasswordManagement: true },
    });
    expect(getTestSessionReferences().session).toBe(beforeSame.session);

    // Live password change propagates immediately.
    store.updateSessionServerInfo("test-server", {
      serverId: "srv-1",
      hostname: "devbox",
      version: "0.19.0",
      passwordConfigured: true,
      passwordManagedByEnv: false,
      localCredentialAuth: true,
      permissions: ["daemon.manage", "access.manage"],
      features: { daemonPasswordManagement: true },
    });
    const updated = useSessionStore.getState().sessions["test-server"]?.serverInfo;
    expect(updated?.passwordConfigured).toBe(true);
    expect(updated?.localCredentialAuth).toBe(true);
  });

  it("keeps a session with no credential apart from a host that does not name one", () => {
    const info = {
      status: "server_info",
      serverId: "srv-1",
      hostname: "devbox",
      version: "0.22.4",
    } as const;

    expect(toDaemonServerInfo({ ...info, currentCredentialId: null })).toHaveProperty(
      "currentCredentialId",
      null,
    );
    expect(toDaemonServerInfo(info)).not.toHaveProperty("currentCredentialId");
  });
});
