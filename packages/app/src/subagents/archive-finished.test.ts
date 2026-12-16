import { describe, expect, it } from "vitest";
import { createArchiveFinishedSubagents, type ManagedSubagentSnapshot } from "./archive-finished";
import type { PaseoSubagentRow, ProviderSubagentRow } from "./select";

function paseo(id: string, status: PaseoSubagentRow["status"] = "idle"): PaseoSubagentRow {
  return {
    kind: "paseo",
    address: { serverId: "server-1", agentId: id },
    id,
    provider: "codex",
    title: id,
    description: null,
    subtitle: null,
    status,
    turn:
      status === "running"
        ? { phase: "open", turnId: null, startedAt: null, cancellationRequestId: null }
        : { phase: "idle", cancellationRequestId: null },
    requiresAttention: false,
    createdAt: new Date(),
  };
}

function provider(
  id: string,
  status: ProviderSubagentRow["status"] = "completed",
): ProviderSubagentRow {
  return {
    kind: "provider",
    id,
    parentAgentId: "parent",
    provider: "codex",
    title: id,
    description: null,
    subtitle: null,
    status,
    requiresAttention: false,
    createdAt: new Date(),
  };
}

function managed(
  id: string,
  status: ManagedSubagentSnapshot["status"] = "idle",
  overrides: Partial<ManagedSubagentSnapshot> = {},
): ManagedSubagentSnapshot {
  return {
    id,
    status,
    parentAgentId: "parent",
    archivedAt: null,
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, resolve, reject };
}

function inParent(agent: ManagedSubagentSnapshot): boolean {
  return agent.parentAgentId === "parent";
}

