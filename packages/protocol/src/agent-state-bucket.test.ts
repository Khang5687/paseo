import {
  assert as assertProperty,
  boolean,
  constant,
  constantFrom,
  oneof,
  property,
  record,
} from "fast-check";
import { describe, expect, it } from "vitest";
import {
  deriveAgentStateBucket,
  getAgentStatusPriority,
  getWorkspaceStateBucketPriority,
  isAgentBusy,
  isAgentRunning,
  isAgentTurnRunning,
  isAgentWaitingOnlyOnCommands,
} from "./agent-state-bucket.js";
import { countWaitingCommandTodos } from "./owner-todo-commands.js";

it("rule: a chat that ended its turn with a question for me waits on me, whatever still runs behind it", () => {
  const settled = record({
    status: constantFrom("idle" as const, "closed" as const, "error" as const),
    backgroundWork: oneof(constant(null), constantFrom({ count: 1 }, { count: 3 })),
    waitingOn: constantFrom(undefined, 0, 1, 4),
    attentionReason: constantFrom(null, "finished" as const),
    requiresAttention: boolean(),
  });
  const asks = constantFrom(
    { requiresAttention: true, awaitingAnswer: true },
    { openQuestionCount: 1 },
    { openQuestionCount: 5, awaitingAnswer: true },
    { waitingCommandCount: 2 },
    { pendingPermissionCount: 1 },
  );
  assertProperty(
    property(settled, asks, (chat, ask) => {
      expect(deriveAgentStateBucket({ ...chat, ...ask })).toBe("needs_input");
      expect(deriveAgentStateBucket(chat)).not.toBe("needs_input");
    }),
  );
});

