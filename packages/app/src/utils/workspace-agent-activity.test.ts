import { UNSEEN_AGENT_LABEL } from "@getpaseo/protocol/agent-labels";
import { describe, expect, it } from "vitest";
import type { Agent, SessionState, WorkspaceDescriptor } from "@/stores/session-store";
import { buildThreadAgentIndex } from "@/subagents/policies";
import { findAskingChat, selectAgentBucketInput } from "@/workspace-status/asking-chats";
import { buildWorkspaceAgentActivityIndex } from "./workspace-agent-activity";

function agent(input: {
  id: string;
  workspaceId?: string;
  status?: Agent["status"];
  turn?: Agent["turn"];
  updatedAt: string;
  attentionTimestamp?: string | null;
  requiresAttention?: boolean;
  attentionReason?: Agent["attentionReason"];
  pendingPermissionCount?: number;
  archivedAt?: string | null;
  parentAgentId?: string | null;
  labels?: Record<string, string>;
  background?: boolean;
  nextRunAt?: string;
  waitingOnJob?: string;
  pausedAt?: string;
  pausedBy?: string;
  waitingOn?: number;
}): Agent {
  return {
    serverId: "host-a",
    id: input.id,
    provider: "codex",
    status: input.status ?? "idle",
    turn:
      input.turn ??
      (input.status === "running"
        ? {
            phase: "open",
            turnId: "turn-1",
            startedAt: null,
            cancellationRequestId: null,
          }
        : { phase: "idle", cancellationRequestId: null }),
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date(input.updatedAt),
    lastUserMessageAt: null,
    lastActivityAt: new Date(input.updatedAt),
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: null,
    availableModes: [],
    pendingPermissions: Array.from({ length: input.pendingPermissionCount ?? 0 }, (_, index) => ({
      id: `permission-${index}`,
      provider: "codex",
      name: "shell",
      kind: "tool",
      input: {},
    })),
    persistence: null,
    title: null,
    cwd: "/repo",
    workspaceId: input.workspaceId,
    model: null,
    requiresAttention: input.requiresAttention,
    attentionReason: input.attentionReason,
    attentionTimestamp: input.attentionTimestamp ? new Date(input.attentionTimestamp) : null,
    archivedAt: input.archivedAt ? new Date(input.archivedAt) : null,
    parentAgentId: input.parentAgentId ?? null,
    labels: input.labels ?? {},
    background: input.background ?? false,
    ...(input.nextRunAt
      ? { backgroundWork: { count: 1, runningCount: 0, nextRunAt: input.nextRunAt } }
      : {}),
    ...(input.waitingOnJob !== undefined
      ? { backgroundWork: { count: 1, waitingOn: { itemId: "bg_1", title: input.waitingOnJob } } }
      : {}),
    ...(input.pausedAt ? { pausedAt: input.pausedAt } : {}),
    ...(input.pausedBy ? { pausedBy: input.pausedBy } : {}),
    waitingOn: input.waitingOn,
  };
}

