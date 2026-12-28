import {
  array,
  assert as assertProperty,
  boolean,
  commands,
  constantFrom,
  modelRun,
  nat,
  property,
  record,
  tuple,
  type Command,
} from "fast-check";
import { describe, expect, test } from "vitest";
import type { AgentOpenQuestion, AgentOwnerTodo } from "@getpaseo/protocol/messages";
import type { Agent, WorkspaceDescriptor } from "@/stores/session-store";
import { answerKey } from "@/questions/answer-store";
import type { PendingPermission } from "@/types/shared";
import { findAskingChat } from "@/workspace-status/asking-chats";
import {
  chatListState,
  countNeedsYouChats,
  holdPlaces,
  listChatWaitingCommandTodos,
  listHeldQuestionChats,
  listNeedsYouChats,
  listOwnerTodos,
  openChatInput,
  withoutAnswersOnTheWay,
  type ChatPlaces,
  type ListedHost,
  type NeedsYouSessionInput,
  type OwnerTodoSessionInput,
} from "./model";

function workspace(
  id: string,
  status: WorkspaceDescriptor["status"],
  enteredAt: string | null,
  extra: Partial<WorkspaceDescriptor> = {},
): WorkspaceDescriptor {
  return {
    id,
    createdAt: null,
    lastUserMessageAt: null,
    projectId: "repo",
    projectDisplayName: "Repo",
    projectRootPath: "/repo",
    workspaceDirectory: `/repo/${id}`,
    projectKind: "git",
    workspaceKind: "worktree",
    name: id,
    title: `Chat ${id}`,
    status,
    statusEnteredAt: enteredAt ? new Date(enteredAt) : null,
    archivingAt: null,
    diffStat: null,
    scripts: [],
    ...extra,
  };
}

function question(id: string): AgentOpenQuestion {
  return { id, label: id, title: `Title ${id}`, body: "", pick: "yes", askedAt: "2026-01-01" };
}

function session(input: {
  workspaces: WorkspaceDescriptor[];
  agents?: Record<string, { workspaceId: string; openQuestions?: AgentOpenQuestion[] }>;
  permissions?: PendingPermission[];
}): NeedsYouSessionInput {
  const agents = new Map<string, Agent>();
  const threadAgents = new Map<string, { agentIds: string[]; children: Agent[] }>();
  for (const [agentId, agent] of Object.entries(input.agents ?? {})) {
    agents.set(agentId, { id: agentId, openQuestions: agent.openQuestions } as Agent);
    const thread = threadAgents.get(agent.workspaceId) ?? { agentIds: [], children: [] };
    thread.agentIds.push(agentId);
    threadAgents.set(agent.workspaceId, thread);
  }
  return {
    workspaces: new Map(input.workspaces.map((entry) => [entry.id, entry])),
    workspaceAgentActivity: new Map(),
    threadAgents,
    agents,
    pendingPermissions: new Map(
      (input.permissions ?? []).map((permission) => [permission.key, permission]),
    ),
    serverInfo: null,
  };
}

function permissionBox(agentId: string, id: string): PendingPermission {
  return {
    key: `${agentId}:${id}`,
    agentId,
    request: { id, provider: "claude", name: "Bash", kind: "tool" } as PendingPermission["request"],
  };
}

