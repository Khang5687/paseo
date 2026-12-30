import { STOPPED_BY_RESTART_MESSAGE } from "../agent/restart-recovery/index.js";
import { withHomeAgentStorage } from "../test-utils/agent-storage.js";
import { createTempDir, createTempDirSync } from "../../test-utils/temp-dir.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { existsSync } from "node:fs";
import path from "node:path";

import {
  agentMessageQueueSchema,
  createSqliteAgentMessageQueueStore,
} from "../agent/agent-messages/index.js";
import {
  agentSubscriptionsSchema,
  createSqliteAgentSubscriptionStore,
} from "../agent/agent-subscriptions/index.js";
import { openDaemonDatabase } from "../database/index.js";
import { createDaemonTestContext, type DaemonTestContext } from "../test-utils/index.js";
import { ownerRequest } from "../test-utils/owner-request.js";
import type { PersistenceHandle } from "@getpaseo/protocol/messages";

describe("daemon restart resume", () => {
  let ctx: DaemonTestContext;

  beforeEach(async () => {
    ctx = await createDaemonTestContext();
  });

  afterEach(async () => {
    await ctx.cleanup();
  }, 60_000);

  test("Codex agent survives daemon restart with persistence handle", async () => {
    const cwd = createTempDirSync("daemon-restart-resume-");
    const marker = `DAEMON_RESTART_MARKER_${Date.now()}`;
    const agent = await ctx.client.createAgent({
      provider: "codex",
      cwd,
      title: "Daemon Restart Test Agent",
      modeId: "full-access",
    });

    await ctx.client.sendMessage(agent.id, `Remember this marker string for a test: "${marker}".`);

    const afterRemember = await ctx.client.waitForFinish(agent.id, 5_000);
    expect(afterRemember.status).toBe("idle");
    expect(afterRemember.final?.persistence).toBeTruthy();
    expect(afterRemember.final!.persistence!.metadata).toMatchObject({ marker });

    const handle = afterRemember.final!.persistence as PersistenceHandle;

    await ctx.cleanup();
    ctx = await createDaemonTestContext();

    const resumed = await ctx.client.resumeAgent(handle);
    await ctx.client.sendMessage(
      resumed.id,
      "What was the marker string I asked you to remember earlier?",
    );

    const afterRecall = await ctx.client.waitForFinish(resumed.id, 5_000);
    expect(afterRecall.status).toBe("idle");
    expect(afterRecall.final?.persistence).toBeTruthy();
    expect(afterRecall.final!.persistence!.metadata).toMatchObject({ marker });

    await ctx.client.deleteAgent(resumed.id);
  }, 30_000);
});

