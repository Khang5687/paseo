import { array, assert as assertRule, boolean, constantFrom, property, record } from "fast-check";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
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
const CHATS = ["chat-a", "chat-b"] as const;
type ChatId = (typeof CHATS)[number];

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
  asks: boolean;
  terminalAsks: boolean;
}

/** One host with one row. Chat news and row news travel apart; each keeps its own order. */
class Host {
  private readonly chats: Record<ChatId, ChatState> = { "chat-a": "done", "chat-b": "done" };
  private terminalAsks = false;
  private clock = Date.parse("2026-01-01T12:00:00.000Z");
  private readonly chatNews: { id: ChatId; state: ChatState; at: number }[] = [];
  private readonly rowNews: HostWord[] = [];

  /** What this device has been told so far. */
  readonly known: Record<ChatId, ChatState> = { "chat-a": "done", "chat-b": "done" };
  lastWord: HostWord = { asks: false, terminalAsks: false };
  answeredSinceLastWord = false;
  lastWordLost = false;

  constructor(private readonly saysWhoAsks: boolean) {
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
    for (const id of CHATS) this.showChat(id, "done", this.clock);
    this.showRow(this.lastWord);
  }

  truth(): HostWord {
    return {
      asks: this.terminalAsks || CHATS.some((id) => CHAT_STATES[this.chats[id]].asks),
      terminalAsks: this.terminalAsks,
    };
  }

  setChat(id: ChatId, state: ChatState, rowNewsLost = false): void {
    this.chats[id] = state;
    this.clock += 1000;
    this.chatNews.push({ id, state, at: this.clock });
    this.tellRow(rowNewsLost);
  }

  setTerminal(asks: boolean): void {
    this.terminalAsks = asks;
    this.tellRow(false);
  }

  private tellRow(lost: boolean): void {
    this.lastWordLost = lost;
    if (!lost) this.rowNews.push(this.truth());
  }

  deliverChat(): void {
    const next = this.chatNews.shift();
    if (!next) return;
    const askedBefore = this.knownAsks();
    this.known[next.id] = next.state;
    if (askedBefore && !this.knownAsks()) this.answeredSinceLastWord = true;
    this.showChat(next.id, next.state, next.at);
  }

  deliverRow(): void {
    const next = this.rowNews.shift();
    if (!next) return;
    this.lastWord = next;
    this.answeredSinceLastWord = false;
    this.showRow(next);
  }

  deliverAll(): void {
    while (this.chatNews.length > 0) this.deliverChat();
    while (this.rowNews.length > 0) this.deliverRow();
  }

  knownAsks(): boolean {
    return CHATS.some((id) => CHAT_STATES[this.known[id]].asks);
  }

  private showChat(id: ChatId, state: ChatState, at: number): void {
    const time = new Date(at).toISOString();
    const snapshot = {
      id,
      provider: "claude",
      status: "idle",
      cwd: "/repo",
      workspaceId: ROW,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: time,
      attentionTimestamp: null,
      labels: {},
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
        status: word.asks ? "needs_input" : "running",
        ...(word.asks && this.saysWhoAsks ? { terminalAsks: word.terminalAsks } : {}),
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
function showsAsk(): boolean {
  const sessions = { [HOST]: session() };
  const { status } = rowStatus();
  const asks = status === "needs_input";
  expect(countNeedsYouChats(sessions)).toBe(asks ? 1 : 0);
  expect(listNeedsYouChats(sessions)).toHaveLength(asks ? 1 : 0);
  expect(
    deriveProjectStatus({ workspaces: [{ serverId: HOST, workspaceId: ROW } as never], sessions })
      .bucket,
  ).toBe(status);
  expect(selectMacDockBadgeCount({ sessions })).toBe(
    ["needs_input", "failed", "attention"].includes(status) ? 1 : undefined,
  );
  return asks;
}

afterEach(() => useSessionStore.getState().clearSession(HOST));

const steps = array(
  record({
    kind: constantFrom("chat", "chat", "terminal", "deliverChat", "deliverChat", "deliverRow"),
    id: constantFrom(...CHATS),
    state: constantFrom(...chatStates),
    on: boolean(),
  }),
  { maxLength: 30 },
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
}

describe("a row that waits for an answer", () => {
  test("rule: whatever order the news comes in, no open question is hidden and no answered one stays", () => {
    assertRule(
      property(steps, (run) => {
        useSessionStore.getState().clearSession(HOST);
        const host = new Host(true);
        for (const step of run) {
          take(host, step);
          const shows = showsAsk();
          if (host.knownAsks() || host.lastWord.terminalAsks) expect(shows).toBe(true);
          else if (!host.lastWord.asks || host.answeredSinceLastWord) expect(shows).toBe(false);
        }
        host.deliverAll();
        if (!host.lastWordLost) expect(showsAsk()).toBe(host.truth().asks);
        else if (host.knownAsks()) expect(showsAsk()).toBe(true);
      }),
      { numRuns: 500 },
    );
  });

  test("rule: a host that cannot say whether a terminal asks keeps its word until its next one", () => {
    assertRule(
      property(steps, (run) => {
        useSessionStore.getState().clearSession(HOST);
        const host = new Host(false);
        for (const step of run) {
          take(host, step);
          expect(showsAsk()).toBe(host.knownAsks() || host.lastWord.asks);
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
      expect(showsAsk()).toBe(true);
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
    expect(showsAsk()).toBe(false);
  });

  test("a terminal's question stays when the chat's is answered", () => {
    const host = new Host(true);
    host.setTerminal(true);
    host.setChat("chat-a", "permission");
    host.deliverAll();
    host.setChat("chat-a", "working", true);
    host.deliverChat();
    expect(showsAsk()).toBe(true);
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