describe("createArchiveFinishedSubagents", () => {
  it("dismisses provider rows before sequential managed archives and reports combined progress", async () => {
    const first = deferred<void>();
    const second = deferred<void>();
    const current = new Map([
      ["first", managed("first")],
      ["second", managed("second")],
      ["resumed", managed("resumed", "running")],
    ]);
    const events: string[] = [];
    const archive = createArchiveFinishedSubagents(
      [provider("native"), paseo("first"), paseo("second", "error"), paseo("resumed")],
      {
        isInScope: inParent,
        getManagedSubagent: ({ agentId: id }) => current.get(id),
        archiveManagedSubagent: ({ agentId: id }) => {
          events.push(`archive:${id}`);
          return id === "first" ? first.promise : second.promise;
        },
        dismissProviderSubagents: (rows) =>
          events.push(`dismiss:${rows.map((row) => row.id).join(",")}`),
      },
    );
    const progress: string[] = [];
    archive.subscribe(() => {
      const status = archive.getState().status;
      if (status.kind === "archiving") {
        progress.push(`${status.completedCount}/${status.totalCount}`);
      }
    });

    const operation = archive.archiveFinished();
    expect(archive.getState()).toEqual({
      eligibleCount: 4,
      status: { kind: "archiving", completedCount: 1, totalCount: 4 },
    });
    expect(events).toEqual(["dismiss:native", "archive:first"]);

    first.resolve();
    await Promise.resolve();
    expect(archive.getState()).toEqual({
      eligibleCount: 4,
      status: { kind: "archiving", completedCount: 2, totalCount: 4 },
    });
    expect(events).toEqual(["dismiss:native", "archive:first", "archive:second"]);

    second.resolve();
    await expect(operation).resolves.toEqual({
      archivedPaseoIds: ["first", "second"],
      dismissedProviderIds: ["native"],
      skippedPaseoIds: ["resumed"],
      failures: [],
    });
    expect(progress).toEqual(["0/4", "1/4", "2/4", "3/4", "4/4"]);
    expect(archive.getState()).toEqual({ eligibleCount: 4, status: { kind: "idle" } });
  });

  it("retains failure through optimistic rollback, retries current rows, and resets for a later eligible-set change", async () => {
    const first = deferred<void>();
    const second = deferred<void>();
    const retry = deferred<void>();
    const current = new Map([
      ["first", managed("first")],
      ["second", managed("second")],
    ]);
    const responses = [first.promise, second.promise, retry.promise];
    const calls: string[] = [];
    const archive = createArchiveFinishedSubagents([paseo("first"), paseo("second")], {
      isInScope: inParent,
      getManagedSubagent: ({ agentId: id }) => current.get(id),
      archiveManagedSubagent: ({ agentId: id }) => {
        calls.push(id);
        const response = responses.shift();
        if (!response) throw new Error("Unexpected archive");
        return response;
      },
      dismissProviderSubagents: () => undefined,
    });

    const firstAttempt = archive.archiveFinished();
    archive.setRows([paseo("second")]);
    const firstError = new Error("first failed");
    first.reject(firstError);
    await Promise.resolve();
    second.resolve();
    archive.setRows([]);
    await expect(firstAttempt).resolves.toEqual({
      archivedPaseoIds: ["second"],
      dismissedProviderIds: [],
      skippedPaseoIds: [],
      failures: [{ id: "first", error: firstError }],
    });

    expect(archive.getState()).toEqual({
      eligibleCount: 0,
      status: { kind: "failed", failedCount: 1, totalCount: 1 },
    });
    archive.setRows([paseo("first")]);

    expect(archive.getState()).toEqual({
      eligibleCount: 1,
      status: { kind: "failed", failedCount: 1, totalCount: 1 },
    });
    expect(calls).toEqual(["first", "second"]);

    archive.setRows([paseo("first", "error")]);
    expect(archive.getState()).toEqual({
      eligibleCount: 1,
      status: { kind: "failed", failedCount: 1, totalCount: 1 },
    });

    const retryAttempt = archive.archiveFinished();
    expect(archive.getState()).toEqual({
      eligibleCount: 1,
      status: { kind: "archiving", completedCount: 0, totalCount: 1 },
    });
    expect(calls).toEqual(["first", "second", "first"]);
    const retryError = new Error("retry failed");
    retry.reject(retryError);
    await expect(retryAttempt).resolves.toEqual({
      archivedPaseoIds: [],
      dismissedProviderIds: [],
      skippedPaseoIds: [],
      failures: [{ id: "first", error: retryError }],
    });

    expect(archive.getState()).toEqual({
      eligibleCount: 1,
      status: { kind: "failed", failedCount: 1, totalCount: 1 },
    });
    archive.setRows([paseo("first"), paseo("later")]);
    expect(archive.getState()).toEqual({ eligibleCount: 2, status: { kind: "idle" } });
  });

  it("keeps retained failure for eligible status changes and row reorder, then resets on membership change", async () => {
    const firstError = new Error("first failed");
    const secondError = new Error("second failed");
    const current = new Map([
      ["first", managed("first")],
      ["second", managed("second")],
    ]);
    const archive = createArchiveFinishedSubagents([paseo("first"), paseo("second")], {
      isInScope: inParent,
      getManagedSubagent: ({ agentId: id }) => current.get(id),
      archiveManagedSubagent: async ({ agentId: id }) => {
        throw id === "first" ? firstError : secondError;
      },
      dismissProviderSubagents: () => undefined,
    });

    const operation = archive.archiveFinished();
    archive.setRows([]);
    await operation;
    archive.setRows([paseo("first"), paseo("second")]);

    archive.setRows([paseo("second", "error"), paseo("first", "error")]);
    expect(archive.getState()).toEqual({
      eligibleCount: 2,
      status: { kind: "failed", failedCount: 2, totalCount: 2 },
    });

    archive.setRows([paseo("second", "error")]);
    expect(archive.getState()).toEqual({ eligibleCount: 1, status: { kind: "idle" } });
  });

  it("clears retry state when the authoritative failed child is running", async () => {
    const current = new Map([["failed", managed("failed")]]);
    const archive = createArchiveFinishedSubagents([paseo("failed")], {
      isInScope: inParent,
      getManagedSubagent: ({ agentId: id }) => current.get(id),
      archiveManagedSubagent: async () => {
        current.set("failed", managed("failed", "running"));
        throw new Error("archive failed");
      },
      dismissProviderSubagents: () => undefined,
    });

    const operation = archive.archiveFinished();
    archive.setRows([]);
    await operation;
    archive.setRows([paseo("failed", "running")]);

    expect(archive.getState()).toEqual({ eligibleCount: 0, status: { kind: "idle" } });
    await expect(archive.archiveFinished()).resolves.toEqual({
      archivedPaseoIds: [],
      dismissedProviderIds: [],
      skippedPaseoIds: [],
      failures: [],
    });
  });

  it("clears retry state when the authoritative failed child is initializing", async () => {
    const current = new Map([["failed", managed("failed")]]);
    const archive = createArchiveFinishedSubagents([paseo("failed")], {
      isInScope: inParent,
      getManagedSubagent: ({ agentId: id }) => current.get(id),
      archiveManagedSubagent: async () => {
        current.set("failed", managed("failed", "initializing"));
        throw new Error("archive failed");
      },
      dismissProviderSubagents: () => undefined,
    });

    const operation = archive.archiveFinished();
    archive.setRows([]);
    await operation;
    archive.setRows([paseo("failed", "initializing")]);

    expect(archive.getState()).toEqual({ eligibleCount: 0, status: { kind: "idle" } });
    await expect(archive.archiveFinished()).resolves.toEqual({
      archivedPaseoIds: [],
      dismissedProviderIds: [],
      skippedPaseoIds: [],
      failures: [],
    });
  });

  it.each([
    ["is missing", (current: Map<string, ManagedSubagentSnapshot>) => current.delete("failed")],
    [
      "is archived",
      (current: Map<string, ManagedSubagentSnapshot>) =>
        current.set("failed", managed("failed", "idle", { archivedAt: new Date() })),
    ],
    [
      "belongs to a different parent",
      (current: Map<string, ManagedSubagentSnapshot>) =>
        current.set("failed", managed("failed", "idle", { parentAgentId: "other-parent" })),
    ],
  ])(
    "clears retry state when the authoritative failed child %s",
    async (_label, updateSnapshot) => {
      const error = new Error("archive failed");
      const current = new Map([["failed", managed("failed")]]);
      const archive = createArchiveFinishedSubagents([paseo("failed")], {
        isInScope: inParent,
        getManagedSubagent: ({ agentId: id }) => current.get(id),
        archiveManagedSubagent: async () => {
          updateSnapshot(current);
          throw error;
        },
        dismissProviderSubagents: () => undefined,
      });

      await expect(archive.archiveFinished()).resolves.toEqual({
        archivedPaseoIds: [],
        dismissedProviderIds: [],
        skippedPaseoIds: [],
        failures: [{ id: "failed", error }],
      });
      expect(archive.getState()).toEqual({ eligibleCount: 1, status: { kind: "idle" } });
    },
  );

  it("retains only eligible rolled-back failures and retries only those children", async () => {
    const firstError = new Error("first failed");
    const secondError = new Error("second failed");
    const current = new Map([
      ["first", managed("first")],
      ["second", managed("second")],
    ]);
    const calls: string[] = [];
    const archive = createArchiveFinishedSubagents([paseo("first"), paseo("second")], {
      isInScope: inParent,
      getManagedSubagent: ({ agentId: id }) => current.get(id),
      archiveManagedSubagent: async ({ agentId: id }) => {
        calls.push(id);
        if (calls.length === 1) throw firstError;
        if (calls.length === 2) {
          current.set("second", managed("second", "running"));
          throw secondError;
        }
      },
      dismissProviderSubagents: () => undefined,
    });

    const operation = archive.archiveFinished();
    archive.setRows([]);
    await expect(operation).resolves.toEqual({
      archivedPaseoIds: [],
      dismissedProviderIds: [],
      skippedPaseoIds: [],
      failures: [
        { id: "first", error: firstError },
        { id: "second", error: secondError },
      ],
    });
    archive.setRows([paseo("first"), paseo("second", "running")]);

    expect(archive.getState()).toEqual({
      eligibleCount: 1,
      status: { kind: "failed", failedCount: 1, totalCount: 1 },
    });
    await expect(archive.archiveFinished()).resolves.toEqual({
      archivedPaseoIds: ["first"],
      dismissedProviderIds: [],
      skippedPaseoIds: [],
      failures: [],
    });
    expect(calls).toEqual(["first", "second", "first"]);
  });

  it("rechecks each managed child and skips resumed, missing, archived, reparented, running, and initializing rows", async () => {
    const rows = [
      paseo("first"),
      paseo("resumed"),
      paseo("missing"),
      paseo("archived"),
      paseo("reparented"),
      paseo("running"),
      paseo("initializing"),
    ];
    const current = new Map<string, ManagedSubagentSnapshot>([
      ["first", managed("first")],
      ["resumed", managed("resumed")],
      ["archived", managed("archived", "idle", { archivedAt: new Date() })],
      ["reparented", managed("reparented", "idle", { parentAgentId: "other-parent" })],
      ["running", managed("running", "running")],
      ["initializing", managed("initializing", "initializing")],
    ]);
    const archived: string[] = [];
    const archive = createArchiveFinishedSubagents(rows, {
      isInScope: inParent,
      getManagedSubagent: ({ agentId: id }) => current.get(id),
      archiveManagedSubagent: async ({ agentId: id }) => {
        archived.push(id);
        current.set("resumed", managed("resumed", "running"));
      },
      dismissProviderSubagents: () => undefined,
    });

    await expect(archive.archiveFinished()).resolves.toEqual({
      archivedPaseoIds: ["first"],
      dismissedProviderIds: [],
      skippedPaseoIds: ["resumed", "missing", "archived", "reparented", "running", "initializing"],
      failures: [],
    });

    expect(archived).toEqual(["first"]);
    expect(archive.getState()).toEqual({ eligibleCount: 7, status: { kind: "idle" } });
  });

  it("dismisses finished provider rows locally without removing their descriptors", async () => {
    const finished = provider("finished");
    const running = provider("running", "running");
    const descriptors = new Map([
      ["finished", finished],
      ["running", running],
    ]);
    const dismissed: string[][] = [];
    const archive = createArchiveFinishedSubagents([...descriptors.values()], {
      isInScope: inParent,
      getManagedSubagent: () => undefined,
      archiveManagedSubagent: async () => undefined,
      dismissProviderSubagents: (rows) => dismissed.push(rows.map((row) => row.id)),
    });

    await expect(archive.archiveFinished()).resolves.toEqual({
      archivedPaseoIds: [],
      dismissedProviderIds: ["finished"],
      skippedPaseoIds: [],
      failures: [],
    });

    expect(dismissed).toEqual([["finished"]]);
    expect(descriptors.get("finished")).toBe(finished);
    expect(descriptors.get("running")).toBe(running);
  });

  it("archives finished agents at every depth of a thread and skips running and foreign ones", async () => {
    const threadIds = new Set(["child", "grandchild", "busy-child", "errored-grandchild"]);
    const current = new Map([
      ["child", managed("child", "idle", { parentAgentId: "root" })],
      ["grandchild", managed("grandchild", "idle", { parentAgentId: "child" })],
      ["busy-child", managed("busy-child", "running", { parentAgentId: "root" })],
      [
        "errored-grandchild",
        managed("errored-grandchild", "error", { parentAgentId: "busy-child" }),
      ],
      ["foreign", managed("foreign", "idle", { parentAgentId: "elsewhere" })],
    ]);
    const ownedProvider = { ...provider("under-child"), parentAgentId: "child" };
    const runningProvider = provider("still-going", "running");
    const archived: string[] = [];
    const dismissed: string[] = [];
    const archive = createArchiveFinishedSubagents(
      [
        paseo("child"),
        paseo("grandchild"),
        paseo("busy-child", "running"),
        paseo("errored-grandchild", "error"),
        ownedProvider,
        runningProvider,
      ],
      {
        isInScope: (agent) => threadIds.has(agent.id),
        getManagedSubagent: ({ agentId: id }) => current.get(id),
        archiveManagedSubagent: async ({ agentId: id }) => {
          archived.push(id);
        },
        dismissProviderSubagents: (rows) =>
          dismissed.push(...rows.map((row) => `${row.parentAgentId}/${row.id}`)),
      },
    );

    // Running rows never count toward the "Archive N finished subagents?" figure.
    expect(archive.getState().eligibleCount).toBe(4);
    await archive.archiveFinished();

    expect(archived).toEqual(["child", "grandchild", "errored-grandchild"]);
    expect(dismissed).toEqual(["child/under-child"]);
  });
});