describe("deriveAgentStateBucket", () => {
  it("shows idle agents with background work as waiting while preserving attention precedence", () => {
    const backgroundWork = { count: 1 };
    expect(
      deriveAgentStateBucket({
        status: "idle",
        backgroundWork,
        requiresAttention: true,
        attentionReason: "finished",
      }),
    ).toBe("waiting");
    expect(
      deriveAgentStateBucket({ status: "idle", backgroundWork, attentionReason: "permission" }),
    ).toBe("needs_input");
    expect(deriveAgentStateBucket({ status: "error", backgroundWork })).toBe("waiting");
    expect(
      deriveAgentStateBucket({
        status: "error",
        backgroundWork,
        requiresAttention: true,
        attentionReason: "error",
      }),
    ).toBe("failed");
    expect(deriveAgentStateBucket({ status: "idle", backgroundWork: { count: 0 } })).toBe("done");
  });
  it("keeps passive background work visible without changing agent status or priority", () => {
    const passive = { status: "idle", backgroundWork: { count: 1, runningCount: 0 } } as const;
    expect(deriveAgentStateBucket(passive)).toBe("done");
    expect(deriveAgentStateBucket({ ...passive, requiresAttention: true })).toBe("attention");
    expect(deriveAgentStateBucket({ ...passive, status: "running" })).toBe("running");
    expect(getAgentStatusPriority(passive)).toBe(getAgentStatusPriority({ status: "idle" }));
    expect(
      deriveAgentStateBucket({ ...passive, backgroundWork: { count: 2, runningCount: 1 } }),
    ).toBe("waiting");
  });

  it("shows only what a chat on hold is doing, not what it asks", () => {
    const asks = {
      status: "idle",
      pendingPermissionCount: 1,
      requiresAttention: true,
      attentionReason: "error",
      awaitingAnswer: true,
      openQuestionCount: 2,
      waitingCommandCount: 1,
    } as const;
    expect(deriveAgentStateBucket(asks)).toBe("needs_input");
    expect(deriveAgentStateBucket({ ...asks, onHold: true })).toBe("done");
    expect(deriveAgentStateBucket({ ...asks, onHold: true, waitingOn: 1 })).toBe("waiting");
    expect(deriveAgentStateBucket({ ...asks, onHold: true, status: "running" })).toBe("running");
    expect(getAgentStatusPriority({ ...asks, onHold: true })).toBe(
      getAgentStatusPriority({ status: "idle" }),
    );
  });

  it("waits on the number the daemon sent, which also counts agents the agent awaits", () => {
    expect(deriveAgentStateBucket({ status: "idle", waitingOn: 3 })).toBe("waiting");
    expect(deriveAgentStateBucket({ status: "idle", waitingOn: 0 })).toBe("done");
    expect(deriveAgentStateBucket({ status: "idle", waitingOn: 0, requiresAttention: true })).toBe(
      "attention",
    );
    expect(isAgentBusy({ status: "idle", waitingOn: 2 })).toBe(true);
    expect(isAgentBusy({ status: "idle", waitingOn: 0 })).toBe(false);
  });

  it("trusts waitingOn over background work when both are present", () => {
    expect(
      deriveAgentStateBucket({ status: "idle", waitingOn: 0, backgroundWork: { count: 1 } }),
    ).toBe("done");
  });

  it("keeps waitingOn from changing a running turn", () => {
    expect(deriveAgentStateBucket({ status: "running", waitingOn: 2 })).toBe("running");
  });

  it("falls back to background work when an older daemon sends no waitingOn", () => {
    expect(deriveAgentStateBucket({ status: "idle", backgroundWork: { count: 1 } })).toBe(
      "waiting",
    );
  });

  it("keeps a running turn as running while background work is alive", () => {
    expect(deriveAgentStateBucket({ status: "running", backgroundWork: { count: 1 } })).toBe(
      "running",
    );
  });

  it("prioritizes pending permissions as needs_input", () => {
    expect(
      deriveAgentStateBucket({
        status: "idle",
        pendingPermissionCount: 1,
        requiresAttention: false,
        attentionReason: null,
      }),
    ).toBe("needs_input");
  });

  it("keeps legacy permission attention in needs_input", () => {
    expect(
      deriveAgentStateBucket({
        status: "idle",
        pendingPermissionCount: 0,
        requiresAttention: true,
        attentionReason: "permission",
      }),
    ).toBe("needs_input");
  });

  it("prioritizes error attention before running status", () => {
    expect(
      deriveAgentStateBucket({
        status: "running",
        pendingPermissionCount: 0,
        requiresAttention: true,
        attentionReason: "error",
      }),
    ).toBe("failed");
  });

  it("treats an errored agent whose error was read as done", () => {
    expect(
      deriveAgentStateBucket({
        status: "error",
        pendingPermissionCount: 0,
        requiresAttention: false,
        attentionReason: null,
      }),
    ).toBe("done");
  });

  it("treats an errored agent with unread error attention as failed", () => {
    expect(
      deriveAgentStateBucket({
        status: "error",
        pendingPermissionCount: 0,
        requiresAttention: true,
        attentionReason: "error",
      }),
    ).toBe("failed");
  });

  it("treats unread finished agents as attention", () => {
    expect(
      deriveAgentStateBucket({
        status: "idle",
        pendingPermissionCount: 0,
        requiresAttention: true,
        attentionReason: "finished",
      }),
    ).toBe("attention");
  });

  it("puts an unread reply that asks a question in needs_input", () => {
    expect(
      deriveAgentStateBucket({
        status: "idle",
        requiresAttention: true,
        attentionReason: "finished",
        awaitingAnswer: true,
      }),
    ).toBe("needs_input");
  });

  it("lets a running turn and a read reply drop the question", () => {
    expect(
      deriveAgentStateBucket({
        status: "running",
        requiresAttention: true,
        attentionReason: "finished",
        awaitingAnswer: true,
      }),
    ).toBe("running");
    expect(
      deriveAgentStateBucket({ status: "idle", requiresAttention: false, awaitingAnswer: true }),
    ).toBe("done");
  });

  it("keeps a settled agent with open questions in needs_input after it is read", () => {
    expect(deriveAgentStateBucket({ status: "idle", openQuestionCount: 2 })).toBe("needs_input");
    expect(deriveAgentStateBucket({ status: "running", openQuestionCount: 2 })).toBe("running");
    expect(deriveAgentStateBucket({ status: "idle", openQuestionCount: 0 })).toBe("done");
  });

  it("keeps a settled agent with a command to-do in needs_input, like an open question", () => {
    expect(deriveAgentStateBucket({ status: "idle", waitingCommandCount: 1 })).toBe("needs_input");
    expect(deriveAgentStateBucket({ status: "running", waitingCommandCount: 1 })).toBe("running");
    expect(
      countWaitingCommandTodos([
        { commands: [{}] },
        { commands: [] },
        {},
        { commands: [{ ranAt: "2026-12-24T00:00:00Z" }, {}] },
        // Its command ran and its other job is open.
        { commands: [{ ranAt: "2026-12-24T00:00:00Z" }] },
      ]),
    ).toBe(2);
    expect(countWaitingCommandTodos(undefined)).toBe(0);
  });

  it("tells an agent that waits only on commands from one that asks a question or permission", () => {
    expect(isAgentWaitingOnlyOnCommands({ status: "idle", waitingCommandCount: 2 })).toBe(true);
    expect(
      isAgentWaitingOnlyOnCommands({
        status: "idle",
        waitingCommandCount: 1,
        openQuestionCount: 1,
      }),
    ).toBe(false);
    expect(
      isAgentWaitingOnlyOnCommands({
        status: "idle",
        waitingCommandCount: 1,
        pendingPermissionCount: 1,
      }),
    ).toBe(false);
    expect(
      isAgentWaitingOnlyOnCommands({
        status: "idle",
        waitingCommandCount: 1,
        requiresAttention: true,
        awaitingAnswer: true,
      }),
    ).toBe(false);
    expect(isAgentWaitingOnlyOnCommands({ status: "running", waitingCommandCount: 1 })).toBe(false);
    expect(isAgentWaitingOnlyOnCommands({ status: "idle" })).toBe(false);
  });

  it("keeps a settled agent that asks the user in needs_input while its background jobs run", () => {
    const backgroundWork = { count: 1, runningCount: 1 };
    expect(deriveAgentStateBucket({ status: "idle", backgroundWork, openQuestionCount: 2 })).toBe(
      "needs_input",
    );
    expect(
      deriveAgentStateBucket({
        status: "idle",
        backgroundWork,
        requiresAttention: true,
        attentionReason: "finished",
        awaitingAnswer: true,
      }),
    ).toBe("needs_input");
    expect(
      deriveAgentStateBucket({ status: "running", backgroundWork, openQuestionCount: 2 }),
    ).toBe("running");
  });

  it("does not count initializing agents as running for workspace buckets", () => {
    expect(
      deriveAgentStateBucket({
        status: "initializing",
        pendingPermissionCount: 0,
        requiresAttention: false,
        attentionReason: null,
      }),
    ).toBe("done");
  });
});

