import { expect, test } from "vitest";
import { mkdtemp, rm, mkdir, writeFile, readdir, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { AgentStorage, parseStoredAgentRecord, type StoredAgentRecord } from "../agent-storage.js";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  constantFrom,
  record as recordOf,
} from "fast-check";
import { createTestLogger } from "../../../test-utils/test-logger.js";
import { AgentManager } from "../agent-manager.js";
import { MockLoadTestAgentClient } from "../providers/mock-load-test-agent.js";
import { readPersistedConfig } from "../../persisted-config.js";
import { createRestartRecovery, STOPPED_BY_RESTART_MESSAGE } from "./index.js";

interface ChatAtRestart {
  status: "running" | "idle" | "closed" | "error";
  background: boolean;
  internal: boolean;
  archived: boolean;
  workspaceArchived: boolean;
  resumeFails: boolean;
}

interface RestartScenario {
  chats: ChatAtRestart[];
  /** The daemon was killed, so nothing ran at shutdown. */
  crashed: boolean;
  resumeAtShutdown: boolean;
  resumeAtStart: boolean;
}

class MemoryStorage {
  readonly records = new Map<string, StoredAgentRecord>();
  async get(agentId: string) {
    return this.records.get(agentId) ?? null;
  }
  async listAll() {
    return [...this.records.values()];
  }
  async upsert(record: StoredAgentRecord) {
    this.records.set(record.id, record);
  }
  async flush() {}
}

/** Shuts the daemon down and starts it again, the way bootstrap.ts does. */
async function restartWith({
  chats,
  crashed,
  resumeAtShutdown,
  resumeAtStart,
}: RestartScenario): Promise<{
  records: StoredAgentRecord[];
  toldToGoOn: string[];
  notes: Array<{ agentId: string; message: string }>;
}> {
  const storage = new MemoryStorage();
  for (const [index, chat] of chats.entries()) {
    await storage.upsert(
      parseStoredAgentRecord({
        id: `chat-${index}`,
        provider: "claude",
        cwd: "/repo",
        createdAt: "2026-12-22T00:00:00.000Z",
        updatedAt: "2026-12-22T00:00:00.000Z",
        lastStatus: chat.status,
        background: chat.background,
        internal: chat.internal,
        archivedAt: chat.archived ? "2026-12-22T00:00:00.000Z" : null,
      }),
    );
  }
  let enabled = resumeAtShutdown;
  const toldToGoOn: string[] = [];
  const notes: Array<{ agentId: string; message: string }> = [];
  const chatOf = (agentId: string) => chats[Number(agentId.slice("chat-".length))]!;
  const createRecovery = () =>
    createRestartRecovery({
      storage,
      settings: () => ({ enabled, prompt: "Resume working." }),
      eligible: async (record) => !chatOf(record.id).workspaceArchived,
      dispatch: async (agentId) => {
        if (chatOf(agentId).resumeFails) throw new Error("provider unavailable");
        toldToGoOn.push(agentId);
      },
      noteStopped: async (agentId, message) => {
        notes.push({ agentId, message });
      },
      report: () => {},
    });
  if (!crashed) {
    await createRecovery().captureRunningAgents();
    // Closing a working chat saves it as closed, and its cut-off turn as a finished one.
    for (const record of await storage.listAll()) {
      if (record.lastStatus !== "running") continue;
      await storage.upsert({
        ...record,
        lastStatus: "closed",
        requiresAttention: true,
        attentionReason: "finished",
      });
    }
  }
  enabled = resumeAtStart;
  const recovery = createRecovery();
  await recovery.prepareStartup();
  recovery.resumePending();
  const signal = new AbortController().signal;
  await Promise.all(chats.map((_, index) => recovery.waitForResume(`chat-${index}`, signal)));
  return { records: await storage.listAll(), toldToGoOn, notes };
}

test("a restart with the resume switch off marks the working chat as stopped, not finished", async () => {
  const { records, toldToGoOn, notes } = await restartWith({
    chats: [
      {
        status: "running",
        background: false,
        internal: false,
        archived: false,
        workspaceArchived: false,
        resumeFails: false,
      },
    ],
    crashed: false,
    resumeAtShutdown: false,
    resumeAtStart: false,
  });
  expect(toldToGoOn).toEqual([]);
  expect(notes).toEqual([{ agentId: "chat-0", message: STOPPED_BY_RESTART_MESSAGE }]);
  expect(records[0]).toMatchObject({
    lastStatus: "closed",
    requiresAttention: true,
    attentionReason: "error",
    lastError: STOPPED_BY_RESTART_MESSAGE,
  });
});