describe("Needs you", () => {
  test("lists waiting chats on every host, the longest waiting first", () => {
    const sessions = {
      omen: session({
        workspaces: [
          workspace("new", "needs_input", "2026-01-01T12:00:00Z"),
          workspace("busy", "running", "2026-01-01T08:00:00Z"),
          workspace("unknown", "needs_input", null),
        ],
      }),
      mac: session({ workspaces: [workspace("old", "needs_input", "2026-01-01T09:00:00Z")] }),
    };

    expect(listNeedsYouChats(sessions).map((chat) => chat.key)).toEqual([
      "mac:old",
      "omen:new",
      "omen:unknown",
    ]);
    expect(countNeedsYouChats(sessions)).toBe(3);
  });

  test("leaves out hidden and archiving chats", () => {
    const sessions = {
      omen: session({
        workspaces: [
          workspace("hidden", "needs_input", "2026-01-01T09:00:00Z", { background: true }),
          workspace("going", "needs_input", "2026-01-01T09:00:00Z", {
            archivingAt: "2026-01-01T10:00:00Z",
          }),
        ],
      }),
    };

    expect(listNeedsYouChats(sessions)).toEqual([]);
    expect(countNeedsYouChats(sessions)).toBe(0);
  });

  test("gives each chat only its own agents' questions and permission boxes", () => {
    const sessions = {
      omen: session({
        workspaces: [
          workspace("a", "needs_input", "2026-01-01T09:00:00Z"),
          workspace("b", "needs_input", "2026-01-01T10:00:00Z"),
        ],
        agents: {
          main: { workspaceId: "a", openQuestions: [question("Q1"), question("Q2")] },
          quiet: { workspaceId: "a", openQuestions: [] },
          other: { workspaceId: "b", openQuestions: [question("Q1")] },
        },
        permissions: [permissionBox("other", "p1")],
      }),
    };

    const [a, b] = listNeedsYouChats(sessions);
    expect(a?.questionGroups.map((group) => [group.agentId, group.questions.length])).toEqual([
      ["main", 2],
    ]);
    expect(a?.permissions).toEqual([]);
    expect(b?.questionGroups.map((group) => group.agentId)).toEqual(["other"]);
    expect(b?.permissions.map((entry) => entry.key)).toEqual(["other:p1"]);
  });

  test("a chat on hold asks him nothing: no cards, no to-dos, no gray line, no number", () => {
    const ask = (onHold: boolean) => {
      const omen = session({
        workspaces: [workspace("chat", "failed", "2026-01-01T09:00:00Z")],
        agents: {
          main: {
            workspaceId: "chat",
            openQuestions: [
              question("Q1"),
              { ...question("Q2"), hold: { reason: "demo", heldAt: "2026-01-01" } },
            ],
          },
        },
        permissions: [permissionBox("main", "box")],
      });
      const main = omen.agents.get("main")!;
      omen.agents.set("main", {
        ...main,
        ownerTodos: [{ id: "t1", text: "Buy a cable", listedAt: "2026-01-01" }],
        ...(onHold ? { pausedAt: "2026-01-01", pausedBy: "main" } : {}),
      });
      const features = { ownerTodos: true } as NonNullable<
        NonNullable<NeedsYouSessionInput["serverInfo"]>["features"]
      >;
      const sessions = {
        omen: { ...omen, serverInfo: { features } as NeedsYouSessionInput["serverInfo"] },
      };
      return {
        count: countNeedsYouChats(sessions),
        chats: listNeedsYouChats(sessions, () => true).length,
        todos: listOwnerTodos(sessions).length,
        heldLines: listHeldQuestionChats(sessions).length,
      };
    };

    expect(ask(false)).toEqual({ count: 1, chats: 1, todos: 1, heldLines: 1 });
    expect(ask(true)).toEqual({ count: 0, chats: 0, todos: 0, heldLines: 0 });
  });

  test("held questions are not cards; a chat that holds questions gets one gray line", () => {
    const held = (id: string, reason: string, heldAt: string): AgentOpenQuestion => ({
      ...question(id),
      hold: { reason, heldAt },
    });
    const sessions = {
      omen: session({
        // The host does not count held questions, so a chat that only holds is not waiting.
        workspaces: [
          workspace("verses", "done", null, { title: "Going to the verses" }),
          workspace("mixed", "needs_input", "2026-01-01T09:00:00Z"),
          workspace("hidden", "done", null, { background: true }),
        ],
        agents: {
          bible: {
            workspaceId: "verses",
            openQuestions: [
              held("Q742", "after the build", "2026-01-01T08:00:00Z"),
              held("Q743", "after the demo page", "2026-01-01T09:00:00Z"),
              held("Q744", "after the demo page", "2026-01-01T09:00:00Z"),
            ],
          },
          paseo: {
            workspaceId: "mixed",
            openQuestions: [held("Q10", "", "2026-01-01T09:00:00Z"), question("Q11")],
          },
          secret: { workspaceId: "hidden", openQuestions: [held("Q1", "x", "2026-01-01")] },
        },
      }),
    };

    const waiting = listNeedsYouChats(sessions);
    expect(waiting.map((chat) => chat.key)).toEqual(["omen:mixed"]);
    expect(waiting[0]?.questionGroups[0]?.questions.map((entry) => entry.id)).toEqual(["Q11"]);
    expect(countNeedsYouChats(sessions)).toBe(1);
    expect(
      listHeldQuestionChats(sessions).map((chat) => [chat.title, chat.count, chat.reason]),
    ).toEqual([
      ["Chat mixed", 1, ""],
      ["Going to the verses", 3, "after the demo page"],
    ]);
  });

  test("your to-dos come from every chat on hosts that track them, the oldest listed first", () => {
    function todo(id: string, listedAt: string): AgentOwnerTodo {
      return { id, text: `Do ${id}`, listedAt };
    }
    function host(
      features: { ownerTodos?: boolean },
      chats: Array<{ workspace: WorkspaceDescriptor; agentId: string; todos: AgentOwnerTodo[] }>,
    ): NeedsYouSessionInput & OwnerTodoSessionInput {
      const agents = new Map<string, Agent>();
      const threadAgents = new Map<string, { agentIds: string[]; children: Agent[] }>();
      for (const chat of chats) {
        agents.set(chat.agentId, {
          id: chat.agentId,
          cwd: `/agents/${chat.agentId}`,
          ownerTodos: chat.todos,
        } as Agent);
        threadAgents.set(chat.workspace.id, { agentIds: [chat.agentId], children: [] });
      }
      return {
        workspaces: new Map(chats.map((chat) => [chat.workspace.id, chat.workspace])),
        workspaceAgentActivity: new Map(),
        threadAgents,
        agents,
        pendingPermissions: new Map(),
        serverInfo: { serverId: "s", hostname: null, version: null, features },
      };
    }
    const sessions = {
      omen: host({ ownerTodos: true }, [
        {
          workspace: workspace("bible", "done", null, { projectCustomName: "Bible" }),
          agentId: "a1",
          todos: [todo("t-late", "2026-01-02T00:00:00Z"), todo("t-late2", "2026-01-02T00:00:00Z")],
        },
        {
          workspace: workspace("hidden", "done", null, { background: true }),
          agentId: "a2",
          todos: [todo("t-hidden", "2026-01-01T00:00:00Z")],
        },
      ]),
      mac: host({ ownerTodos: true }, [
        {
          workspace: workspace("paseo", "running", null),
          agentId: "a3",
          todos: [todo("t-early", "2026-01-01T00:00:00Z")],
        },
      ]),
      old: host({}, [
        {
          workspace: workspace("stock", "done", null),
          agentId: "a4",
          todos: [todo("t-old", "2026-01-01T00:00:00Z")],
        },
      ]),
    };

    const rows = listOwnerTodos(sessions);
    expect(rows.map((row) => [row.todo.id, row.projectName, row.title, row.cwd])).toEqual([
      ["t-early", "Repo", "Chat paseo", "/agents/a3"],
      ["t-late", "Bible", "Chat bible", "/agents/a1"],
      ["t-late2", "Bible", "Chat bible", "/agents/a1"],
    ]);
    // To-dos with no command never make a chat wait or add to the purple count.
    expect(listNeedsYouChats(sessions)).toEqual([]);
    expect(countNeedsYouChats(sessions)).toBe(0);
  });

  test("a chat waiting on a command to-do names the command; an old host names none", () => {
    const runC35: AgentOwnerTodo = {
      id: "t-run",
      text: "run C35",
      commands: [
        { label: "C35", code: "rm -rf ~/tmp/old", info: "bash", title: "deletes the old folder" },
      ],
      listedAt: "2026-01-01T00:00:00Z",
    };
    const pay: AgentOwnerTodo = { id: "t-pay", text: "pay", listedAt: "2026-01-01T00:00:00Z" };
    function host(features: { ownerTodos?: boolean; ownerTodoCommands?: boolean }) {
      const agents = new Map<string, Agent>([
        ["a1", { id: "a1", ownerTodos: [pay, runC35] } as Agent],
      ]);
      return {
        // The host sets needs_input for the command to-do; the app reads that status.
        workspaces: new Map([["w", workspace("w", "needs_input", "2026-01-01T00:00:00Z")]]),
        workspaceAgentActivity: new Map(),
        threadAgents: new Map([["w", { agentIds: ["a1"], children: [] }]]),
        agents,
        pendingPermissions: new Map(),
        serverInfo: { serverId: "s", hostname: null, version: null, features },
      } satisfies NeedsYouSessionInput;
    }

    const sessions = { omen: host({ ownerTodos: true, ownerTodoCommands: true }) };
    expect(listNeedsYouChats(sessions).map((chat) => chat.waitingCommands)).toEqual([["C35"]]);
    expect(listNeedsYouChats(sessions)[0].waitingCommandNames).toEqual(["deletes the old folder"]);
    expect(countNeedsYouChats(sessions)).toBe(1);
    expect(
      listNeedsYouChats({ old: host({ ownerTodos: true }) }).map((chat) => chat.waitingCommands),
    ).toEqual([[]]);
  });

  test("the chat's waiting line shows only to-dos with a command", () => {
    const runBoth: AgentOwnerTodo = {
      id: "t-both",
      text: "run C35 then C36",
      commands: [
        { label: "C35", code: "echo a", info: "bash" },
        { label: "C36", code: "echo b", info: "bash" },
      ],
      listedAt: "2026-01-01T00:00:00Z",
    };
    const runAgain: AgentOwnerTodo = {
      id: "t-again",
      text: "run C35 again on the Mac",
      commands: [{ label: "C35", code: "echo a", info: "bash" }],
      listedAt: "2026-01-01T00:00:00Z",
    };
    const pay: AgentOwnerTodo = { id: "t-pay", text: "pay", listedAt: "2026-01-01T00:00:00Z" };
    const base = {
      serverId: "omen",
      workspaceId: "w",
      agentId: "a1",
      hostWaitsOnCommands: true,
      workspace: workspace("w", "needs_input", null),
      agent: { cwd: "/agents/a1", ownerTodos: [pay, runBoth, runAgain] },
    };

    const rows = listChatWaitingCommandTodos(base);
    expect(rows.map((row) => [row.todo.id, row.cwd])).toEqual([
      ["t-both", "/agents/a1"],
      ["t-again", "/agents/a1"],
    ]);
    // A chat with plain to-dos only never waits, so it shows no line.
    expect(listChatWaitingCommandTodos({ ...base, agent: { ownerTodos: [pay] } })).toEqual([]);
    // A host without command waits, and a hidden chat, show none either.
    expect(listChatWaitingCommandTodos({ ...base, hostWaitsOnCommands: false })).toEqual([]);
    expect(
      listChatWaitingCommandTodos({
        ...base,
        workspace: workspace("w", "done", null, { background: true }),
      }),
    ).toEqual([]);
  });

  test("a chat that failed with a question open is on the list and counts", () => {
    const failed = workspace("w", "failed", "2026-01-01T09:00:00Z");
    const with_ = (openQuestions: AgentOpenQuestion[]) => ({
      omen: session({ workspaces: [failed], agents: { a: { workspaceId: "w", openQuestions } } }),
    });
    expect(listNeedsYouChats(with_([question("Q1")])).map((chat) => chat.key)).toEqual(["omen:w"]);
    expect(countNeedsYouChats(with_([question("Q1")]))).toBe(1);
    expect(listNeedsYouChats(with_([]))).toEqual([]);
  });
});

