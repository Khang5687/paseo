import {
  array,
  assert as assertRule,
  boolean,
  constantFrom,
  oneof,
  property,
  record,
} from "fast-check";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { PARENT_AGENT_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import type { AgentSnapshotPayload } from "@getpaseo/protocol/messages";
import { afterEach, describe, expect, test } from "vitest";
import { deriveProjectStatus } from "@/hooks/sidebar-workspaces-view-model";
import { countNeedsYouChats, listNeedsYouChats } from "@/needs-you/model";
import {
  normalizeWorkspaceDescriptor,
  toDaemonServerInfo,
  useSessionStore,
  type SessionState,
} from "@/stores/session-store";
import { normalizeAgentSnapshot } from "@/utils/agent-snapshots";
import { selectMacDockBadgeCount } from "@/utils/desktop-badge-state";
import { deriveFaviconStatus } from "@/utils/favicon-status";
import { deriveEffectiveWorkspaceStatus } from ".";

const HOST = "host-1";
const ROW = "row-1";

/** What a chat can be doing, and whether it then waits for an answer. */
const CHAT_STATES = {
  done: { asks: false, snapshot: {} },
  working: { asks: false, snapshot: { status: "running" } },
  failed: {
    asks: false,
    snapshot: { status: "error", requiresAttention: true, attentionReason: "error" },
  },
  unread: { asks: false, snapshot: { requiresAttention: true, attentionReason: "finished" } },
  permission: {
    asks: true,
    snapshot: {
      status: "running",
      pendingPermissions: [{ id: "p1", provider: "claude", name: "Bash", kind: "tool", input: {} }],
    },
  },
  "reply ends in a question": {
    asks: true,
    snapshot: { requiresAttention: true, attentionReason: "finished", awaitingAnswer: true },
  },
  "open question": { asks: true, snapshot: { openQuestions: [question()] } },
  "command to run": {
    asks: true,
    commandsOnly: true,
    snapshot: {
      ownerTodos: [
        {
          id: "t1",
          text: "run C1",
          listedAt: "2026-01-01T10:00:00.000Z",
          commands: [{ label: "C1", code: "ls", info: "bash" }],
        },
      ],
    },
  },
  "held question": {
    asks: false,
    snapshot: {
      openQuestions: [{ ...question(), hold: { reason: "later", at: "2026-01-01T10:00:00.000Z" } }],
    },
  },
  "on hold": { asks: false, snapshot: { openQuestions: [question()], pausedBy: "manager" } },
  hidden: { asks: false, snapshot: { openQuestions: [question()], background: true } },
  archived: {
    asks: false,
    snapshot: { openQuestions: [question()], archivedAt: "2026-01-01T10:00:00.000Z" },
  },
} satisfies Record<
  string,
  { asks: boolean; commandsOnly?: boolean; snapshot: Record<string, unknown> }
>;
type ChatState = keyof typeof CHAT_STATES;
const chatStates = Object.keys(CHAT_STATES) as ChatState[];
/**
 * The row's chats. The host counts each one. This device does not count a subagent whose parent is
 * gone or hidden, and it has not loaded the last chat when the row arrives.
 */
const CHATS = {
  "chat-a": {},
  "chat-b": {},
  "parent deleted": { parent: "gone" },
  "parent hidden": { parent: "hidden-parent" },
  "not loaded": {},
} satisfies Record<string, { parent?: string }>;
type ChatId = keyof typeof CHATS;
const chatIds = Object.keys(CHATS) as ChatId[];
const countedHere = (id: ChatId) => !("parent" in CHATS[id]);

function question() {
  return {
    id: "Q1",
    label: "Q1",
    title: "Ship it?",
    body: "",
    pick: null,
    askedAt: "2026-01-01T10:00:00.000Z",
  };
}

interface HostWord {
  agentIds: ChatId[];
  terminal: boolean;
}

const asksIn = (word: HostWord) => word.terminal || word.agentIds.length > 0;

/** One host with one row. Chat news and row news travel apart; each keeps its own order. */
class Host {
  private readonly chats: Record<ChatId, ChatState>;
  private terminal = false;
  private clock = Date.parse("2026-01-01T12:00:00.000Z");
  private readonly chatNews: { id: ChatId; state: ChatState; at: number }[] = [];
  private readonly rowNews: HostWord[] = [];

  /** What this device has been told so far. */
  readonly known: Partial<Record<ChatId, ChatState>> = {};
  lastWord: HostWord;
  /** The chats of the last word this device has seen answered since. */
  readonly seenAnswered = new Set<ChatId>();
  lastWordLost = false;

  constructor(
    private readonly saysWhoAsks: boolean,
    notLoaded: ChatState = "done",
  ) {
    const store = useSessionStore.getState();
    store.initializeSession(HOST, null as unknown as DaemonClient);
    store.updateSessionServerInfo(
      HOST,
      toDaemonServerInfo({
        type: "server_info",
        serverId: HOST,
        status: "server_info",
        hostname: HOST,
        version: "0.0.0",
        features: { ownerTodoCommands: true },
      } as never),
    );
    this.chats = {
      "chat-a": "done",
      "chat-b": "done",
      "parent deleted": "done",
      "parent hidden": "done",
      "not loaded": notLoaded,
    };
    this.showChat("hidden-parent", "hidden", this.clock);
    for (const id of chatIds) {
      if (id === "not loaded") continue;
      this.known[id] = "done";
      this.showChat(id, "done", this.clock);
    }
    this.lastWord = this.truth();
    this.showRow(this.lastWord);
  }

  truth(): HostWord {
    return {
      agentIds: chatIds.filter((id) => CHAT_STATES[this.chats[id]].asks),
      terminal: this.terminal,
    };
  }

  setChat(id: ChatId, state: ChatState, rowNewsLost = false): void {
    this.chats[id] = state;
    this.clock += 1000;
    this.chatNews.push({ id, state, at: this.clock });
    this.tellRow(rowNewsLost);
  }

  setTerminal(asks: boolean): void {
    this.terminal = asks;
    this.tellRow(false);
  }

  private tellRow(lost: boolean): void {
    this.lastWordLost = lost;
    if (!lost) this.rowNews.push(this.truth());
  }

  deliverChat(): void {
    const next = this.chatNews.shift();
    if (!next) return;
    const before = this.known[next.id];
    this.known[next.id] = next.state;
    if (CHAT_STATES[next.state].asks) this.seenAnswered.delete(next.id);
    else if (before && CHAT_STATES[before].asks && this.lastWord.agentIds.includes(next.id)) {
      this.seenAnswered.add(next.id);
    }
    this.showChat(next.id, next.state, next.at);
  }

  deliverRow(): void {
    const next = this.rowNews.shift();
    if (!next) return;
    if (JSON.stringify(next) !== JSON.stringify(this.lastWord)) this.seenAnswered.clear();
    this.lastWord = next;
    this.showRow(next);
  }

  deliverAll(): void {
    this.chatNews.push({ id: "not loaded", state: this.chats["not loaded"], at: this.clock });
    this.deliverNews();
  }

  deliverNews(): void {
    while (this.chatNews.length > 0) this.deliverChat();
    while (this.rowNews.length > 0) this.deliverRow();
  }

  /** A chat this device counts for the row asks, by what the device was told of that chat. */
  knownAsks(): boolean {
    return chatIds.some((id) => {
      const state = this.known[id];
      return state !== undefined && countedHere(id) && CHAT_STATES[state].asks;
    });
  }

  /** The device was told of an open question or a command to run, in any chat of the row. */
  knowsOpenItems(): boolean {
    return chatIds.some((id) =>
      ["open question", "command to run"].includes(this.known[id] ?? "done"),
    );
  }

  /** The host's last word names something this device has not seen answered. */
  wordHolds(): boolean {
    return (
      this.lastWord.terminal || this.lastWord.agentIds.some((id) => !this.seenAnswered.has(id))
    );
  }

  /** The row is sent again with nothing new about who asks, as when a script starts. */
  repeatRow(): void {
    this.showRow(this.lastWord);
  }

  private showChat(id: ChatId | "hidden-parent", state: ChatState, at: number): void {
    const time = new Date(at).toISOString();
    const chat: { parent?: string } = id === "hidden-parent" ? {} : CHATS[id];
    const snapshot = {
      id,
      provider: "claude",
      status: "idle",
      cwd: "/repo",
      workspaceId: ROW,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: time,
      attentionTimestamp: null,
      labels: chat.parent ? { [PARENT_AGENT_ID_LABEL]: chat.parent } : {},
      ...CHAT_STATES[state].snapshot,
    } as unknown as AgentSnapshotPayload;
    useSessionStore
      .getState()
      .setAgents(HOST, (agents) => new Map(agents).set(id, normalizeAgentSnapshot(snapshot, HOST)));
  }

  private showRow(word: HostWord): void {
    useSessionStore.getState().mergeWorkspaces(HOST, [
      normalizeWorkspaceDescriptor({
        id: ROW,
        projectId: "project-1",
        projectDisplayName: "Project",
        projectRootPath: "/repo",
        workspaceDirectory: "/repo",
        projectKind: "git",
        workspaceKind: "checkout",
        name: "row",
        archivingAt: null,
        status: asksIn(word) ? "needs_input" : "running",
        ...(asksIn(word) && this.saysWhoAsks ? { askedBy: word } : {}),
        statusEnteredAt: "2026-01-01T11:00:00.000Z",
        activityAt: null,
        diffStat: null,
        scripts: [],
      }),
    ]);
  }
}

function session(): SessionState {
  const current = useSessionStore.getState().sessions[HOST];
  if (!current) throw new Error("no session");
  return current;
}

function rowStatus() {
  const { workspaces, workspaceAgentActivity } = session();
  return deriveEffectiveWorkspaceStatus({
    serverId: HOST,
    workspace: workspaces.get(ROW)!,
    workspaceAgentActivity,
  });
}

/** Every surface says the same as the row. Returns whether they say it waits for an answer. */
function showsAsk(host: Host): boolean {
  const sessions = { [HOST]: session() };
  const { status } = rowStatus();
  const asks = status === "needs_input";
  // A row that failed keeps its red dot, and Needs you lists it with what its chats still ask.
  const waits = asks || (status === "failed" && host.knowsOpenItems());
  expect(countNeedsYouChats(sessions)).toBe(waits ? 1 : 0);
  expect(listNeedsYouChats(sessions)).toHaveLength(waits ? 1 : 0);
  expect(
    deriveProjectStatus({ workspaces: [{ serverId: HOST, workspaceId: ROW } as never], sessions })
      .bucket,
  ).toBe(status);
  expect(selectMacDockBadgeCount({ sessions })).toBe(
    ["needs_input", "failed", "attention"].includes(status) ? 1 : undefined,
  );
  if (asks) expect(deriveFaviconStatus({ sessions })).toBe("attention");
  return asks;
}

afterEach(() => useSessionStore.getState().clearSession(HOST));

const steps = array(
  record({
    kind: constantFrom(
      "chat",
      "chat",
      "terminal",
      "deliverChat",
      "deliverChat",
      "deliverRow",
      "repeatRow",
    ),
    id: constantFrom<ChatId>("chat-a", "parent deleted", ...chatIds),
    // Asks and answers come most, so that runs hold the turns between them.
    state: oneof(constantFrom<ChatState>("open question", "working"), constantFrom(...chatStates)),
    on: boolean(),
  }),
  { maxLength: 40, size: "max" },
);
interface Step {
  kind: string;
  id: ChatId;
  state: ChatState;
  on: boolean;
}

function take(host: Host, step: Step): void {
  if (step.kind === "chat") host.setChat(step.id, step.state, step.on);
  if (step.kind === "terminal") host.setTerminal(step.on);
  if (step.kind === "deliverChat") host.deliverChat();
  if (step.kind === "deliverRow") host.deliverRow();
  if (step.kind === "repeatRow") host.repeatRow();
}

describe("a row that waits for an answer", () => {
  test("rule: whatever order the news comes in, no open question is hidden and no answered one stays", () => {
    assertRule(
      property(steps, constantFrom(...chatStates), (run, notLoaded) => {
        useSessionStore.getState().clearSession(HOST);
        const host = new Host(true, notLoaded);
        for (const step of run) {
          take(host, step);
          expect(showsAsk(host)).toBe(host.knownAsks() || host.wordHolds());
        }
        host.deliverAll();
        if (!host.lastWordLost) expect(showsAsk(host)).toBe(asksIn(host.truth()));
        else if (host.knownAsks()) expect(showsAsk(host)).toBe(true);
      }),
      { numRuns: 500 },
    );
  });

  test("rule: a host that cannot say who asks keeps its word until its next one", () => {
    assertRule(
      property(steps, constantFrom(...chatStates), (run, notLoaded) => {
        useSessionStore.getState().clearSession(HOST);
        const host = new Host(false, notLoaded);
        for (const step of run) {
          take(host, step);
          expect(showsAsk(host)).toBe(host.knownAsks() || asksIn(host.lastWord));
        }
      }),
      { numRuns: 300 },
    );
  });

  test.each(chatStates.filter((state) => CHAT_STATES[state].asks))(
    "shows a chat's own ask (%s) while the host still says running, and drops it once answered",
    (state) => {
      const host = new Host(true);
      host.setChat("chat-a", state, true);
      host.deliverChat();
      expect(session().workspaces.get(ROW)?.status).toBe("running");
      expect(showsAsk(host)).toBe(true);
      expect(rowStatus().commandsOnly).toBe(state === "command to run");

      host.setChat("chat-a", "working", true);
      host.deliverChat();
      expect(rowStatus().status).toBe("running");
    },
  );

  test("the host's older word does not bring an answered question back", () => {
    const host = new Host(true);
    host.setChat("chat-a", "permission");
    host.deliverAll();
    host.setChat("chat-a", "working", true);
    host.deliverChat();
    expect(session().workspaces.get(ROW)?.status).toBe("needs_input");
    expect(showsAsk(host)).toBe(false);
  });

  test.each(["parent deleted", "parent hidden", "not loaded"] as const)(
    "a question in another chat (%s) stays when this one is answered",
    (other) => {
      const host = new Host(true, "open question");
      if (other !== "not loaded") {
        host.setChat("not loaded", "done");
        host.setChat(other, "open question");
      }
      host.setChat("chat-a", "open question");
      host.deliverNews();
      host.setChat("chat-a", "working", true);
      host.deliverNews();
      expect(showsAsk(host)).toBe(true);
    },
  );

  test("an answered question stays answered when the row is sent again for another reason", () => {
    const host = new Host(true);
    host.setChat("chat-a", "open question");
    host.deliverAll();
    host.setChat("chat-a", "working", true);
    host.deliverChat();
    host.repeatRow();
    expect(showsAsk(host)).toBe(false);
  });

  test("a chat this device does not count itself still shows when it asks again", () => {
    const host = new Host(true);
    host.setChat("parent deleted", "open question");
    host.deliverNews();
    host.setChat("parent deleted", "working", true);
    host.deliverNews();
    expect(showsAsk(host)).toBe(false);
    host.setChat("parent deleted", "open question", true);
    host.deliverNews();
    expect(showsAsk(host)).toBe(true);
  });

  test("a chat that left the list and comes back asking is not taken for answered", () => {
    const host = new Host(true);
    host.setChat("parent deleted", "open question");
    host.deliverNews();
    host.setChat("parent deleted", "working", true);
    host.deliverNews();
    useSessionStore.getState().setAgents(HOST, (agents) => {
      const rest = new Map(agents);
      rest.delete("parent deleted");
      return rest;
    });
    host.setChat("parent deleted", "open question", true);
    host.deliverNews();
    expect(showsAsk(host)).toBe(true);
  });

  test("the host's next word about who asks starts fresh", () => {
    const host = new Host(true);
    host.setChat("chat-a", "open question");
    host.deliverNews();
    host.setChat("chat-a", "working", true);
    host.deliverNews();
    host.setTerminal(true);
    host.deliverNews();
    expect(session().workspaces.get(ROW)?.answeredAgentIds).toBeUndefined();
    expect(showsAsk(host)).toBe(true);
  });

  test("a command to run counts when the host's info comes after the chat", () => {
    const store = useSessionStore.getState();
    const host = new Host(true);
    const info = session().serverInfo!;
    store.updateSessionServerInfo(HOST, { ...info, features: {} });
    host.setChat("chat-a", "command to run", true);
    host.deliverChat();
    expect(showsAsk(host)).toBe(false);
    store.updateSessionServerInfo(HOST, info);
    expect(showsAsk(host)).toBe(true);
  });

  test("a terminal's question stays when the chat's is answered", () => {
    const host = new Host(true);
    host.setTerminal(true);
    host.setChat("chat-a", "permission");
    host.deliverAll();
    host.setChat("chat-a", "working", true);
    host.deliverChat();
    expect(showsAsk(host)).toBe(true);
  });

  test("Needs you counts the wait from the ask, not from when the chat began to run", () => {
    const host = new Host(true);
    host.setChat("chat-a", "open question", true);
    host.deliverChat();
    expect(listNeedsYouChats({ [HOST]: session() })[0]?.waitingSince).toBe(
      Date.parse("2026-01-01T10:00:00.000Z"),
    );
  });
});