describe("closed managed subagents", () => {
  it("counts a closed child as finished", () => {
    const archive = createArchiveFinishedSubagents([paseo("closed-child", "closed")], {
      isInScope: inParent,
      getManagedSubagent: () => undefined,
      archiveManagedSubagent: async () => undefined,
      dismissProviderSubagents: () => undefined,
    });

    expect(archive.getState().eligibleCount).toBe(1);
  });

  it("archives a closed child instead of skipping it", async () => {
    const current = new Map([
      ["closed-child", managed("closed-child", "closed")],
      ["idle-child", managed("idle-child")],
    ]);
    const archived: string[] = [];
    const archive = createArchiveFinishedSubagents(
      [paseo("closed-child", "closed"), paseo("idle-child")],
      {
        isInScope: inParent,
        getManagedSubagent: ({ agentId }) => current.get(agentId),
        archiveManagedSubagent: async ({ agentId }) => {
          archived.push(agentId);
        },
        dismissProviderSubagents: () => undefined,
      },
    );

    await expect(archive.archiveFinished()).resolves.toEqual({
      archivedPaseoIds: ["closed-child", "idle-child"],
      dismissedProviderIds: [],
      skippedPaseoIds: [],
      failures: [],
    });
    expect(archived).toEqual(["closed-child", "idle-child"]);
  });

  it("still skips a closed child that was resumed and is running by archive time", async () => {
    const current = new Map([["closed-child", managed("closed-child", "running")]]);
    const archive = createArchiveFinishedSubagents([paseo("closed-child", "closed")], {
      isInScope: inParent,
      getManagedSubagent: ({ agentId }) => current.get(agentId),
      archiveManagedSubagent: async () => undefined,
      dismissProviderSubagents: () => undefined,
    });

    await expect(archive.archiveFinished()).resolves.toEqual({
      archivedPaseoIds: [],
      dismissedProviderIds: [],
      skippedPaseoIds: ["closed-child"],
      failures: [],
    });
  });

  it("still skips a closed child that has live background work", async () => {
    const active = { ...paseo("closed-child", "closed"), backgroundWork: { count: 1 } };
    const archive = createArchiveFinishedSubagents([active], {
      isInScope: inParent,
      getManagedSubagent: () => undefined,
      archiveManagedSubagent: async () => undefined,
      dismissProviderSubagents: () => undefined,
    });

    expect(archive.getState().eligibleCount).toBe(0);
  });
});

