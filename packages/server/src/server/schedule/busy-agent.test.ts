import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import pino from "pino";
import { createTempDir, removeTempDir } from "../../test-utils/temp-dir.js";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { AgentManager } from "../agent/agent-manager.js";
import type { AgentPromptInput, AgentSession } from "../agent/agent-sdk-types.js";
import { TestAgentStorage } from "../test-utils/agent-storage.js";
import { createTestAgentClients } from "../test-utils/fake-agent-client.js";
import { ScheduleService, type ScheduleServiceOptions } from "./service.js";

const EVERY_MINUTE = { type: "every", everyMs: 60_000 } as const;
const REMINDER = "Check the build";
const START = "2026-01-01T00:00:00.000Z";

const notUsed = async (): Promise<never> => {
  throw new Error("An agent-target schedule creates nothing");
};

describe("a heartbeat that comes due while its agent works", () => {
  let tempDir: string;
  let agentStorage: TestAgentStorage;
  let manager: AgentManager;
  let agentId: string;
  let now: Date;
  /** Prompts that started a turn, in order. */
  let started: string[];
  /** Prompts offered to the running turn, with their options. */
  let offered: Array<{ prompt: string; clearPendingPermissions: boolean | undefined }>;
  let answerSteer: () => Promise<"accepted" | "unavailable">;
  let work: PromiseWithResolvers<void>;
  let heldReminder: PromiseWithResolvers<void> | null;
  let refuseStart: boolean;
  let interrupted: boolean;
  let warnings: Array<Record<string, unknown>>;
  let logger: pino.Logger;

  const textOf = (prompt: AgentPromptInput): string =>
    typeof prompt === "string" ? prompt : JSON.stringify(prompt);
  const remindersIn = (prompts: string[]): number =>
    prompts.filter((prompt) => prompt.includes(REMINDER)).length;
  const at = (time: string): void => {
    now = new Date(`2026-01-01T${time}.000Z`);
  };

  const steerActiveTurn: AgentSession["steerActiveTurn"] = async (prompt, options) => {
    offered.push({
      prompt: textOf(prompt),
      clearPendingPermissions: options.clearPendingPermissions,
    });
    return { status: await answerSteer() };
  };

  async function startAgent(options: { canSteer: boolean }): Promise<void> {
    manager = new AgentManager({
      logger: createTestLogger(),
      registry: agentStorage,
      clients: createTestAgentClients({
        onStartTurn: (prompt) => {
          if (refuseStart) throw new Error("provider is down");
          started.push(textOf(prompt));
        },
        beforeTurnComplete: async (prompt) => {
          if (textOf(prompt).includes(REMINDER)) await heldReminder?.promise;
          else await work.promise;
        },
        onInterrupt: () => {
          interrupted = true;
        },
        ...(options.canSteer ? { steerActiveTurn } : {}),
      }),
    });
    const agent = await manager.createAgent({ provider: "claude", cwd: tempDir }, undefined, {
      workspaceId: undefined,
    });
    agentId = agent.id;
    await agentStorage.flush();
  }

  /** Runs a turn that lasts until the returned function is called. */
  async function keepBusy(prompt = "Work"): Promise<() => Promise<void>> {
    work = Promise.withResolvers<void>();
    const turn = manager.runAgent(agentId, prompt);
    await vi.waitFor(() => expect(started).toContain(prompt));
    await vi.waitFor(() => expect(manager.getAgent(agentId)?.lifecycle).toBe("running"));
    return async () => {
      work.resolve();
      await turn;
    };
  }

  function createService(options: Partial<ScheduleServiceOptions> = {}): ScheduleService {
    return new ScheduleService({
      paseoHome: tempDir,
      logger,
      agentManager: manager,
      agentStorage,
      createAgent: notUsed,
      createDirectoryWorkspace: notUsed,
      createPaseoWorktreeWorkspace: notUsed,
      archiveWorkspace: notUsed,
      now: () => now,
      ...options,
    });
  }

  /** A daemon that starts on the schedules the last one left. */
  async function restart(): Promise<ScheduleService> {
    const service = createService();
    await service.start();
    await service.stop();
    return service;
  }

  const createHeartbeat = (
    service: ScheduleService,
    options: { maxRuns?: number; expiresAt?: string } = {},
  ) =>
    service.create({
      prompt: REMINDER,
      cadence: EVERY_MINUTE,
      runOnCreate: false,
      target: { type: "agent", agentId },
      ...options,
    });

  beforeEach(async () => {
    tempDir = await createTempDir("schedule-busy-agent-", { cleanup: "manual" });
    await mkdir(join(tempDir, "agents"), { recursive: true });
    agentStorage = new TestAgentStorage(join(tempDir, "agents"), createTestLogger());
    await agentStorage.initialize();
    now = new Date(START);
    started = [];
    offered = [];
    answerSteer = async () => "accepted";
    work = Promise.withResolvers<void>();
    heldReminder = null;
    refuseStart = false;
    interrupted = false;
    warnings = [];
    logger = pino({ level: "warn" }, { write: (line) => void warnings.push(JSON.parse(line)) });
  });

  afterEach(async () => {
    work.resolve();
    heldReminder?.resolve();
    await agentStorage.flush();
    await removeTempDir(tempDir);
  });

  test("a one-time run goes into the running turn, once", async () => {
    await startAgent({ canSteer: true });
    const service = createService();
    const heartbeat = await createHeartbeat(service, { maxRuns: 1 });
    const finishWork = await keepBusy();
    at("00:01:00");
    await service.tick();

    expect(remindersIn(offered.map(({ prompt }) => prompt))).toBe(1);
    expect(manager.hasInFlightRun(agentId)).toBe(true);
    expect(await service.inspect(heartbeat.id)).toMatchObject({
      status: "completed",
      nextRunAt: null,
      runs: [{ status: "succeeded", agentId, error: null }],
    });

    await finishWork();
    await service.tick();
    expect(offered).toHaveLength(1);
    expect(started).toEqual(["Work"]);
    expect(interrupted).toBe(false);
  });

  test("the last of three runs goes into the running turn", async () => {
    await startAgent({ canSteer: true });
    const service = createService();
    const heartbeat = await createHeartbeat(service, { maxRuns: 3 });
    at("00:01:00");
    await service.tick();
    at("00:02:00");
    await service.tick();
    expect(remindersIn(started)).toBe(2);

    await keepBusy();
    at("00:03:00");
    await service.tick();
    expect(offered).toHaveLength(1);
    const ended = await service.inspect(heartbeat.id);
    expect(ended.status).toBe("completed");
    expect(ended.runs.map((run) => run.status)).toEqual(["succeeded", "succeeded", "succeeded"]);
  });

  test("a repeating run waits for the turn to end, and missed ticks arrive as one", async () => {
    await startAgent({ canSteer: true });
    const service = createService();
    const heartbeat = await createHeartbeat(service, { maxRuns: 3 });
    const finishWork = await keepBusy();
    for (const time of ["00:01:00", "00:02:00", "00:03:30"]) {
      at(time);
      await service.tick();
    }
    expect(await service.inspect(heartbeat.id)).toMatchObject({ status: "active", runs: [] });
    expect(offered).toEqual([]);

    await finishWork();
    await service.tick();
    await service.tick();
    expect(remindersIn(started)).toBe(1);
    expect(await service.inspect(heartbeat.id)).toMatchObject({
      status: "active",
      nextRunAt: "2026-01-01T00:04:00.000Z",
      runs: [{ status: "succeeded" }],
    });
  });

  test("a one-time run waits for a turn the provider takes no message into", async () => {
    await startAgent({ canSteer: false });
    const service = createService();
    const heartbeat = await createHeartbeat(service, { maxRuns: 1 });
    const finishWork = await keepBusy();
    at("00:01:00");
    await service.tick();
    await service.tick();
    expect(await service.inspect(heartbeat.id)).toMatchObject({ status: "active", runs: [] });
    expect(interrupted).toBe(false);

    await finishWork();
    await service.tick();
    await service.tick();
    expect(started).toHaveLength(2);
    expect(remindersIn(started)).toBe(1);
    expect(await service.inspect(heartbeat.id)).toMatchObject({
      status: "completed",
      runs: [{ status: "succeeded" }],
    });
  });

  test("a turn that refused a one-time run is offered it again later", async () => {
    await startAgent({ canSteer: true });
    answerSteer = async () => "unavailable";
    const service = createService();
    const heartbeat = await createHeartbeat(service, { maxRuns: 1 });
    await keepBusy();
    at("00:01:00");
    await service.tick();
    at("00:01:01");
    await service.tick();
    expect(offered).toHaveLength(1);
    expect(await service.inspect(heartbeat.id)).toMatchObject({ status: "active", runs: [] });

    answerSteer = async () => "accepted";
    at("00:01:30");
    await service.tick();
    expect(offered).toHaveLength(2);
    expect(await service.inspect(heartbeat.id)).toMatchObject({
      status: "completed",
      runs: [{ status: "succeeded" }],
    });
    expect(interrupted).toBe(false);
  });

  test("a turn that starts just before the run is sent does not use the run up", async () => {
    await startAgent({ canSteer: false });
    const service = createService();
    const heartbeat = await createHeartbeat(service, { maxRuns: 1 });
    const finishWork = await keepBusy();
    at("00:01:00");
    vi.spyOn(manager, "hasInFlightRun").mockReturnValueOnce(false);
    await service.tick();
    expect(await service.inspect(heartbeat.id)).toMatchObject({
      status: "active",
      nextRunAt: "2026-01-01T00:01:00.000Z",
      runs: [],
    });

    await finishWork();
    await service.tick();
    expect(remindersIn(started)).toBe(1);
  });

  test.each([
    { name: "without an expiry", expiresAt: undefined },
    { name: "past its expiry", expiresAt: "2026-01-01T00:01:30.000Z" },
  ])("a one-time run that waits outlives a daemon restart, $name", async ({ expiresAt }) => {
    await startAgent({ canSteer: false });
    let service = createService();
    const heartbeat = await createHeartbeat(service, {
      maxRuns: 1,
      ...(expiresAt ? { expiresAt } : {}),
    });
    const finishWork = await keepBusy();
    at("00:01:00");
    await service.tick();
    at("09:00:00");
    service = await restart();
    await finishWork();
    await service.tick();
    await service.tick();
    expect(remindersIn(started)).toBe(1);
    expect(await service.inspect(heartbeat.id)).toMatchObject({
      status: "completed",
      runs: [{ status: "succeeded" }],
    });
  });

  test("a restart between the claim and the send does not lose the run", async () => {
    await startAgent({ canSteer: true });
    const claimed = Promise.withResolvers<void>();
    const stopped = createService({
      runner: () => {
        claimed.resolve();
        return new Promise(() => {});
      },
    });
    const heartbeat = await createHeartbeat(stopped, { maxRuns: 1 });
    at("00:01:00");
    void stopped.tick();
    await claimed.promise;

    const service = await restart();
    await service.tick();
    expect(remindersIn(started)).toBe(1);
    expect(await service.inspect(heartbeat.id)).toMatchObject({
      status: "completed",
      runs: [{ status: "succeeded" }],
    });
  });

  test("a restart after the send does not repeat the run", async () => {
    await startAgent({ canSteer: true });
    heldReminder = Promise.withResolvers<void>();
    const stopped = createService();
    const heartbeat = await createHeartbeat(stopped, { maxRuns: 1 });
    at("00:01:00");
    const tick = stopped.tick();
    await vi.waitFor(async () =>
      expect((await stopped.inspect(heartbeat.id)).runs).toMatchObject([{ agentId }]),
    );

    const service = await restart();
    expect(await service.inspect(heartbeat.id)).toMatchObject({
      status: "completed",
      runs: [{ status: "failed", error: "Daemon restarted before the scheduled run completed" }],
    });
    heldReminder.resolve();
    await tick;
    await service.tick();
    expect(remindersIn(started)).toBe(1);
    expect(offered).toEqual([]);
  });

  test("an open question stays open", async () => {
    await startAgent({ canSteer: true });
    const service = createService();
    await createHeartbeat(service, { maxRuns: 1 });
    const finishWork = await keepBusy('Create a file named "note.txt" with the content "hi"');
    await vi.waitFor(() => expect(manager.hasPendingPermissions(agentId)).toBe(true));
    at("00:01:00");
    await service.tick();
    expect(offered).toHaveLength(1);
    expect(offered[0]?.clearPendingPermissions).toBeUndefined();
    expect(manager.hasPendingPermissions(agentId)).toBe(true);
    const [request] = manager.getPendingPermissions(agentId);
    await manager.respondToPermission(agentId, request!.id, { behavior: "allow" });
    await finishWork();
  });

  test("a chat archived while a run waits leaves a failed run and a log line", async () => {
    await startAgent({ canSteer: false });
    const service = createService();
    const heartbeat = await createHeartbeat(service, { maxRuns: 1 });
    await keepBusy();
    at("00:01:00");
    await service.tick();
    await service.completeForAgent(agentId);
    const reason = `Agent ${agentId} was archived or deleted before the run was sent`;
    expect(await service.inspect(heartbeat.id)).toMatchObject({
      status: "completed",
      nextRunAt: null,
      runs: [{ status: "failed", scheduledFor: "2026-01-01T00:01:00.000Z", error: reason }],
    });
    expect(warnings).toMatchObject([{ scheduleId: heartbeat.id, reason }]);
  });

  test("a chat archived while its turn is asked leaves a failed run and a log line", async () => {
    await startAgent({ canSteer: true });
    const answer = Promise.withResolvers<"unavailable">();
    answerSteer = () => answer.promise;
    const service = createService();
    const heartbeat = await createHeartbeat(service, { maxRuns: 1 });
    await keepBusy();
    at("00:01:00");
    const tick = service.tick();
    await vi.waitFor(() => expect(offered).toHaveLength(1));
    await service.completeForAgent(agentId);
    answer.resolve("unavailable");
    await tick;
    const reason = `Agent ${agentId} was archived or deleted before the run was sent`;
    expect(await service.inspect(heartbeat.id)).toMatchObject({
      status: "completed",
      nextRunAt: null,
      runs: [{ status: "failed", error: reason }],
    });
    expect(warnings).toMatchObject([{ scheduleId: heartbeat.id, reason }]);
  });

  test("a turn whose answer is lost is not asked again", async () => {
    await startAgent({ canSteer: true });
    answerSteer = async () => {
      throw new Error("Request timed out");
    };
    const service = createService();
    const heartbeat = await createHeartbeat(service, { maxRuns: 1 });
    const finishWork = await keepBusy();
    for (const time of ["00:01:00", "00:01:30", "00:02:00"]) {
      at(time);
      await service.tick();
    }
    await finishWork();
    await service.tick();
    expect(offered).toHaveLength(1);
    expect(remindersIn(started)).toBe(0);
    expect(await service.inspect(heartbeat.id)).toMatchObject({
      status: "completed",
      runs: [{ status: "failed", error: "Request timed out" }],
    });
    expect(warnings).toMatchObject([{ scheduleId: heartbeat.id, reason: "Request timed out" }]);
  });

  test("a repeating run that waits past the expiry still arrives, once", async () => {
    await startAgent({ canSteer: false });
    const service = createService();
    const heartbeat = await createHeartbeat(service, { expiresAt: "2026-01-01T00:02:30.000Z" });
    const finishWork = await keepBusy();
    for (const time of ["00:01:00", "00:02:00", "00:03:00", "00:04:00"]) {
      at(time);
      await service.tick();
    }
    expect(await service.inspect(heartbeat.id)).toMatchObject({ status: "active", runs: [] });

    await finishWork();
    await service.tick();
    await service.tick();
    expect(remindersIn(started)).toBe(1);
    expect(await service.inspect(heartbeat.id)).toMatchObject({
      status: "completed",
      runs: [{ status: "succeeded" }],
    });
  });

  test("a chat archived before the run is due only ends the heartbeat", async () => {
    await startAgent({ canSteer: false });
    const service = createService();
    const heartbeat = await createHeartbeat(service, { maxRuns: 1 });
    await service.completeForAgent(agentId);
    expect(await service.inspect(heartbeat.id)).toMatchObject({ status: "completed", runs: [] });
    expect(warnings).toEqual([]);
  });

  test("a provider that refuses the prompt leaves a failed run and a log line", async () => {
    await startAgent({ canSteer: true });
    refuseStart = true;
    const service = createService();
    const heartbeat = await createHeartbeat(service, { maxRuns: 1 });
    at("00:01:00");
    await service.tick();
    expect(await service.inspect(heartbeat.id)).toMatchObject({
      status: "completed",
      runs: [{ status: "failed", error: expect.stringContaining("provider is down") }],
    });
    expect(warnings).toContainEqual(
      expect.objectContaining({ scheduleId: heartbeat.id, reason: "provider is down" }),
    );
  });

  test("Run now on a busy agent that takes no message says so and uses nothing up", async () => {
    await startAgent({ canSteer: false });
    const service = createService();
    await service.start();
    const heartbeat = await createHeartbeat(service, { maxRuns: 1 });
    const finishWork = await keepBusy();
    await expect(service.runOnce(heartbeat.id)).rejects.toThrow("its agent is working");
    await service.stop();
    expect(await service.inspect(heartbeat.id)).toMatchObject({
      status: "active",
      nextRunAt: heartbeat.nextRunAt,
      runs: [],
    });
    expect(interrupted).toBe(false);

    await finishWork();
    at("00:01:00");
    await service.tick();
    expect(remindersIn(started)).toBe(1);
  });
});