// These run in separate OS processes so SIGKILL cannot invoke daemon shutdown hooks.
import { fork, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { DaemonClient } from "../test-utils/daemon-client.js";

async function restartFixture(
  root: string,
  settings: { resumeOnStartup?: boolean; resumePrompt?: string } = {},
  fixture: { holdResume?: boolean; crashLoopWindowMs?: number } = {},
) {
  const child = fork(
    fileURLToPath(new URL("../test-utils/finish-subscription-daemon.ts", import.meta.url)),
    [root, JSON.stringify(settings), JSON.stringify(fixture)],
    {
      execArgv: ["--conditions=source", "--import", "tsx"],
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    },
  );
  let output = "";
  child.stdout?.on("data", (data) => {
    output += data;
  });
  child.stderr?.on("data", (data) => {
    output += data;
  });
  const ready = await Promise.race([
    once(child, "message").then(
      ([message]) =>
        message as { port: number; paseoHome: string; cwd: string; ownerEndpoint?: string },
    ),
    once(child, "exit").then(([code]) => {
      throw new Error(`Fixture exited ${code}: ${output}`);
    }),
  ]);
  return { child, ...ready };
}
async function stopFixture(child: ChildProcess, abrupt: boolean) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, "exit");
  if (abrupt) child.kill("SIGKILL");
  else child.send("stop");
  await exited;
}
async function readPrompts(root: string): Promise<string[]> {
  try {
    return (await readFile(path.join(root, "parent-prompts.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as string);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

test.each([false, true])(
  "durable finish subscriptions recover a running child after restart (abrupt=%s)",
  async (abrupt) => {
    const root = await createTempDir("durable-finish-process-");
    const processes: ChildProcess[] = [];
    let client: DaemonClient | undefined;
    let mcp: Client | undefined;
    try {
      const first = await restartFixture(root, { resumeOnStartup: true });
      processes.push(first.child);
      client = new DaemonClient({ url: `ws://127.0.0.1:${first.port}/ws`, appVersion: "0.13.0" });
      await client.connect();
      await client.fetchAgents({ subscribe: {} });
      const parent = await client.createAgent({
        provider: "claude",
        cwd: first.cwd,
        title: "Durable parent",
        modeId: "full-access",
      });
      mcp = new Client({ name: "durable-parent", version: "1" });
      await mcp.connect(
        new StreamableHTTPClientTransport(
          new URL(`http://127.0.0.1:${first.port}/_internal/mcp/agents?callerAgentId=${parent.id}`),
          {
            requestInit: ownerRequest(first.ownerEndpoint!),
          },
        ),
      );
      const result = await mcp.callTool({
        name: "create_agent",
        arguments: {
          provider: "claude/claude-test",
          title: "Held child",
          initialPrompt: "HOLD_CHILD",
        },
      });
      expect(result.isError).not.toBe(true);
      const childId = (result.structuredContent as { agentId: string }).agentId;
      expect((await client.fetchAgent(childId))?.agent.status).toBe("running");
      // Kill only after the running snapshot commits, so this exercises bootstrap repair
      // rather than recovery of the earlier idle snapshot while its write is pending.
      await expect
        .poll(
          async () =>
            (await withHomeAgentStorage(first.paseoHome, (storage) => storage.get(childId)))
              ?.lastStatus,
        )
        .toBe("running");
      expect(await readSavedSubscriptions(first.paseoHome)).toHaveLength(1);
      await mcp.close();
      mcp = undefined;
      await client.close();
      client = undefined;
      await stopFixture(first.child, abrupt);
      const second = await restartFixture(root, { resumeOnStartup: true });
      processes.push(second.child);
      await expect.poll(() => readPrompts(root), { timeout: 15000 }).toHaveLength(1);
      const prompts = await readPrompts(root);
      expect(prompts[0]).toContain(`Agent ${childId}`);
      expect(prompts[0]).not.toContain("was closed");
      const recoveredPrompts = (await readFile(path.join(root, "all-prompts.jsonl"), "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line));
      expect(recoveredPrompts.filter((entry) => entry.prompt === "Resume working.")).toHaveLength(
        1,
      );
      const restored = recoveredPrompts.find((entry) => entry.prompt === "Resume working.").config;
      const original = recoveredPrompts.find((entry) =>
        String(entry.prompt).includes("HOLD_CHILD"),
      ).config;
      expect(restored).toMatchObject({
        provider: original.provider,
        model: original.model,
        modeId: original.modeId,
        cwd: original.cwd,
      });

      // Subscription remains durable in SQLite with lastNotifiedTurnId recorded.
      await expect
        .poll(async () => (await readSavedSubscriptions(second.paseoHome))[0]?.lastNotifiedTurnId, {
          timeout: 5000,
        })
        .toBeTruthy();
      client = new DaemonClient({ url: `ws://127.0.0.1:${second.port}/ws`, appVersion: "0.13.0" });
      await client.connect();
      await client.fetchAgents({ subscribe: {} });
      expect((await client.fetchAgent(childId))?.agent.status).toBe("idle");
      await client.close();
      client = undefined;
      await stopFixture(second.child, false);
      const third = await restartFixture(root, { resumeOnStartup: true });
      processes.push(third.child);
      // Third restart must not replay the already-notified turn.
      expect(await readPrompts(root)).toHaveLength(1);
      expect(await readSavedSubscriptions(third.paseoHome)).toHaveLength(1);
    } catch (error) {
      console.error(
        await readFile(path.join(root, "fixture.log"), "utf8").catch(() => "No fixture log"),
      );
      throw error;
    } finally {
      await mcp?.close();
      await client?.close();
      for (const child of processes.toReversed()) await stopFixture(child, true);
    }
  },
  60000,
);

test.each([undefined, false, true])(
  "host restart recovery settings (enabled=%s)",
  async (enabled) => {
    const root = await createTempDir("resume-settings-process-");
    const processes: ChildProcess[] = [];
    let client: DaemonClient | undefined;
    const settings = { resumeOnStartup: enabled, resumePrompt: "Continue exactly.\n" };
    try {
      const first = await restartFixture(root, settings);
      processes.push(first.child);
      client = new DaemonClient({ url: `ws://127.0.0.1:${first.port}/ws`, appVersion: "0.13.0" });
      await client.connect();
      const working = await client.createAgent({
        provider: "claude",
        cwd: first.cwd,
        modeId: "full-access",
      });
      const idle = await client.createAgent({
        provider: "claude",
        cwd: first.cwd,
        modeId: "full-access",
      });
      await client.sendMessage(working.id, "HOLD_CHILD");
      await expect
        .poll(
          async () =>
            (await withHomeAgentStorage(first.paseoHome, (storage) => storage.get(working.id)))
              ?.lastStatus,
        )
        .toBe("running");
      const original = await withHomeAgentStorage(first.paseoHome, (storage) =>
        storage.get(working.id),
      );
      await client.close();
      client = undefined;
      await stopFixture(first.child, false);
      const second = await restartFixture(root, settings);
      processes.push(second.child);
      client = new DaemonClient({ url: `ws://127.0.0.1:${second.port}/ws`, appVersion: "0.13.0" });
      await client.connect();
      // Resume runs in the background; it is done once the saved intent is consumed.
      // Construct a fresh AgentStorage per poll so the in-memory cache does not hide disk updates.
      await expect
        .poll(
          async () =>
            (await withHomeAgentStorage(second.paseoHome, (storage) => storage.get(working.id)))
              ?.resumeOnStartup,
          { timeout: 10000 },
        )
        .toBe(false);
      const resumePrompts = async () =>
        (await readFile(path.join(root, "all-prompts.jsonl"), "utf8"))
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line))
          .filter((entry) => entry.prompt === settings.resumePrompt);
      await expect.poll(resumePrompts).toHaveLength(enabled ? 1 : 0);
      expect((await client.fetchAgent(idle.id))?.agent.status).toBe("closed");
      const restored = await withHomeAgentStorage(second.paseoHome, (storage) =>
        storage.get(working.id),
      );
      expect(restored?.persistence?.sessionId).toBe(original?.persistence?.sessionId);
      // A turn nobody resumes says so in the chat, and the chat does not look finished.
      const workingClient = client;
      const readStopNotes = async () =>
        (
          await workingClient.fetchAgentTimeline(working.id, { projection: "canonical" })
        ).entries.filter(
          ({ item }) => item.type === "notification" && item.message === STOPPED_BY_RESTART_MESSAGE,
        );
      await expect.poll(readStopNotes, SETTLE).toHaveLength(enabled ? 0 : 1);
      const attention = (await client.fetchAgent(working.id))?.agent.attentionReason;
      expect(attention === "error").toBe(!enabled);
      expect((await client.fetchAgent(idle.id))?.agent.attentionReason ?? null).toBeNull();
    } finally {
      await client?.close();
      for (const child of processes.toReversed()) await stopFixture(child, true);
    }
  },
  60000,
);

test("a provider that is slow to reopen does not hold daemon startup", async () => {
  const root = await createTempDir("resume-background-process-");
  const processes: ChildProcess[] = [];
  let client: DaemonClient | undefined;
  try {
    const first = await restartFixture(root, { resumeOnStartup: true });
    processes.push(first.child);
    client = new DaemonClient({ url: `ws://127.0.0.1:${first.port}/ws`, appVersion: "0.13.0" });
    await client.connect();
    const working = await client.createAgent({
      provider: "claude",
      cwd: first.cwd,
      modeId: "full-access",
    });
    await client.sendMessage(working.id, "HOLD_CHILD");
    await expect
      .poll(
        async () =>
          (await withHomeAgentStorage(first.paseoHome, (storage) => storage.get(working.id)))
            ?.lastStatus,
      )
      .toBe("running");
    await client.close();
    client = undefined;
    await stopFixture(first.child, false);

    const second = await restartFixture(root, { resumeOnStartup: true }, { holdResume: true });
    processes.push(second.child);
    client = new DaemonClient({ url: `ws://127.0.0.1:${second.port}/ws`, appVersion: "0.13.0" });
    await client.connect();
    expect((await client.fetchAgent(working.id))?.agent.id).toBe(working.id);
    second.child.send("release-resume");
    await expect
      .poll(async () =>
        (await readFile(path.join(root, "all-prompts.jsonl"), "utf8"))
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line).prompt)
          .filter((prompt) => prompt === "Resume working."),
      )
      .toHaveLength(1);
  } finally {
    await client?.close();
    for (const child of processes.toReversed()) await stopFixture(child, true);
  }
}, 30000);

/** Real daemon processes: state reaches disk asynchronously. */
const SETTLE = { timeout: 15000 };
async function connectClient(port: number): Promise<DaemonClient> {
  const client = new DaemonClient({ url: `ws://127.0.0.1:${port}/ws`, appVersion: "0.13.0" });
  await client.connect();
  await client.fetchAgents({ subscribe: {} });
  return client;
}
async function readSavedSubscriptions(paseoHome: string) {
  const dbPath = path.join(paseoHome, "paseo.db");
  if (!existsSync(dbPath)) return [];
  const database = openDaemonDatabase({
    path: dbPath,
    modules: [agentSubscriptionsSchema],
    logger: createTestLogger(),
  });
  try {
    return await createSqliteAgentSubscriptionStore(database).list();
  } finally {
    database.close();
  }
}
async function readSavedQueue(
  paseoHome: string,
  agentId: string,
): Promise<Array<{ text: string; held: boolean; attachments: unknown[] }>> {
  const dbPath = path.join(paseoHome, "paseo.db");
  if (!existsSync(dbPath)) return [];
  const database = openDaemonDatabase({
    path: dbPath,
    modules: [agentMessageQueueSchema],
    logger: createTestLogger(),
  });
  try {
    return await createSqliteAgentMessageQueueStore(database).listByRecipient(agentId);
  } finally {
    database.close();
  }
}
async function readAllPrompts(root: string): Promise<string[]> {
  return (await readFile(path.join(root, "all-prompts.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.stringify(JSON.parse(line).prompt));
}
async function promptsContaining(root: string, text: string): Promise<string[]> {
  return (await readAllPrompts(root)).filter((prompt) => prompt.includes(text));
}
/** An agent whose turn stays open until the daemon process goes away. */
async function createBusyAgent(client: DaemonClient, paseoHome: string, cwd: string) {
  const agent = await client.createAgent({ provider: "claude", cwd, modeId: "full-access" });
  await client.sendMessage(agent.id, "HOLD_CHILD");
  await expect
    .poll(
      async () =>
        (await withHomeAgentStorage(paseoHome, (storage) => storage.get(agent.id)))?.lastStatus,
      SETTLE,
    )
    .toBe("running");
  return agent.id;
}
async function withDaemons(
  run: (daemons: {
    root: string;
    start(
      settings?: Parameters<typeof restartFixture>[1],
      fixture?: Parameters<typeof restartFixture>[2],
    ): ReturnType<typeof restartFixture>;
    connect(port: number): Promise<DaemonClient>;
  }) => Promise<void>,
): Promise<void> {
  const root = await createTempDir("durable-queue-process-");
  const processes: ChildProcess[] = [];
  const clients: DaemonClient[] = [];
  try {
    await run({
      root,
      async start(settings, fixture) {
        const daemon = await restartFixture(root, settings, fixture);
        processes.push(daemon.child);
        return daemon;
      },
      async connect(port) {
        const client = await connectClient(port);
        clients.push(client);
        return client;
      },
    });
  } catch (error) {
    console.error(
      await readFile(path.join(root, "fixture.log"), "utf8").catch(() => "No fixture log"),
    );
    throw error;
  } finally {
    for (const client of clients) await client.close();
    for (const child of processes.toReversed()) await stopFixture(child, true);
  }
}

test.each([false, true])(
  "a queued agent message survives a restart and runs before its finish notice (abrupt=%s)",
  async (abrupt) => {
    await withDaemons(async ({ root, start, connect }) => {
      const first = await start();
      const client = await connect(first.port);
      const parent = await client.createAgent({
        provider: "claude",
        cwd: first.cwd,
        modeId: "full-access",
      });
      const childId = await createBusyAgent(client, first.paseoHome, first.cwd);
      const mcp = new Client({ name: "queue-parent", version: "1" });
      await mcp.connect(
        new StreamableHTTPClientTransport(
          new URL(`http://127.0.0.1:${first.port}/_internal/mcp/agents?callerAgentId=${parent.id}`),
          {
            requestInit: ownerRequest(first.ownerEndpoint!),
          },
        ),
      );
      await mcp.callTool({
        name: "subscribe_agent",
        arguments: { agentId: childId },
      });
      const sent = await mcp.callTool({
        name: "send_agent_prompt",
        arguments: { agentId: childId, prompt: "QUEUED_FOLLOW_UP" },
      });
      expect(sent.structuredContent).toMatchObject({ deliveryStatus: "queued", subscribed: true });
      expect(await readSavedQueue(first.paseoHome, childId)).toMatchObject([
        { text: "QUEUED_FOLLOW_UP", held: false },
      ]);
      await mcp.close();
      await client.close();
      await stopFixture(first.child, abrupt);

      await start();
      await expect.poll(() => readPrompts(root), SETTLE).toHaveLength(1);

      const prompts = await readAllPrompts(root);
      const followUp = prompts.findIndex(
        (prompt) => prompt.includes("QUEUED_FOLLOW_UP") && !prompt.includes("agent-notification"),
      );
      const notice = prompts.findIndex((prompt) => prompt.includes("agent-notification"));
      expect(followUp).toBeGreaterThanOrEqual(0);
      expect(notice).toBeGreaterThan(followUp);
      expect(prompts[notice]).toContain("finished.");
      expect(prompts[notice]).not.toContain("was closed");
    });
  },
  60000,
);

/** The resumed turn stays open too, so the next crash cuts it off again. */
const HOLDING_RESUME = { resumeOnStartup: true, resumePrompt: "HOLD_CHILD and go on" };
async function waitForResumes(root: string, paseoHome: string, agentId: string, count: number) {
  await expect.poll(() => promptsContaining(root, "and go on"), SETTLE).toHaveLength(count);
  await expect
    .poll(
      async () =>
        (await withHomeAgentStorage(paseoHome, (storage) => storage.get(agentId)))?.lastStatus,
      SETTLE,
    )
    .toBe("running");
}

test("two crashes in a row leave the chat stopped, and a planned restart resumes again", async () => {
  await withDaemons(async ({ root, start, connect }) => {
    const first = await start(HOLDING_RESUME);
    const agentId = await createBusyAgent(await connect(first.port), first.paseoHome, first.cwd);
    await stopFixture(first.child, true);

    const second = await start(HOLDING_RESUME);
    await waitForResumes(root, second.paseoHome, agentId, 1);
    await stopFixture(second.child, true);

    const third = await start(HOLDING_RESUME);
    const client = await connect(third.port);
    expect((await client.fetchAgent(agentId))?.agent).toMatchObject({
      status: "closed",
      lastError: STOPPED_BY_RESTART_MESSAGE,
    });
    await expect
      .poll(async () => JSON.stringify(await client.fetchAgentTimeline(agentId)), SETTLE)
      .toContain(STOPPED_BY_RESTART_MESSAGE);
    expect(await promptsContaining(root, "and go on")).toHaveLength(1);

    // The owner sends it on its way, and asks for the next two restarts.
    await client.sendMessage(agentId, "HOLD_CHILD once more");
    await waitForResumes(root, third.paseoHome, agentId, 1);
    await stopFixture(third.child, false);
    const fourth = await start(HOLDING_RESUME);
    await waitForResumes(root, fourth.paseoHome, agentId, 2);
    await stopFixture(fourth.child, false);
    const fifth = await start(HOLDING_RESUME);
    await waitForResumes(root, fifth.paseoHome, agentId, 3);
  });
}, 90000);

test("a chat that two crashes left stopped keeps its queue and its notices until someone writes", async () => {
  await withDaemons(async ({ root, start, connect }) => {
    const first = await start(HOLDING_RESUME);
    const client = await connect(first.port);
    const parent = await createBusyAgent(client, first.paseoHome, first.cwd);
    const children = [
      await createBusyAgent(client, first.paseoHome, first.cwd),
      await createBusyAgent(client, first.paseoHome, first.cwd),
    ];
    const mcp = new Client({ name: "crash-parent", version: "1" });
    await mcp.connect(
      new StreamableHTTPClientTransport(
        new URL(`http://127.0.0.1:${first.port}/_internal/mcp/agents?callerAgentId=${parent}`),
        { requestInit: ownerRequest(first.ownerEndpoint!) },
      ),
    );
    for (const agentId of children) {
      await mcp.callTool({ name: "subscribe_agent", arguments: { agentId } });
    }
    await mcp.close();
    await client.sendMessage(parent, "WAITING_NOTE", { activeTurnBehavior: "queue" });
    await stopFixture(first.child, true);
    const second = await start(HOLDING_RESUME);
    await expect.poll(() => promptsContaining(root, "and go on"), SETTLE).toHaveLength(3);
    await stopFixture(second.child, true);

    /** The owner sends a child on its way. Its finish notice joins the parent's queue and waits. */
    async function expectQueueWaits({ port, paseoHome }: RunningFixture, notices: number) {
      await (await connect(port)).sendMessage(children[notices - 1]!, "CHILD_GOES_ON");
      await expect
        .poll(() => readSavedQueue(paseoHome, parent), SETTLE)
        .toMatchObject([
          { text: "WAITING_NOTE", held: true },
          ...Array.from({ length: notices }, () => ({ held: true })),
        ]);
      await new Promise((resolve) => setTimeout(resolve, 3000));
      expect(await promptsContaining(root, "WAITING_NOTE")).toEqual([]);
      expect(await readPrompts(root)).toEqual([]);
    }
    const third = await start(HOLDING_RESUME);
    await expectQueueWaits(third, 1);
    // Another crash, now with nothing at work: the chat stays stopped.
    await stopFixture(third.child, true);
    const fourth = await start(HOLDING_RESUME);
    await expectQueueWaits(fourth, 2);

    await (await connect(fourth.port)).sendMessage(parent, "OWNER_WRITES");
    await expect.poll(() => readSavedQueue(fourth.paseoHome, parent), SETTLE).toEqual([]);
    expect(await promptsContaining(root, "WAITING_NOTE")).toHaveLength(1);
    const notified = (await readPrompts(root)).join("\n");
    for (const agentId of children) expect(notified).toContain(`Agent ${agentId}`);
  });
}, 90000);

type RunningFixture = Awaited<ReturnType<typeof restartFixture>>;
test.each([
  {
    name: "a planned stop comes soon after a crash",
    crashLoopWindowMs: undefined,
    endSecondRun: (second: RunningFixture) => stopFixture(second.child, false),
  },
  {
    name: "the daemon ran past the crash window before it crashed again",
    crashLoopWindowMs: 1,
    endSecondRun: async (second: RunningFixture) => {
      await expect
        .poll(
          () => withHomeAgentStorage(second.paseoHome, (storage) => storage.readDaemonRun()),
          SETTLE,
        )
        .toBe("running");
      await stopFixture(second.child, true);
    },
  },
  {
    name: "what the daemon saved about its last run is broken",
    crashLoopWindowMs: undefined,
    endSecondRun: async (second: RunningFixture) => {
      await stopFixture(second.child, true);
      await withHomeAgentStorage(second.paseoHome, (storage) => storage.writeDaemonRun("{oops"));
    },
  },
])(
  "the chat resumes a second time when $name",
  async ({ crashLoopWindowMs, endSecondRun }) => {
    await withDaemons(async ({ root, start, connect }) => {
      const first = await start(HOLDING_RESUME);
      const agentId = await createBusyAgent(await connect(first.port), first.paseoHome, first.cwd);
      await stopFixture(first.child, true);

      const second = await start(HOLDING_RESUME, { crashLoopWindowMs });
      await waitForResumes(root, second.paseoHome, agentId, 1);
      await endSecondRun(second);

      const third = await start(HOLDING_RESUME);
      await waitForResumes(root, third.paseoHome, agentId, 2);
    });
  },
  60000,
);

/** Leaves the queue as a crash does between the provider taking a message and its removal. */
async function saveInterruptedDispatch(
  paseoHome: string,
  message: { recipientId: string; id: string; text: string },
): Promise<void> {
  const database = openDaemonDatabase({
    path: path.join(paseoHome, "paseo.db"),
    modules: [agentMessageQueueSchema],
    logger: createTestLogger(),
  });
  try {
    const store = createSqliteAgentMessageQueueStore(database);
    const enqueuedAt = new Date().toISOString();
    await store.enqueue({
      ...message,
      enqueuedAt,
      attachments: [],
      source: null,
      unarchive: true,
      clearPendingPermissions: false,
      urgency: null,
      held: false,
    });
    await store.markDispatching(message.recipientId, [message.id], enqueuedAt);
  } finally {
    database.close();
  }
}

test("after a crash only the dispatch missing from the history is sent again", async () => {
  await withDaemons(async ({ root, start, connect }) => {
    const first = await start();
    const client = await connect(first.port);
    const agent = await client.createAgent({
      provider: "claude",
      cwd: first.cwd,
      modeId: "full-access",
    });
    await client.sendMessage(agent.id, "DELIVERED_NOTE", { messageId: "delivered" });
    await client.waitForFinish(agent.id, SETTLE.timeout);
    await client.close();
    await stopFixture(first.child, true);
    for (const [id, text] of [
      ["delivered", "DELIVERED_NOTE"],
      ["lost", "LOST_NOTE"],
    ]) {
      await saveInterruptedDispatch(first.paseoHome, { recipientId: agent.id, id, text });
    }

    await start();
    await expect.poll(() => readSavedQueue(first.paseoHome, agent.id), SETTLE).toEqual([]);
    await expect.poll(() => promptsContaining(root, "LOST_NOTE"), SETTLE).toHaveLength(1);

    expect(await promptsContaining(root, "DELIVERED_NOTE")).toHaveLength(1);
  });
}, 60000);

test("Stop holds the queue and its finish notice across a restart until the next prompt", async () => {
  await withDaemons(async ({ root, start, connect }) => {
    const first = await start();
    const client = await connect(first.port);
    const parent = await client.createAgent({
      provider: "claude",
      cwd: first.cwd,
      modeId: "full-access",
    });
    const agentId = await createBusyAgent(client, first.paseoHome, first.cwd);
    const mcp = new Client({ name: "held-parent", version: "1" });
    await mcp.connect(
      new StreamableHTTPClientTransport(
        new URL(`http://127.0.0.1:${first.port}/_internal/mcp/agents?callerAgentId=${parent.id}`),
        {
          requestInit: ownerRequest(first.ownerEndpoint!),
        },
      ),
    );
    await mcp.callTool({
      name: "send_agent_prompt",
      arguments: { agentId, prompt: "HELD_NOTE respond with exactly: HELD_DONE" },
    });
    await client.cancelAgent(agentId);
    await expect
      .poll(() => readSavedQueue(first.paseoHome, agentId), SETTLE)
      .toMatchObject([{ text: "HELD_NOTE respond with exactly: HELD_DONE", held: true }]);
    await mcp.callTool({
      name: "subscribe_agent",
      arguments: { agentId },
    });
    await mcp.close();
    await client.close();
    await stopFixture(first.child, false);

    const second = await start();
    const restarted = await connect(second.port);
    expect(await readSavedQueue(second.paseoHome, agentId)).toMatchObject([{ held: true }]);
    await restarted.sendMessage(agentId, "NEXT_PROMPT respond with exactly: FOLLOW_UP_DONE");

    // The held message stays held across restart, drains after the next prompt reopens the queue,
    // and the durable subscription notifies once settled.
    await expect.poll(() => readSavedQueue(second.paseoHome, agentId), SETTLE).toEqual([]);
    await expect
      .poll(async () => (await readPrompts(root)).join("\n"), SETTLE)
      .toContain("HELD_DONE");
    const prompts = await readAllPrompts(root);
    const nextIdx = prompts.findIndex((prompt) => prompt.includes("NEXT_PROMPT"));
    const heldIdx = prompts.findIndex((prompt) => prompt.includes("HELD_NOTE"));
    expect(nextIdx).toBeGreaterThanOrEqual(0);
    expect(heldIdx).toBeGreaterThan(nextIdx);
  });
}, 60000);

test("archive and delete drop a recipient's queue, and shutdown keeps it", async () => {
  await withDaemons(async ({ root, start, connect }) => {
    const first = await start();
    const client = await connect(first.port);
    const archived = await createBusyAgent(client, first.paseoHome, first.cwd);
    const deleted = await createBusyAgent(client, first.paseoHome, first.cwd);
    const kept = await createBusyAgent(client, first.paseoHome, first.cwd);
    for (const agentId of [archived, deleted, kept])
      await client.sendMessage(agentId, `NOTE_FOR_${agentId}`, { activeTurnBehavior: "queue" });

    await client.archiveAgent(archived);
    await client.deleteAgent(deleted);

    await expect.poll(() => readSavedQueue(first.paseoHome, archived), SETTLE).toEqual([]);
    await expect.poll(() => readSavedQueue(first.paseoHome, deleted), SETTLE).toEqual([]);
    await client.close();
    await stopFixture(first.child, false);
    expect(await readSavedQueue(first.paseoHome, kept)).toMatchObject([
      { text: `NOTE_FOR_${kept}`, held: false },
    ]);
    expect(await promptsContaining(root, `NOTE_FOR_${archived}`)).toEqual([]);
    expect(await promptsContaining(root, `NOTE_FOR_${deleted}`)).toEqual([]);
    expect(await promptsContaining(root, `NOTE_FOR_${kept}`)).toEqual([]);
  });
}, 60000);

test("a retried queued message is delivered once across a restart, with its image in uploads", async () => {
  await withDaemons(async ({ root, start, connect }) => {
    const first = await start();
    const client = await connect(first.port);
    const agentId = await createBusyAgent(client, first.paseoHome, first.cwd);
    const imageData = Buffer.from("queued image bytes").toString("base64");
    const options = {
      messageId: "retried-message",
      activeTurnBehavior: "queue" as const,
      images: [{ data: imageData, mimeType: "image/png" }],
    };
    await client.sendMessage(agentId, "RETRIED_NOTE", options);
    await client.sendMessage(agentId, "RETRIED_NOTE", options);

    const saved = await readSavedQueue(first.paseoHome, agentId);
    expect(saved).toMatchObject([
      { text: "RETRIED_NOTE", attachments: [{ type: "uploaded_file", role: "image" }] },
    ]);
    expect(JSON.stringify(saved)).not.toContain(imageData);
    await client.close();
    await stopFixture(first.child, true);

    const second = await start();
    await expect.poll(() => promptsContaining(root, "RETRIED_NOTE"), SETTLE).toHaveLength(1);
    await expect.poll(() => readSavedQueue(second.paseoHome, agentId), SETTLE).toEqual([]);
    const restarted = await connect(second.port);
    await restarted.sendMessage(agentId, "RETRIED_NOTE", options);
    await restarted.sendMessage(agentId, "AFTER_RETRY", { activeTurnBehavior: "queue" });

    await expect.poll(() => promptsContaining(root, "AFTER_RETRY"), SETTLE).toHaveLength(1);
    const delivered = await promptsContaining(root, "RETRIED_NOTE");
    expect(delivered).toHaveLength(1);
    expect(delivered[0]).toContain(imageData);
  });
}, 60000);

/** What a daemon leaves when it dies with a queued message on its way to the provider. */
test("the message on its way when the daemon crashed twice is not sent again until someone writes", async () => {
  await withDaemons(async ({ root, start, connect }) => {
    const first = await start(HOLDING_RESUME);
    const client = await connect(first.port);
    const { id: agentId } = await client.createAgent({
      provider: "claude",
      cwd: first.cwd,
      modeId: "full-access",
    });
    await client.close();
    await stopFixture(first.child, false);
    await saveInterruptedDispatch(first.paseoHome, {
      recipientId: agentId,
      id: "crasher",
      text: "CRASHES_THE_DAEMON",
    });
    await withHomeAgentStorage(first.paseoHome, (storage) =>
      storage.writeDaemonRun("running-after-crash"),
    );

    const second = await start(HOLDING_RESUME);
    await expect
      .poll(() => readSavedQueue(second.paseoHome, agentId), SETTLE)
      .toMatchObject([{ id: "crasher", state: "queued", held: true }]);
    const restarted = await connect(second.port);
    expect((await restarted.fetchAgent(agentId))?.agent.lastError).toBe(STOPPED_BY_RESTART_MESSAGE);

    await restarted.sendMessage(agentId, "OWNER_WRITES");
    await expect.poll(() => promptsContaining(root, "CRASHES_THE_DAEMON"), SETTLE).toHaveLength(1);
    const prompts = await readAllPrompts(root);
    expect(prompts.findIndex((prompt) => prompt.includes("OWNER_WRITES"))).toBeLessThan(
      prompts.findIndex((prompt) => prompt.includes("CRASHES_THE_DAEMON")),
    );
  });
}, 60000);

test("a message the saved timeline holds is not sent again after a crash mid-dispatch", async () => {
  await withDaemons(async ({ root, start, connect }) => {
    const first = await start();
    const client = await connect(first.port);
    const agent = await client.createAgent({
      provider: "claude",
      cwd: first.cwd,
      modeId: "full-access",
    });
    const text = "DELIVERED_ONCE respond with exactly: OK";
    await client.sendMessage(agent.id, text, { messageId: "crashed-delivery" });
    expect((await client.waitForFinish(agent.id, 15000)).status).toBe("idle");
    await client.close();
    await stopFixture(first.child, false);
    expect(existsSync(path.join(first.paseoHome, "agent-queues"))).toBe(false);
    await saveInterruptedDispatch(first.paseoHome, {
      recipientId: agent.id,
      id: "crashed-delivery",
      text,
    });

    const second = await start();
    const restarted = await connect(second.port);

    await expect.poll(() => readSavedQueue(second.paseoHome, agent.id), SETTLE).toEqual([]);
    expect(await promptsContaining(root, "DELIVERED_ONCE")).toHaveLength(1);
    // Reading the saved timeline opened no provider session.
    expect((await restarted.fetchAgent(agent.id))?.agent.status).toBe("closed");
  });
}, 60000);