// One agent's questions as a chat can hold them: asked, held for later, or none.
const asks = array(constantFrom("open", "held"), { maxLength: 3 });
const toQuestions = (states: readonly string[]) =>
  states.map((state, index) =>
    state === "open"
      ? question(`Q${index}`)
      : { ...question(`Q${index}`), hold: { reason: "", heldAt: "2026-01-01" } },
  );

test("rule: a failed chat still asks him what it asked, on the list and in the number", () => {
  const asksHim = (agent: { asks: string[]; command: boolean }) =>
    agent.asks.includes("open") || agent.command;
  const chat = record({
    status: constantFrom<WorkspaceDescriptor["status"]>("failed", "needs_input"),
    agents: array(record({ asks, command: boolean() }), { maxLength: 3 }),
    hidden: boolean(),
  });
  assertProperty(
    property(array(chat, { maxLength: 6 }), (chats) => {
      const workspaces = chats.map(({ status, hidden }, index) =>
        workspace(`w${index}`, status, null, { background: hidden }),
      );
      const agents: NonNullable<Parameters<typeof session>[0]["agents"]> = {};
      for (const [index, { agents: inChat }] of chats.entries()) {
        for (const [position, agent] of inChat.entries()) {
          const openQuestions = toQuestions(agent.asks);
          agents[`w${index}-${position}`] = { workspaceId: `w${index}`, openQuestions };
        }
      }
      const host = session({ workspaces, agents });
      host.serverInfo = {
        serverId: "omen",
        hostname: null,
        version: null,
        features: { ownerTodos: true, ownerTodoCommands: true },
      };
      for (const [index, { agents: inChat }] of chats.entries()) {
        for (const [position, { command }] of inChat.entries()) {
          const agent = host.agents.get(`w${index}-${position}`);
          if (!agent || !command) continue;
          const run = { label: "C1", code: "ls", info: "bash" };
          agent.ownerTodos = [{ id: "t", text: "run C1", listedAt: "2026-01-01", commands: [run] }];
        }
      }
      const waiting = chats.flatMap(({ status, agents: inChat, hidden }, index) => {
        const waits = status === "needs_input" || inChat.some(asksHim);
        return waits && !hidden ? [`omen:w${index}`] : [];
      });
      const listed = listNeedsYouChats({ omen: host }).map((entry) => entry.key);
      expect(listed.sort()).toEqual(waiting.sort());
      expect(countNeedsYouChats({ omen: host })).toBe(waiting.length);
    }),
  );
});