describe("workspace agent activity index", () => {
  it("marks a workspace paused when any of its root chats is paused, not only the latest", () => {
    const index = buildWorkspaceAgentActivityIndex(
      new Map([
        [
          "paused",
          agent({
            id: "paused",
            workspaceId: "workspace-a",
            pausedAt: "2026-06-01T10:30:00.000Z",
            updatedAt: "2026-06-01T10:00:00.000Z",
          }),
        ],
        [
          "newer",
          agent({
            id: "newer",
            workspaceId: "workspace-a",
            status: "running",
            updatedAt: "2026-06-01T11:00:00.000Z",
          }),
        ],
        [
          "other",
          agent({ id: "other", workspaceId: "workspace-b", updatedAt: "2026-06-01T11:00:00.000Z" }),
        ],
      ]),
    );
    expect(index.get("workspace-a")).toMatchObject({ agentId: "newer", paused: true });
    expect(index.get("workspace-b")?.paused).toBeUndefined();
  });

  it("says On hold for a held main agent only, and drops its unread mark and next run", () => {
    const held = {
      pausedAt: "2026-06-01T10:30:00.000Z",
      pausedBy: "main",
      updatedAt: "2026-06-01T10:00:00.000Z",
      requiresAttention: true,
      attentionReason: "finished",
      nextRunAt: "2026-06-01T10:40:00.000Z",
    } as const;
    const index = buildWorkspaceAgentActivityIndex(
      new Map([
        [
          "main",
          agent({ ...held, id: "main", workspaceId: "workspace-main", labels: { role: "main" } }),
        ],
        ["helper", agent({ ...held, id: "helper", workspaceId: "workspace-helper" })],
      ]),
    );
    const quiet = { paused: true, status: "done", nextRunAt: null };
    expect(index.get("workspace-main")).toMatchObject({ ...quiet, onHold: true });
    expect(index.get("workspace-helper")).toMatchObject(quiet);
    expect(index.get("workspace-helper")?.onHold).toBeUndefined();
  });

  it("uses turn liveness for running while preserving protocol lifecycle states", () => {
    const result = buildWorkspaceAgentActivityIndex(
      new Map([
        [
          "open",
          agent({
            id: "open",
            workspaceId: "workspace-open",
            status: "idle",
            turn: {
              phase: "open",
              turnId: null,
              startedAt: null,
              cancellationRequestId: null,
            },
            updatedAt: "2026-01-01T00:00:00.000Z",
          }),
        ],
        [
          "idle-error",
          agent({
            id: "idle-error",
            workspaceId: "workspace-error",
            status: "error",
            turn: { phase: "idle", cancellationRequestId: null },
            requiresAttention: true,
            attentionReason: "error",
            updatedAt: "2026-01-01T00:00:00.000Z",
          }),
        ],
      ]),
    );

    expect(result.get("workspace-open")?.status).toBe("running");
    expect(result.get("workspace-error")?.status).toBe("failed");
  });

  it("shows an agent waiting only on agents it started as waiting", () => {
    const result = buildWorkspaceAgentActivityIndex(
      new Map([
        [
          "lead",
          agent({
            id: "lead",
            workspaceId: "workspace-lead",
            status: "idle",
            waitingOn: 3,
            updatedAt: "2026-01-01T00:00:00.000Z",
          }),
        ],
      ]),
    );

    expect(result.get("workspace-lead")?.status).toBe("waiting");
  });

  it("derives activity for each workspace", () => {
    const index = buildWorkspaceAgentActivityIndex(
      new Map([
        [
          "older",
          agent({
            id: "older",
            workspaceId: "workspace-a",
            status: "running",
            updatedAt: "2026-06-01T10:00:00.000Z",
          }),
        ],
        [
          "permission",
          agent({
            id: "permission",
            workspaceId: "workspace-a",
            updatedAt: "2026-06-01T10:01:00.000Z",
            pendingPermissionCount: 1,
          }),
        ],
        [
          "attention",
          agent({
            id: "attention",
            workspaceId: "workspace-b",
            updatedAt: "2026-06-01T10:00:00.000Z",
            attentionTimestamp: "2026-06-01T10:02:00.000Z",
            requiresAttention: true,
            attentionReason: "finished",
          }),
        ],
      ]),
    );

    expect(index).toEqual(
      new Map([
        [
          "workspace-a",
          {
            agentId: "permission",
            status: "needs_input",
            enteredAt: new Date("2026-06-01T10:01:00.000Z"),
            nextRunAt: null,
            waitingOn: null,
            hasUnseenAgent: false,
          },
        ],
        [
          "workspace-b",
          {
            agentId: "attention",
            status: "attention",
            enteredAt: new Date("2026-06-01T10:02:00.000Z"),
            nextRunAt: null,
            waitingOn: null,
            hasUnseenAgent: false,
          },
        ],
      ]),
    );
  });

  it("keeps an older permission request over a newer running root", () => {
    const permission = agent({
      id: "permission",
      workspaceId: "workspace-a",
      updatedAt: "2026-06-01T10:00:00.000Z",
      pendingPermissionCount: 1,
    });
    const running = agent({
      id: "running",
      workspaceId: "workspace-a",
      status: "running",
      updatedAt: "2026-06-01T10:05:00.000Z",
    });

    for (const agents of [
      [permission, running],
      [running, permission],
    ]) {
      const index = buildWorkspaceAgentActivityIndex(
        new Map(agents.map((item) => [item.id, item])),
      );
      expect(index.get("workspace-a")).toMatchObject({
        agentId: "permission",
        status: "needs_input",
        enteredAt: new Date("2026-06-01T10:00:00.000Z"),
      });
    }
  });

  it("prefers a running root over a newer unread finish, matching the daemon order", () => {
    const running = agent({
      id: "running",
      workspaceId: "workspace-a",
      status: "running",
      updatedAt: "2026-06-01T10:00:00.000Z",
    });
    const finished = agent({
      id: "finished",
      workspaceId: "workspace-a",
      updatedAt: "2026-06-01T10:05:00.000Z",
      requiresAttention: true,
      attentionReason: "finished",
      attentionTimestamp: "2026-06-01T10:05:00.000Z",
    });

    for (const agents of [
      [running, finished],
      [finished, running],
    ]) {
      const index = buildWorkspaceAgentActivityIndex(
        new Map(agents.map((item) => [item.id, item])),
      );
      expect(index.get("workspace-a")).toMatchObject({
        agentId: "running",
        status: "running",
        enteredAt: new Date("2026-06-01T10:00:00.000Z"),
      });
    }
  });

  it("chooses the most recent activity when root statuses have equal urgency", () => {
    const older = agent({
      id: "older",
      workspaceId: "workspace-a",
      status: "running",
      updatedAt: "2026-06-01T10:00:00.000Z",
    });
    const newer = agent({
      id: "newer",
      workspaceId: "workspace-a",
      status: "running",
      updatedAt: "2026-06-01T10:05:00.000Z",
    });

    for (const agents of [
      [older, newer],
      [newer, older],
    ]) {
      const index = buildWorkspaceAgentActivityIndex(
        new Map(agents.map((item) => [item.id, item])),
      );
      expect(index.get("workspace-a")?.agentId).toBe("newer");
    }
  });

  it("does not let a running background agent change root workspace activity", () => {
    const index = buildWorkspaceAgentActivityIndex(
      new Map([
        [
          "root",
          agent({ id: "root", workspaceId: "workspace-a", updatedAt: "2026-06-01T10:00:00.000Z" }),
        ],
        [
          "classifier",
          agent({
            id: "classifier",
            workspaceId: "workspace-a",
            status: "running",
            updatedAt: "2026-06-01T10:05:00.000Z",
            background: true,
          }),
        ],
      ]),
    );

    expect(index.get("workspace-a")).toEqual({
      agentId: "root",
      status: "done",
      enteredAt: new Date("2026-06-01T10:00:00.000Z"),
      nextRunAt: null,
      waitingOn: null,
      hasUnseenAgent: false,
    });
  });

  it("does not let archived or child agents change root workspace activity", () => {
    const index = buildWorkspaceAgentActivityIndex(
      new Map([
        [
          "root",
          agent({
            id: "root",
            workspaceId: "workspace-a",
            status: "running",
            updatedAt: "2026-06-01T10:00:00.000Z",
          }),
        ],
        [
          "child",
          agent({
            id: "child",
            workspaceId: "workspace-a",
            updatedAt: "2026-06-01T10:03:00.000Z",
            pendingPermissionCount: 1,
            parentAgentId: "root",
          }),
        ],
        [
          "archived",
          agent({
            id: "archived",
            workspaceId: "workspace-a",
            updatedAt: "2026-06-01T10:04:00.000Z",
            requiresAttention: true,
            attentionReason: "error",
            archivedAt: "2026-06-01T10:04:00.000Z",
          }),
        ],
      ]),
    );

    expect(index.get("workspace-a")).toEqual({
      agentId: "root",
      status: "running",
      enteredAt: new Date("2026-06-01T10:00:00.000Z"),
      nextRunAt: null,
      waitingOn: null,
      hasUnseenAgent: false,
    });
  });

  it("flags a workspace whose root agent is new and unopened, whichever root is latest", () => {
    const unseen = { role: "main", [UNSEEN_AGENT_LABEL]: "true" };
    const agents = new Map([
      [
        "new-main",
        agent({
          id: "new-main",
          workspaceId: "workspace-a",
          updatedAt: "2026-06-01T10:00:00.000Z",
          labels: unseen,
        }),
      ],
      [
        "later-root",
        agent({
          id: "later-root",
          workspaceId: "workspace-a",
          updatedAt: "2026-06-01T10:05:00.000Z",
        }),
      ],
      // Neither a subagent nor an archived agent makes its workspace new.
      [
        "root-b",
        agent({ id: "root-b", workspaceId: "workspace-b", updatedAt: "2026-06-01T10:00:00.000Z" }),
      ],
      [
        "child-b",
        agent({
          id: "child-b",
          workspaceId: "workspace-b",
          updatedAt: "2026-06-01T10:01:00.000Z",
          parentAgentId: "root-b",
          labels: unseen,
        }),
      ],
      [
        "archived-c",
        agent({
          id: "archived-c",
          workspaceId: "workspace-c",
          updatedAt: "2026-06-01T10:00:00.000Z",
          archivedAt: "2026-06-01T10:02:00.000Z",
          labels: unseen,
        }),
      ],
    ]);
    const index = buildWorkspaceAgentActivityIndex(agents);

    expect(index.get("workspace-a")).toMatchObject({ agentId: "later-root", hasUnseenAgent: true });
    expect(index.get("workspace-b")?.hasUnseenAgent).toBe(false);
    expect(index.has("workspace-c")).toBe(false);

    // Opening the agent drops the label; the entry changes so the row loses its highlight.
    agents.set("new-main", { ...agents.get("new-main")!, labels: { role: "main" } });
    const next = buildWorkspaceAgentActivityIndex(agents, index);
    expect(next).not.toBe(index);
    expect(next.get("workspace-a")?.hasUnseenAgent).toBe(false);
  });

  it("treats a cross-workspace subagent as activity in its own workspace", () => {
    const index = buildWorkspaceAgentActivityIndex(
      new Map([
        [
          "parent",
          agent({
            id: "parent",
            workspaceId: "workspace-a",
            updatedAt: "2026-06-01T10:00:00.000Z",
          }),
        ],
        [
          "child",
          agent({
            id: "child",
            workspaceId: "workspace-b",
            status: "running",
            updatedAt: "2026-06-01T10:03:00.000Z",
            parentAgentId: "parent",
          }),
        ],
      ]),
    );

    expect(index).toEqual(
      new Map([
        [
          "workspace-a",
          {
            agentId: "parent",
            status: "done",
            enteredAt: new Date("2026-06-01T10:00:00.000Z"),
            nextRunAt: null,
            waitingOn: null,
            hasUnseenAgent: false,
          },
        ],
        [
          "workspace-b",
          {
            agentId: "child",
            status: "running",
            enteredAt: new Date("2026-06-01T10:03:00.000Z"),
            nextRunAt: null,
            waitingOn: null,
            hasUnseenAgent: false,
          },
        ],
      ]),
    );
  });

  it("preserves the activity index while the same agent remains in the same status", () => {
    const previous = buildWorkspaceAgentActivityIndex(
      new Map([
        [
          "root",
          agent({
            id: "root",
            workspaceId: "workspace-a",
            status: "running",
            updatedAt: "2026-06-01T10:00:00.000Z",
          }),
        ],
      ]),
    );

    const next = buildWorkspaceAgentActivityIndex(
      new Map([
        [
          "root",
          agent({
            id: "root",
            workspaceId: "workspace-a",
            status: "running",
            updatedAt: "2026-06-01T10:05:00.000Z",
          }),
        ],
      ]),
      previous,
    );

    expect(next).toBe(previous);
    expect(next.get("workspace-a")?.enteredAt).toEqual(new Date("2026-06-01T10:00:00.000Z"));
  });

  it("keeps the entry time while another agent in the same status becomes the latest", () => {
    const running = (id: string, updatedAt: string) =>
      agent({ id, workspaceId: "workspace-a", status: "running", updatedAt });
    const previous = buildWorkspaceAgentActivityIndex(
      new Map([
        ["first", running("first", "2026-06-01T10:00:00.000Z")],
        ["second", running("second", "2026-06-01T10:01:00.000Z")],
      ]),
    );

    const next = buildWorkspaceAgentActivityIndex(
      new Map([
        ["first", running("first", "2026-06-01T10:02:00.000Z")],
        ["second", running("second", "2026-06-01T10:01:00.000Z")],
      ]),
      previous,
    );

    expect(next.get("workspace-a")).toMatchObject({
      agentId: "first",
      status: "running",
      enteredAt: new Date("2026-06-01T10:01:00.000Z"),
    });
  });

  it("records a new entry time when another agent raises attention in the same status", () => {
    const attention = (id: string, at: string) =>
      agent({
        id,
        workspaceId: "workspace-a",
        updatedAt: at,
        attentionTimestamp: at,
        requiresAttention: true,
        attentionReason: "finished",
      });
    const previous = buildWorkspaceAgentActivityIndex(
      new Map([["first", attention("first", "2026-06-01T10:00:00.000Z")]]),
    );

    const next = buildWorkspaceAgentActivityIndex(
      new Map([
        ["first", attention("first", "2026-06-01T10:00:00.000Z")],
        ["second", attention("second", "2026-06-01T10:05:00.000Z")],
      ]),
      previous,
    );

    expect(previous.get("workspace-a")?.status).toBe("attention");
    expect(next.get("workspace-a")).toMatchObject({
      agentId: "second",
      status: "attention",
      enteredAt: new Date("2026-06-01T10:05:00.000Z"),
    });
  });

  it("records a new entry time when an agent changes status", () => {
    const previous = buildWorkspaceAgentActivityIndex(
      new Map([
        [
          "root",
          agent({
            id: "root",
            workspaceId: "workspace-a",
            status: "running",
            updatedAt: "2026-06-01T10:00:00.000Z",
          }),
        ],
      ]),
    );

    const next = buildWorkspaceAgentActivityIndex(
      new Map([
        [
          "root",
          agent({
            id: "root",
            workspaceId: "workspace-a",
            status: "idle",
            updatedAt: "2026-06-01T10:05:00.000Z",
            pendingPermissionCount: 1,
          }),
        ],
      ]),
      previous,
    );

    expect(next).not.toBe(previous);
    expect(next.get("workspace-a")).toEqual({
      agentId: "root",
      status: "needs_input",
      enteredAt: new Date("2026-06-01T10:05:00.000Z"),
      nextRunAt: null,
      waitingOn: null,
      hasUnseenAgent: false,
    });
  });

  it("shows the earliest heartbeat of any root chat, even when a later chat is the latest", () => {
    const index = buildWorkspaceAgentActivityIndex(
      new Map([
        [
          "weekly",
          agent({
            id: "weekly",
            workspaceId: "workspace-a",
            updatedAt: "2026-06-01T10:00:00.000Z",
            nextRunAt: "2026-06-06T09:00:00.000Z",
          }),
        ],
        [
          "hourly",
          agent({
            id: "hourly",
            workspaceId: "workspace-a",
            updatedAt: "2026-06-01T10:01:00.000Z",
            nextRunAt: "2026-06-01T11:00:00.000Z",
          }),
        ],
        [
          "latest",
          agent({
            id: "latest",
            workspaceId: "workspace-a",
            updatedAt: "2026-06-01T10:02:00.000Z",
          }),
        ],
      ]),
    );

    expect(index.get("workspace-a")).toMatchObject({
      agentId: "latest",
      nextRunAt: "2026-06-01T11:00:00.000Z",
    });
  });

  it("names the job a working chat waits on, and drops it once the chat stops working", () => {
    const waiting = (status: Agent["status"]) =>
      buildWorkspaceAgentActivityIndex(
        new Map([
          [
            "root",
            agent({
              id: "root",
              workspaceId: "workspace-a",
              status,
              updatedAt: "2026-06-01T10:00:00.000Z",
              waitingOnJob: "fork build",
            }),
          ],
        ]),
      ).get("workspace-a")?.waitingOn;

    expect(waiting("running")).toBe("fork build");
    expect(waiting("idle")).toBeNull();
  });

  it("names a settled chat's running script job, and stops once the job ends", () => {
    const waiting = (running: boolean) => {
      const root: Agent = {
        ...agent({ id: "root", workspaceId: "workspace-a", updatedAt: "2026-06-01T10:00:00.000Z" }),
        backgroundWork: {
          count: 1,
          ...(running ? {} : { runningCount: 0 }),
          scriptJobs: [{ itemId: "daemon:script-job:job_1", title: "Fork build", running }],
        },
      };
      return buildWorkspaceAgentActivityIndex(new Map([["root", root]])).get("workspace-a")
        ?.waitingOn;
    };

    expect(waiting(true)).toBe("Fork build");
    expect(waiting(false)).toBeNull();
  });
});