test("rule: a chat a restart cuts off either goes on by itself or says it was stopped, and never looks finished", async () => {
  await assertProperty(
    asyncProperty(
      recordOf<RestartScenario>({
        chats: array(
          recordOf<ChatAtRestart>({
            status: constantFrom("running", "running", "idle", "closed", "error"),
            background: boolean(),
            internal: boolean(),
            archived: boolean(),
            workspaceArchived: boolean(),
            resumeFails: boolean(),
          }),
          { minLength: 1, maxLength: 6 },
        ),
        crashed: boolean(),
        resumeAtShutdown: boolean(),
        resumeAtStart: boolean(),
      }),
      async (scenario) => {
        const { records, toldToGoOn, notes } = await restartWith(scenario);
        for (const [index, chat] of scenario.chats.entries()) {
          const agentId = `chat-${index}`;
          const record = records.find((candidate) => candidate.id === agentId)!;
          const wentOn = toldToGoOn.filter((id) => id === agentId).length;
          const told = notes.filter((note) => note.agentId === agentId).length;
          const wasCutOff = chat.status === "running" && !chat.internal && !chat.archived;
          // Exactly one of the two for a chat that was working; silence for every other chat.
          expect(wentOn + told).toBe(wasCutOff ? 1 : 0);
          if (told === 1) expect(record.lastError).toBe(STOPPED_BY_RESTART_MESSAGE);
          // A background agent reports to the agent that started it, not to the owner.
          if (told === 1 && !chat.background) expect(record.attentionReason).toBe("error");
          if (!wasCutOff && chat.status !== "running") {
            expect(record.lastError ?? null).toBeNull();
            expect(record.attentionReason ?? null).toBeNull();
          }
          // The next restart starts from a clean record.
          expect(record.stoppedByRestart ?? false).toBe(false);
          expect(record.resumeOnStartup ?? false).toBe(false);
        }
      },
    ),
  );
});