test("rule: Open chat goes to the agent whose question or box waits, also beside other agents", () => {
  const agent = record({ asks, box: boolean() });
  assertProperty(
    property(array(agent, { minLength: 1, maxLength: 5 }), (inChat) => {
      const ids = inChat.map((_, index) => `agent-${index}`);
      const [chat] = listNeedsYouChats({
        omen: session({
          workspaces: [workspace("w", "needs_input", "2026-01-01T09:00:00Z")],
          agents: Object.fromEntries(
            inChat.map((entry, index) => [
              ids[index],
              { workspaceId: "w", openQuestions: toQuestions(entry.asks) },
            ]),
          ),
          permissions: inChat.flatMap((entry, index) =>
            entry.box ? [permissionBox(ids[index], "p")] : [],
          ),
        }),
      });
      const target = openChatInput(chat).target;
      const waitsOnHim = ids.filter(
        (_, index) => inChat[index].asks.includes("open") || inChat[index].box,
      );
      if (waitsOnHim.length === 0) expect(target).toBeUndefined();
      else {
        expect(target?.kind).toBe("agent");
        expect(waitsOnHim).toContain(target?.kind === "agent" ? target.agentId : null);
      }
    }),
  );
});

const minute = (count: number) => new Date(Date.UTC(2026, 0, 1, 0, count)).toISOString();