it("keeps a child that waits on agents it started out of Archive finished, then rechecks before archiving", async () => {
  const awaiting = { ...paseo("awaiting"), waitingOn: 1 };
  const current = new Map([
    ["awaiting", managed("awaiting", "idle", { waitingOn: 1 })],
    ["done", managed("done")],
  ]);
  const archive = createArchiveFinishedSubagents([awaiting, paseo("done")], {
    isInScope: inParent,
    getManagedSubagent: ({ agentId }) => current.get(agentId),
    archiveManagedSubagent: async () => undefined,
    dismissProviderSubagents: () => undefined,
  });

  expect(archive.getState().eligibleCount).toBe(1);

  const stale = createArchiveFinishedSubagents([paseo("done")], {
    isInScope: inParent,
    getManagedSubagent: () => managed("done", "idle", { waitingOn: 2 }),
    archiveManagedSubagent: async () => undefined,
    dismissProviderSubagents: () => undefined,
  });
  expect(await stale.archiveFinished()).toMatchObject({
    archivedPaseoIds: [],
    skippedPaseoIds: ["done"],
  });
});

it("excludes live background work and rechecks it before each archive", async () => {
  const first = deferred<void>();
  const active = { ...paseo("active"), backgroundWork: { count: 1 } };
  const current = new Map([
    ["first", managed("first")],
    ["later", managed("later")],
    ["active", managed("active", "idle", { backgroundWork: { count: 1 } })],
  ]);
  const calls: string[] = [];
  const archive = createArchiveFinishedSubagents([paseo("first"), paseo("later"), active], {
    isInScope: inParent,
    getManagedSubagent: ({ agentId }) => current.get(agentId),
    archiveManagedSubagent: ({ agentId }) => {
      calls.push(agentId);
      return first.promise;
    },
    dismissProviderSubagents: () => undefined,
  });
  expect(archive.getState().eligibleCount).toBe(2);
  const operation = archive.archiveFinished();
  current.set("later", managed("later", "idle", { backgroundWork: { count: 1 } }));
  first.resolve();
  expect(await operation).toMatchObject({
    archivedPaseoIds: ["first"],
    skippedPaseoIds: ["later"],
  });
  expect(calls).toEqual(["first"]);
});