test("a provider that cancels its turn as it closes is still cut off, not finished", async () => {
  const root = await mkdtemp(join(tmpdir(), "restart-recovery-cancel-"));
  const logger = createTestLogger();
  const storage = new AgentStorage(join(root, "agents"), logger);
  const manager = new AgentManager({
    clients: { mock: new MockLoadTestAgentClient(logger) },
    registry: storage,
    logger,
  });
  try {
    const agent = await manager.createAgent(
      { provider: "mock", cwd: root, model: "five-minute-stream" },
      undefined,
      { workspaceId: undefined },
    );
    const run = manager.streamAgent(agent.id, "Work for a long time.");
    await run.next();
    const drained = (async () => {
      while (!(await run.next()).done);
    })();
    const notes: string[] = [];
    const recovery = createRestartRecovery({
      storage,
      settings: () => ({ enabled: false, prompt: "" }),
      eligible: async () => true,
      dispatch: async () => {},
      noteStopped: async (agentId) => notes.push(agentId),
      report: () => {},
    });
    await expect
      .poll(async () => (await storage.get(agent.id))?.lastStatus, { timeout: 10_000 })
      .toBe("running");
    // The order bootstrap.ts shuts down in.
    manager.prepareForShutdown();
    await recovery.captureRunningAgents();
    await manager.closeAgent(agent.id);
    await drained;
    await manager.flushForShutdown();
    expect((await storage.get(agent.id))?.lastStatus).toBe("closed");

    await recovery.prepareStartup();
    recovery.resumePending();
    expect(notes).toEqual([agent.id]);
    expect((await storage.get(agent.id))?.attentionReason).toBe("error");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("recovery saves intent before normalization, clears before dispatch, and resumes each agent independently", async () => {
  const root = await mkdtemp(join(tmpdir(), "restart-recovery-"));
  try {
    const storage = new AgentStorage(root, createTestLogger());
    for (const [id, lastStatus] of [
      ["broken", "running"],
      ["stuck", "running"],
      ["working", "running"],
      ["idle", "idle"],
      ["initializing", "initializing"],
    ] as const) {
      await storage.upsert(
        parseStoredAgentRecord({
          id,
          lastStatus,
          provider: "codex",
          cwd: root,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
        }),
      );
    }
    const dispatched: string[] = [];
    const recovery = createRestartRecovery({
      storage,
      settings: () => ({ enabled: true, prompt: "Continue verbatim.\n" }),
      eligible: async () => true,
      dispatch: async (id, prompt) => {
        expect((await storage.get(id))?.resumeOnStartup).toBe(false);
        if (id === "broken") throw new Error("unavailable");
        if (id === "stuck") return new Promise(() => {});
        dispatched.push(id + prompt);
      },
      noteStopped: async () => {},
      report: () => {},
    });
    await recovery.prepareStartup();
    expect((await storage.get("working"))?.resumeOnStartup).toBe(true);
    expect((await storage.get("working"))?.lastStatus).toBe("closed");
    recovery.resumePending();
    const running = new AbortController().signal;
    await recovery.waitForResume("broken", running);
    await recovery.waitForResume("working", running);
    await recovery.waitForResume("idle", running);
    expect(dispatched).toEqual(["workingContinue verbatim.\n"]);
    const stopped = new AbortController();
    stopped.abort();
    await expect(recovery.waitForResume("stuck", stopped.signal)).rejects.toBeDefined();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("opt-out consumes pending recovery and excludes archived, private, owned and archived-workspace agents", async () => {
  const root = await mkdtemp(join(tmpdir(), "restart-recovery-"));
  try {
    const storage = new AgentStorage(root, createTestLogger());
    for (const extra of [
      { id: "running" },
      { id: "archived", archivedAt: "today" },
      { id: "private", internal: true },
      { id: "owned", owner: { kind: "daemon", daemonId: "hub", executionId: "run" } },
      { id: "workspace", workspaceId: "archived" },
    ]) {
      await storage.upsert(
        parseStoredAgentRecord({
          lastStatus: "running",
          provider: "codex",
          cwd: root,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          ...extra,
        }),
      );
    }
    let enabled = true;
    const dispatched: string[] = [];
    const recovery = createRestartRecovery({
      storage,
      settings: () => ({ enabled, prompt: "Resume working." }),
      eligible: async (record) => record.workspaceId !== "archived",
      dispatch: async (id) => {
        dispatched.push(id);
      },
      noteStopped: async () => {},
      report: () => {},
    });
    await recovery.captureRunningAgents();
    expect((await storage.get("running"))?.resumeOnStartup).toBe(true);
    enabled = false;
    await recovery.prepareStartup();
    enabled = true;
    recovery.resumePending();
    expect(dispatched).toEqual([]);
    expect((await storage.listAll()).every((record) => !record.resumeOnStartup)).toBe(true);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("startup recovery rewrites only records whose recovery state changes", async () => {
  const root = await mkdtemp(join(tmpdir(), "restart-recovery-"));
  try {
    const storage = new AgentStorage(root, createTestLogger());
    for (const extra of [
      { id: "running", lastStatus: "running" },
      { id: "initializing", lastStatus: "initializing" },
      { id: "pending-closed", lastStatus: "closed", resumeOnStartup: true },
      { id: "stale-intent", lastStatus: "closed", resumeOnStartup: true, archivedAt: "today" },
      { id: "idle", lastStatus: "idle" },
      { id: "closed", lastStatus: "closed", resumeOnStartup: false },
      { id: "archived", lastStatus: "closed", archivedAt: "today" },
    ]) {
      await storage.upsert(
        parseStoredAgentRecord({
          provider: "codex",
          cwd: root,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          ...extra,
        }),
      );
    }
    const written: string[] = [];
    storage.onRecordChange((change) => {
      if (change.next) written.push(change.next.id);
    });
    const dispatched: string[] = [];
    const recovery = createRestartRecovery({
      storage,
      settings: () => ({ enabled: true, prompt: "Resume working." }),
      eligible: async () => true,
      dispatch: async (id) => {
        dispatched.push(id);
      },
      noteStopped: async () => {},
      report: () => {},
    });
    await recovery.prepareStartup();
    expect(written.sort()).toEqual(["initializing", "running", "stale-intent"]);
    expect((await storage.get("running"))?.lastStatus).toBe("closed");
    expect((await storage.get("running"))?.resumeOnStartup).toBe(true);
    expect((await storage.get("initializing"))?.lastStatus).toBe("closed");
    expect((await storage.get("pending-closed"))?.resumeOnStartup).toBe(true);
    expect((await storage.get("stale-intent"))?.resumeOnStartup).toBe(false);
    recovery.resumePending();
    const signal = new AbortController().signal;
    await recovery.waitForResume("pending-closed", signal);
    await recovery.waitForResume("running", signal);
    expect(dispatched.sort()).toEqual(["pending-closed", "running"]);
    expect((await storage.get("pending-closed"))?.resumeOnStartup).toBe(false);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const bashAvailable =
  process.platform !== "win32" &&
  spawnSync("bash", ["-c", "true"], { stdio: "ignore" }).status === 0;
for (const seeder of ["setup", "shell", "setup-bom"] as const) {
  test.skipIf(seeder === "shell" && !bashAvailable)(
    `${seeder} seed never dispatches copied running or pending agents and excludes automation`,
    async () => {
      const root = await mkdtemp(join(tmpdir(), "inert-seed-"));
      try {
        const source = join(root, "source");
        const targetRoot = join(root, "target");
        const target = join(targetRoot, ".dev/paseo-home");
        const storage = new AgentStorage(join(root, "source-records"), createTestLogger());
        for (const [id, lastStatus, resumeOnStartup] of [
          ["live", "running", false],
          ["crashed", "running", true],
          ["stopped", "closed", true],
        ] as const) {
          await storage.upsert(
            parseStoredAgentRecord({
              id,
              lastStatus,
              resumeOnStartup,
              provider: "codex",
              cwd: root,
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
            }),
          );
        }
        await storage.flush();
        await mkdir(source, { recursive: true });
        await symlink(
          join(root, "source-records"),
          join(source, "agents"),
          process.platform === "win32" ? "junction" : "dir",
        );
        await mkdir(join(source, "schedules"), { recursive: true });
        await writeFile(join(source, "schedules", "schedule.json"), '{"kind":"scheduled"}');
        await writeFile(join(source, "schedules", "heartbeat.json"), '{"kind":"heartbeat"}');
        await writeFile(
          join(source, "config.json"),
          (seeder === "setup-bom" ? "\uFEFF" : "") +
            JSON.stringify({
              version: 1,
              agents: { resumeOnStartup: true, resumePrompt: "Continue" },
            }),
        );
        const repo = fileURLToPath(new URL("../../../../../../", import.meta.url));
        const env = {
          ...process.env,
          PASEO_SOURCE_CHECKOUT_PATH: join(root, "checkout"),
          PASEO_WORKTREE_PATH: targetRoot,
          PASEO_DEV_SEED_HOME: source,
          PASEO_HOME: target,
        };
        if (seeder !== "shell")
          execFileSync(process.execPath, [join(repo, "scripts/seed-worktree-dev-state.mjs")], {
            env,
          });
        else {
          const linkedRepo = join(root, "linked-checkout");
          await symlink(repo, linkedRepo, "dir");
          execFileSync("bash", [join(linkedRepo, "scripts/dev-home.sh")], { env });
        }
        expect((await readdir(target)).sort()).toEqual(["agents", "config.json"]);
        const config = readPersistedConfig(target);
        const copied = new AgentStorage(join(target, "agents"), createTestLogger());
        const dispatched: string[] = [];
        const recovery = createRestartRecovery({
          storage: copied,
          settings: () => ({
            enabled: config.agents?.resumeOnStartup === true,
            prompt: "Continue",
          }),
          eligible: async () => true,
          dispatch: async (id) => {
            dispatched.push(id);
          },
          noteStopped: async () => {},
          report: () => {},
        });
        await recovery.prepareStartup();
        recovery.resumePending();
        for (const record of await copied.listAll())
          await recovery.waitForResume(record.id, new AbortController().signal);
        expect(dispatched).toEqual([]);
        expect((await copied.listAll()).map((r) => [r.lastStatus, r.resumeOnStartup])).toEqual([
          ["closed", false],
          ["closed", false],
          ["closed", false],
        ]);
        expect(readPersistedConfig(source).agents?.resumeOnStartup).toBe(true);
        const unchangedSource = new AgentStorage(join(root, "source-records"), createTestLogger());
        expect((await unchangedSource.get("live"))?.lastStatus).toBe("running");
      } finally {
        await rm(root, { recursive: true, force: true });
      }
    },
  );
}

test("seeding skips an existing home without reading invalid source config", async () => {
  const root = await mkdtemp(join(tmpdir(), "seed-skip-"));
  try {
    const source = join(root, "source");
    const targetRoot = join(root, "target");
    const target = join(targetRoot, ".dev/paseo-home");
    await mkdir(source, { recursive: true });
    await mkdir(target, { recursive: true });
    await writeFile(join(source, "config.json"), "invalid JSON");
    await writeFile(join(target, "keep.json"), "{}");
    const repo = fileURLToPath(new URL("../../../../../../", import.meta.url));
    execFileSync(process.execPath, [join(repo, "scripts/seed-worktree-dev-state.mjs")], {
      env: {
        ...process.env,
        PASEO_SOURCE_CHECKOUT_PATH: join(root, "checkout"),
        PASEO_WORKTREE_PATH: targetRoot,
        PASEO_DEV_SEED_HOME: source,
        PASEO_DEV_RESET_HOME: "0",
      },
    });
    expect(await readdir(target)).toEqual(["keep.json"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