const command = (listedAt: string, extra: Partial<AgentOwnerTodo> = {}): AgentOwnerTodo => ({
  id: `run-${listedAt}`,
  text: "run C1",
  commands: [{ label: "C1", code: "ls", info: "bash" }],
  listedAt,
  ...extra,
});

function hostWith(agents: Record<string, Partial<Agent>>): NeedsYouSessionInput {
  const omen = session({
    workspaces: [workspace("w", "needs_input", minute(9))],
    agents: Object.fromEntries(Object.keys(agents).map((id) => [id, { workspaceId: "w" }])),
  });
  omen.agents = new Map(
    Object.entries(agents).map(([id, agent]) => [
      id,
      {
        id,
        workspaceId: "w",
        status: "idle",
        turn: { phase: "idle", cancellationRequestId: null },
        pendingPermissions: [],
        updatedAt: new Date(minute(9)),
        labels: {},
        ...agent,
      } as Agent,
    ]),
  );
  omen.serverInfo = {
    serverId: "omen",
    hostname: null,
    version: null,
    features: { ownerTodos: true, ownerTodoCommands: true },
  };
  return omen;
}

function openChatAgent(agents: Record<string, Partial<Agent>>): string | null {
  const [chat] = listNeedsYouChats({ omen: hostWith(agents) });
  const target = openChatInput(chat).target;
  return target?.kind === "agent" ? target.agentId : null;
}

