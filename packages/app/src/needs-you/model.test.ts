import { describe, expect, test } from "vitest";
import type { AgentOpenQuestion, AgentOwnerTodo } from "@getpaseo/protocol/messages";
import type { Agent, WorkspaceDescriptor } from "@/stores/session-store";
import type { PendingPermission } from "@/types/shared";
import {
  countNeedsYouChats,
  listChatWaitingCommandTodos,
  listHeldQuestionChats,
  listNeedsYouChats,
  listOwnerTodos,
  waitingCommandLabels,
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
      commands: [{ label: "C35", code: "rm -rf ~/tmp/old", info: "bash" }],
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
    expect(countNeedsYouChats(sessions)).toBe(1);
    expect(
      listNeedsYouChats({ old: host({ ownerTodos: true }) }).map((chat) => chat.waitingCommands),
    ).toEqual([[]]);
  });

  test("the chat's waiting line shows only to-dos with a command, each C-number once", () => {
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
    expect(waitingCommandLabels(rows)).toEqual(["C35", "C36"]);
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
});