describe("getWorkspaceStateBucketPriority", () => {
  it("orders active buckets before done", () => {
    expect(
      ["done", "attention", "waiting", "running", "failed", "needs_input"].sort(
        (left, right) =>
          getWorkspaceStateBucketPriority(left) - getWorkspaceStateBucketPriority(right),
      ),
    ).toEqual(["needs_input", "failed", "running", "waiting", "attention", "done"]);
  });
});

describe("agent busy predicates", () => {
  it("separates a running turn from counted background work", () => {
    const idleWithWork = { status: "idle", backgroundWork: { count: 1 } } as const;
    expect(isAgentTurnRunning(idleWithWork)).toBe(false);
    expect(isAgentBusy(idleWithWork)).toBe(true);
    expect(isAgentTurnRunning({ status: "running" })).toBe(true);
    expect(isAgentBusy({ status: "running" })).toBe(true);
    expect(isAgentBusy({ status: "idle", backgroundWork: { count: 1, runningCount: 0 } })).toBe(
      false,
    );
    expect(isAgentBusy({ status: "idle" })).toBe(false);
  });
});

// Published in @getpaseo/protocol 0.20.x; outside importers keep that answer.
describe("isAgentRunning", () => {
  it.each([
    [{ status: "running" }, true],
    [{ status: "idle", backgroundWork: { count: 1 } }, true],
    [{ status: "idle", backgroundWork: { count: 2, runningCount: 1 } }, true],
    [{ status: "idle", backgroundWork: { count: 1, runningCount: 0 } }, false],
    [{ status: "idle" }, false],
    [{ status: "initializing" }, false],
    [{ status: null }, false],
    // Awaited agents arrived after 0.20.x and never made this true.
    [{ status: "idle", waitingOn: 2 }, false],
  ] as const)("answers %j as 0.20.x did", (input, running) => {
    expect(isAgentRunning(input)).toBe(running);
  });
});

describe("getAgentStatusPriority", () => {
  it("keeps initializing agents ahead of completed agents in agent lists", () => {
    expect(getAgentStatusPriority({ status: "initializing" })).toBeLessThan(
      getAgentStatusPriority({ status: "idle" }),
    );
  });

  it("prioritizes pending permissions before errors and running agents", () => {
    const permission = getAgentStatusPriority({ status: "running", pendingPermissionCount: 1 });
    expect(permission).toBeLessThan(
      getAgentStatusPriority({
        status: "error",
        pendingPermissionCount: 0,
        requiresAttention: true,
        attentionReason: "error",
      }),
    );
    expect(permission).toBeLessThan(
      getAgentStatusPriority({ status: "running", pendingPermissionCount: 0 }),
    );
  });

  it("ranks an errored agent with a read error alongside completed agents", () => {
    expect(getAgentStatusPriority({ status: "error", requiresAttention: false })).toBe(
      getAgentStatusPriority({ status: "idle" }),
    );
  });
});