const atWork: Partial<Agent> = {
  status: "running",
  turn: { phase: "open", turnId: "t", startedAt: null, cancellationRequestId: null },
};
const endsInQuestion: Partial<Agent> = {
  requiresAttention: true,
  attentionReason: "finished",
  awaitingAnswer: true,
};

describe("Open chat, with several agents in the chat", () => {
  test("it goes to the agent whose command waits longest", () => {
    expect(
      openChatAgent({
        shown: {},
        ran: {
          ownerTodos: [
            command(minute(1), {
              commands: [{ label: "C1", code: "ls", info: "bash", ranAt: minute(2) }],
            }),
          ],
        },
        newer: { ownerTodos: [command(minute(5))] },
        older: { ownerTodos: [command(minute(3))] },
      }),
    ).toBe("older");
  });

  test("a question goes before a command", () => {
    expect(
      openChatAgent({
        command: { ownerTodos: [command(minute(1))] },
        question: { openQuestions: [question("Q1")] },
      }),
    ).toBe("question");
  });

  test("a reply that ends in a question goes before an older command, as on the row", () => {
    expect(
      openChatAgent({ command: { ownerTodos: [command(minute(1))] }, asks: endsInQuestion }),
    ).toBe("asks");
  });

  test("a subagent asks its parent, not him", () => {
    expect(
      openChatAgent({
        subagent: { parentAgentId: "parent", ownerTodos: [command(minute(1))] },
        parent: { ownerTodos: [command(minute(3))] },
      }),
    ).toBe("parent");
  });

  test("a chat that works again gives way to one that waits", () => {
    expect(
      openChatAgent({
        busy: { ...atWork, ownerTodos: [command(minute(1))] },
        waits: { ownerTodos: [command(minute(3))] },
      }),
    ).toBe("waits");
  });

  test("a failed chat's command still leads to it", () => {
    expect(
      openChatAgent({
        shown: {},
        failed: {
          status: "error",
          requiresAttention: true,
          attentionReason: "error",
          ownerTodos: [command(minute(1))],
        },
      }),
    ).toBe("failed");
  });
});

/** An agent that asks in one of the ways the sidebar row knows, since minute `at`. */
function agentThatAsks(id: string, entry: { kind: string; at: number }): Partial<Agent> {
  const asked = minute(entry.at);
  const ownerTodos = [command(asked)];
  switch (entry.kind) {
    case "question":
      return { openQuestions: [{ ...question("Q1"), askedAt: asked }] };
    case "command":
      return { ownerTodos };
    case "plain":
      return { ...endsInQuestion, attentionTimestamp: new Date(asked) };
    case "box":
      return { pendingPermissions: [permissionBox(id, "p").request] };
    case "busy":
      return { ...atWork, ownerTodos };
    case "subagent":
      return { parentAgentId: "a0", ownerTodos, openQuestions: [question("Q2")] };
    default:
      return {};
  }
}

test("rule: Open chat goes to the chat the sidebar row names", () => {
  const kind = constantFrom("quiet", "question", "command", "plain", "box", "busy", "subagent");
  const agent = record({ kind, at: nat({ max: 50 }) });
  assertProperty(
    property(array(agent, { minLength: 2, maxLength: 5 }), (inChat) => {
      // The first agent is the others' parent, so it is none itself.
      const kinds = inChat.map((entry, index) =>
        index === 0 && entry.kind === "subagent" ? { ...entry, kind: "quiet" } : entry,
      );
      const host = hostWith(
        Object.fromEntries(
          kinds.map((entry, index) => [`a${index}`, agentThatAsks(`a${index}`, entry)]),
        ),
      );
      for (const { id, pendingPermissions } of host.agents.values()) {
        for (const { id: box } of pendingPermissions) {
          const permission = permissionBox(id, box);
          host.pendingPermissions.set(permission.key, permission);
        }
      }
      const named = findAskingChat({
        session: host,
        workspaceId: "w",
        commandsOnly: !kinds.some((entry) => ["question", "plain", "box"].includes(entry.kind)),
        shownAgentIds: [],
      });
      if (!named) return;
      const [chat] = listNeedsYouChats({ omen: host });
      expect(openChatInput(chat).target).toEqual({ kind: "agent", agentId: named.agentId });
    }),
  );
});