describe("the chat behind a row's asking mark", () => {
  const older = "2026-06-01T10:00:00.000Z";
  const newer = "2026-06-02T10:00:00.000Z";

  function openQuestion(askedAt: string) {
    return { id: "q", label: "Q24", title: "Ready?", body: "", pick: "yes", askedAt };
  }

  function chat(id: string, askedAt: string, asks: Partial<Agent> = {}): Agent {
    return {
      ...agent({ id, workspaceId: "ws", status: "closed", updatedAt: askedAt }),
      title: `Chat ${id}`,
      ...asks,
    };
  }

  function asksQuestion(id: string, askedAt: string, extra: Partial<Agent> = {}): Agent {
    return chat(id, askedAt, { openQuestions: [openQuestion(askedAt)], ...extra });
  }

  function wantsCommand(id: string, askedAt: string): Agent {
    const commands = [{ label: "C1", code: "echo hello", info: "bash" }];
    return chat(id, askedAt, {
      ownerTodos: [{ id: "t", text: "run C1", listedAt: askedAt, commands }],
    });
  }

  function session(chats: Agent[], workspace: Partial<WorkspaceDescriptor> = {}): SessionState {
    const agents = new Map(chats.map((entry) => [entry.id, entry]));
    return {
      agents,
      threadAgents: buildThreadAgentIndex(agents),
      serverInfo: { features: { ownerTodoCommands: true } },
      workspaces: new Map([["ws", { id: "ws", status: "needs_input", ...workspace }]]),
    } as unknown as SessionState;
  }

  function named(
    chats: Agent[],
    options: {
      shown?: string[];
      commandsOnly?: boolean;
      workspace?: Partial<WorkspaceDescriptor>;
    } = {},
  ) {
    return findAskingChat({
      session: session(chats, options.workspace),
      workspaceId: "ws",
      commandsOnly: options.commandsOnly ?? false,
      shownAgentIds: options.shown ?? [],
    });
  }

  it("names the closed chat that asks behind the open one, which only waits on a command", () => {
    const chats = [wantsCommand("open", older), asksQuestion("behind", newer)];
    expect(named(chats, { shown: ["open"] })).toEqual({
      agentId: "behind",
      title: "Chat behind",
      more: 0,
    });
  });

  it("names nothing when the chat on screen asks, or is the only one there", () => {
    const chats = [asksQuestion("open", newer), asksQuestion("behind", older)];
    expect(named(chats, { shown: ["open"] })).toBeNull();
    expect(named([asksQuestion("only", older)])).toBeNull();
  });

  it("names the one that waits longest and counts the others that ask", () => {
    const held = { ...openQuestion(older), hold: { reason: "later", heldAt: older } };
    const chats = [
      asksQuestion("late", newer),
      // It ran again since, and that turn ended just now.
      asksQuestion("early", older, { attentionTimestamp: new Date("2026-06-03T10:00:00.000Z") }),
      chat("held", older, { openQuestions: [held] }),
      wantsCommand("runs", older),
    ];
    expect(named(chats)).toMatchObject({ agentId: "early", more: 1 });
  });

  it("names a chat that waits on a command when that is what the mark says", () => {
    const chats = [wantsCommand("runs", older), chat("quiet", older)];
    expect(named(chats, { commandsOnly: true })).toMatchObject({ agentId: "runs", more: 0 });
  });

  it("names a chat the host counts and this app has not loaded, until it is answered", () => {
    const askedBy = { agentIds: ["far"], terminal: false };
    const quiet = [chat("quiet", older)];
    expect(named(quiet, { workspace: { askedBy } })).toEqual({
      agentId: "far",
      title: null,
      more: 0,
    });
    expect(named(quiet, { workspace: { askedBy, answeredAgentIds: ["far"] } })).toBeNull();
  });

  it("leaves a subagent's question to its parent, on the row and on the tab", () => {
    const helper = asksQuestion("helper", older, { parentAgentId: "parent" });
    const others = [chat("parent", older), chat("other", older)];
    expect(named([helper, ...others])).toBeNull();
    expect(selectAgentBucketInput(session([helper, ...others]), helper).openQuestionCount).toBe(0);

    const root = asksQuestion("root", older);
    expect(selectAgentBucketInput(session([root]), root).openQuestionCount).toBe(1);
  });
});