test("answers on their way to a host that is away take their cards, and only those, off the list", () => {
  const omen = session({
    workspaces: [
      workspace("answered", "needs_input", minute(1)),
      workspace("half", "needs_input", minute(2)),
      workspace("asks", "needs_input", minute(3)),
    ],
    agents: {
      a: { workspaceId: "answered", openQuestions: [question("Q1")] },
      b: { workspaceId: "half", openQuestions: [question("Q1"), question("Q2")] },
      c: { workspaceId: "asks", openQuestions: [question("Q1")] },
    },
    permissions: [permissionBox("c", "p1")],
  });
  const onTheWay = new Set(["a", "b", "c"].map((agentId) => answerKey("omen", agentId, "Q1")));

  const left = withoutAnswersOnTheWay(
    listNeedsYouChats({ omen }, () => false),
    onTheWay,
  );

  const cards = left.map((chat) => [
    chat.workspaceId,
    chat.questionGroups.flatMap((group) => group.questions).map(({ id }) => id),
    chat.permissions.length,
  ]);
  expect(cards).toEqual([
    ["half", ["Q2"], 0],
    ["asks", [], 1],
  ]);
});

describe("the list while he answers", () => {
  test("a card he types in stays when its agent goes to work, and where it is", () => {
    const list = (status: WorkspaceDescriptor["status"], since: string, places: ChatPlaces) => {
      const omen = session({
        workspaces: [workspace("mine", status, since), workspace("next", "needs_input", minute(5))],
        agents: {
          a: { workspaceId: "mine", openQuestions: [question("Q1")] },
          b: { workspaceId: "next", openQuestions: [question("Q2")] },
        },
      });
      return holdPlaces(
        listNeedsYouChats({ omen }, (_, agentId) => agentId === "a"),
        places,
      );
    };
    const first = list("needs_input", minute(1), new Map());
    const working = list("running", minute(8), first.places);
    const askedMore = list("needs_input", minute(9), working.places);
    for (const step of [first, working, askedMore]) {
      expect(step.chats.map((chat) => chat.workspaceId)).toEqual(["mine", "next"]);
    }
  });
});

test("rule: the card he is answering never leaves or moves, whatever the agents do", () => {
  interface Chat {
    status: "needs_input" | "running" | "failed";
    since: number;
    questions: number;
  }
  interface Page {
    now: number;
    chats: Chat[];
    focused: number | null;
    written: Set<number>;
    places: ChatPlaces;
    shown: string[];
  }
  const render = (page: Page) => {
    const omen = session({
      workspaces: page.chats.map((chat, index) =>
        workspace(`w${index}`, chat.status, minute(chat.since)),
      ),
      agents: Object.fromEntries(
        page.chats.map((chat, index) => [
          `a${index}`,
          {
            workspaceId: `w${index}`,
            openQuestions: Array.from({ length: chat.questions }, (_, at) => question(`Q${at}`)),
          },
        ]),
      ),
    });
    const isInHand = (_: string, agentId: string, asked: AgentOpenQuestion) => {
      const index = Number(agentId.slice(1));
      return asked.id === "Q0" && (page.focused === index || page.written.has(index));
    };
    const held = holdPlaces(listNeedsYouChats({ omen }, isInHand), page.places);
    page.places = held.places;
    page.shown = held.chats.map((chat) => chat.workspaceId);
  };

  class Step implements Command<Page, null> {
    constructor(
      readonly kind: "ask" | "work" | "fail" | "tap" | "leave" | "type" | "clear",
      readonly index: number,
    ) {}
    // He can only tap or type in a card he sees.
    check(page: Page) {
      return !["tap", "type"].includes(this.kind) || page.shown.includes(`w${this.index}`);
    }
    run(page: Page) {
      const { kind, index } = this;
      const chat = page.chats[index];
      const before = page.shown;
      const isInHand = (at: number) => page.focused === at || page.written.has(at);
      const heldBefore = page.chats.map((_, at) => isInHand(at));
      page.now += 1;
      if (kind === "ask") {
        page.chats[index] = {
          status: "needs_input",
          since: page.now,
          questions: chat.questions + 1,
        };
      } else if (kind === "work" || kind === "fail") {
        const status = kind === "work" ? "running" : "failed";
        page.chats[index] = { ...chat, status, since: page.now };
      } else if (kind === "tap") page.focused = index;
      else if (kind === "leave") page.focused = null;
      else if (kind === "type") page.written.add(index);
      else page.written.delete(index);
      render(page);

      page.chats.forEach((_, at) => {
        if (!heldBefore[at] || !isInHand(at)) return;
        const card = `w${at}`;
        expect(page.shown).toContain(card);
        // Cards around it stay on their side of it, but for the one whose agent just did
        // something and the one he just let go or took.
        const others = before.filter((id) => {
          const other = Number(id.slice(1));
          if (other === at || !page.shown.includes(id)) return false;
          if (heldBefore[other] !== isInHand(other)) return false;
          return other !== index || isInHand(other);
        });
        const above = (shown: string[]) =>
          others.filter((id) => shown.indexOf(id) < shown.indexOf(card)).sort();
        expect(above(page.shown)).toEqual(above(before));
      });
    }
    toString() {
      return `${this.kind} chat ${this.index}`;
    }
  }

  const step = tuple(
    constantFrom("ask", "work", "fail", "tap", "leave", "type", "clear"),
    nat({ max: 3 }),
  ).map(([kind, index]) => new Step(kind, index));
  const openPage = () => {
    const page: Page = {
      now: 100,
      chats: [30, 10, 40, 20].map((since) => ({ status: "needs_input", since, questions: 1 })),
      focused: null,
      written: new Set(),
      places: new Map(),
      shown: [],
    };
    render(page);
    return { model: page, real: null };
  };
  assertProperty(
    property(commands([step], { maxCommands: 25 }), (steps) => modelRun(openPage, steps)),
  );
});

const host = (label: string, state: string): ListedHost => {
  if (state === "first") {
    return { label, reach: "opening", listed: false };
  }
  if (state === "loading" || state === "here") {
    return { label, reach: "here", listed: state === "here" };
  }
  // Away, with or without chats from before.
  return { label, reach: "away", listed: state === "away+old" };
};

describe("an empty list", () => {
  test("says nothing waits only when every host is here", () => {
    const [omen, mac] = [host("Omen", "here"), host("Mac", "away+old")];
    expect(chatListState([omen], true)).toEqual({ whenEmpty: "nothingWaits", away: [] });
    expect(chatListState([omen, mac], true)).toEqual({ whenEmpty: null, away: ["Mac"] });
    expect(chatListState([omen, host("Mac", "loading")], true).whenEmpty).toBe("loading");
    expect(chatListState([], false).whenEmpty).toBe("loading");
  });
});

test("rule: it says nothing waits only once every host sent its chats, and names the ones away", () => {
  const state = constantFrom("here", "here", "first", "loading", "away", "away+old");
  assertProperty(
    property(array(state, { maxLength: 5 }), boolean(), (states, hostListLoaded) => {
      const hosts = states.map((entry, index) => host(`Host ${index} 🖥`, entry));
      const said = chatListState(hosts, hostListLoaded);
      const everyHostIsHere = states.every((entry) => entry === "here");
      expect(said.whenEmpty === "nothingWaits").toBe(hostListLoaded && everyHostIsHere);
      const notHere = states.flatMap((entry, index) =>
        ["here", "first", "loading"].includes(entry) ? [] : [`Host ${index} 🖥`],
      );
      expect(said.away).toEqual(notHere);
      // An empty page never says nothing at all.
      expect(said.whenEmpty !== null || said.away.length > 0).toBe(true);
    }),
  );
});
