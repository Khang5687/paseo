import { formatSystemNotificationPrompt } from "../agent/agent-messages/index.js";
import { randomUUID } from "node:crypto";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import { SCHEDULE_PLUGIN_ACCOUNT, type DaemonCaller } from "../authorization/index.js";
import type { AgentManager } from "../agent/agent-manager.js";
import type { AgentSessionConfig } from "../agent/agent-sdk-types.js";
import type { AgentStorage } from "../agent/agent-storage.js";
import { curateAgentActivity } from "../agent/activity-curator.js";
import { ensureAgentLoaded, type AgentLoaderManager } from "../agent/agent-loading.js";
import {
  AgentPausedError,
  startAgentRun,
  takeOverOnceAccepted,
  type AgentRunController,
  type PromptDispatchResult,
  AgentTurnBusyError,
  AgentTurnChangedError,
} from "../agent/agent-prompt.js";
import { resolveCreateAgentTitles } from "../agent/create-agent-title.js";
import { type BoundCreateAgentCommand, formatProviderModel } from "../agent/create-agent/create.js";
import type { PersistedWorkspaceRecord } from "../workspace-registry.js";
import type { CreatePaseoWorktreeWorkflowResult } from "../worktree-session.js";
import { InvalidScheduleIdError, ScheduleStore } from "./store.js";

export { InvalidScheduleIdError };
import { computeNextRunAt, validateScheduleCadence } from "./cron.js";
import { foldFeatureValues } from "../agent/option-controls.js";
import type {
  CreateScheduleInput,
  ScheduleExecutionResult,
  ScheduleRun,
  ScheduleSummary,
  ScheduleTarget,
  StoredSchedule,
  UpdateScheduleInput,
  UpdateScheduleNewAgentConfig,
} from "@getpaseo/protocol/schedule/types";
import type { FirstAgentContext } from "@getpaseo/protocol/messages";

const SCHEDULE_TICK_INTERVAL_MS = 1000;
/** A turn that did not take a heartbeat is offered it again after this long. */
const STEER_RETRY_MS = 30_000;

// A run failed because its target no longer exists: the agent was deleted or
// archived, or a new-agent cwd was removed. These are permanent, so the schedule
// is completed instead of retried until it burns down to its expiry.
export class ScheduleTargetGoneError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScheduleTargetGoneError";
  }
}

export class ScheduleNotFoundError extends Error {
  constructor(id: string) {
    super(`Schedule not found: ${id}`);
    this.name = "ScheduleNotFoundError";
  }
}

export class ScheduleStateConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ScheduleStateConflictError";
  }
}

function advanceNextRunAtPast(
  cadence: StoredSchedule["cadence"],
  nextRunAt: Date,
  now: Date,
): Date {
  let next = nextRunAt;
  while (next.getTime() <= now.getTime()) {
    next = computeNextRunAt(cadence, next);
  }
  return next;
}

function nextRunAfterSlot(
  schedule: StoredSchedule,
  scheduledFor: string | undefined,
  now: Date,
): string | null {
  // A final slot has no successor until its run limit is raised or cleared.
  let next: Date;
  if (schedule.nextRunAt) {
    next = new Date(schedule.nextRunAt);
  } else if (scheduledFor) {
    next = computeNextRunAt(schedule.cadence, new Date(scheduledFor));
  } else {
    return null;
  }
  return advanceNextRunAtPast(schedule.cadence, next, now).toISOString();
}

function trimOptionalName(value: string | null | undefined): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function buildScheduleFireBody(schedule: StoredSchedule, runId: string): string {
  const heading = schedule.name
    ? `Schedule "${schedule.name}" fired (id=${schedule.id}, run=${runId}).`
    : `Schedule fired (id=${schedule.id}, run=${runId}).`;
  return `${heading}\n${schedule.prompt}`;
}

function normalizePrompt(prompt: string): string {
  const trimmed = prompt.trim();
  if (!trimmed) {
    throw new Error("Schedule prompt is required");
  }
  return trimmed;
}

function applyNewAgentConfig(
  target: Extract<ScheduleTarget, { type: "new-agent" }>,
  patch: UpdateScheduleNewAgentConfig,
): Extract<ScheduleTarget, { type: "new-agent" }> {
  const config = { ...target.config };
  if (patch.provider !== undefined) {
    const trimmed = patch.provider.trim();
    if (!trimmed) {
      throw new Error("provider cannot be empty");
    }
    config.provider = trimmed;
  }
  if (patch.cwd !== undefined) {
    const trimmed = patch.cwd.trim();
    if (!trimmed) {
      throw new Error("cwd cannot be empty");
    }
    config.cwd = trimmed;
  }
  if (patch.model !== undefined) {
    const trimmed = patch.model?.trim();
    if (trimmed) {
      config.model = trimmed;
    } else {
      delete config.model;
    }
  }
  if (patch.modeId !== undefined) {
    const trimmed = patch.modeId?.trim();
    if (trimmed) {
      config.modeId = trimmed;
    } else {
      delete config.modeId;
    }
  }
  if (patch.thinkingOptionId !== undefined) {
    const trimmed = patch.thinkingOptionId?.trim();
    if (trimmed) {
      config.thinkingOptionId = trimmed;
    } else {
      delete config.thinkingOptionId;
    }
  }
  if (patch.archiveOnFinish !== undefined) {
    config.archiveOnFinish = patch.archiveOnFinish;
  }
  if (patch.isolation !== undefined) {
    config.isolation = patch.isolation;
  }
  return { ...target, config };
}

function normalizeMaxRuns(value: number | null | undefined): number | null {
  if (value == null) {
    return null;
  }
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error("maxRuns must be a positive integer");
  }
  return value;
}

function countCompletedRuns(schedule: StoredSchedule): number {
  return schedule.runs.filter((run) => run.status !== "running").length;
}

function shouldArchiveScheduleRunWorkspace(input: {
  agentId: string | null;
  archiveOnFinish?: boolean;
}): boolean {
  return input.agentId === null || (input.archiveOnFinish ?? true);
}

function hasExpired(schedule: StoredSchedule, at: Date): boolean {
  return schedule.expiresAt != null && new Date(schedule.expiresAt).getTime() <= at.getTime();
}

function isLastOfMaxRuns(schedule: StoredSchedule): boolean {
  return schedule.maxRuns !== null && countCompletedRuns(schedule) + 1 >= schedule.maxRuns;
}

/** No later run can make up for this one. */
function isFinalRun(schedule: StoredSchedule, now: Date): boolean {
  return isLastOfMaxRuns(schedule) || hasExpired(schedule, now);
}

/**
 * The last run of a heartbeat came due before the expiry and is not sent yet, so neither the expiry
 * nor a restart takes it away.
 */
function isFinalHeartbeatOwed(schedule: StoredSchedule, now: Date): boolean {
  if (schedule.target.type !== "agent" || schedule.status !== "active" || !schedule.nextRunAt) {
    return false;
  }
  const dueAt = new Date(schedule.nextRunAt);
  return isFinalRun(schedule, now) && dueAt <= now && !hasExpired(schedule, dueAt);
}

function isLastHeartbeatClaimed(schedule: StoredSchedule): boolean {
  return (
    schedule.target.type === "agent" &&
    schedule.status === "active" &&
    schedule.nextRunAt === null &&
    isLastOfMaxRuns(schedule)
  );
}

/** A repeating run that fell due while the daemon was down does not outlive the expiry. */
function endsAtRestart(schedule: StoredSchedule, now: Date): boolean {
  return (
    shouldCompleteSchedule(schedule, now) ||
    (hasExpired(schedule, now) && !isLastOfMaxRuns(schedule))
  );
}

function shouldCompleteSchedule(schedule: StoredSchedule, now: Date): boolean {
  if (hasExpired(schedule, now) && !isFinalHeartbeatOwed(schedule, now)) {
    return true;
  }
  if (schedule.maxRuns == null) {
    return false;
  }
  return countCompletedRuns(schedule) >= schedule.maxRuns;
}

/** A schedule that runs once and whose time came before it expired. */
function isOneTimeRunDue(schedule: StoredSchedule, now: Date): boolean {
  if (schedule.status !== "active" || schedule.maxRuns !== 1 || !schedule.nextRunAt) return false;
  const dueAt = new Date(schedule.nextRunAt).getTime();
  if (schedule.expiresAt && new Date(schedule.expiresAt).getTime() <= dueAt) return false;
  return dueAt <= now.getTime();
}

function requireSchedule(schedule: StoredSchedule | null, id: string): StoredSchedule {
  if (!schedule) {
    throw new ScheduleNotFoundError(id);
  }
  return schedule;
}

function completeSchedule(schedule: StoredSchedule, now: Date): StoredSchedule {
  return {
    ...schedule,
    status: "completed",
    nextRunAt: null,
    pausedAt: null,
    updatedAt: now.toISOString(),
  };
}

function mergeScheduleCadenceTimezone(
  current: StoredSchedule["cadence"],
  next: StoredSchedule["cadence"],
): StoredSchedule["cadence"] {
  if (
    current.type === "cron" &&
    next.type === "cron" &&
    next.timezone === undefined &&
    current.timezone !== undefined
  ) {
    return {
      ...next,
      timezone: current.timezone,
    };
  }
  return next;
}

// A repeated create that omits Archive on finish keeps the value saved on the
// schedule, so re-registering it does not undo a choice made in the app.
function mergeArchiveOnFinish(current: ScheduleTarget, next: ScheduleTarget): ScheduleTarget {
  if (
    current.type === "new-agent" &&
    next.type === "new-agent" &&
    next.config.archiveOnFinish === undefined &&
    current.config.archiveOnFinish !== undefined
  ) {
    return {
      ...next,
      config: { ...next.config, archiveOnFinish: current.config.archiveOnFinish },
    };
  }
  return next;
}

function buildRunOutput(params: {
  output: string | null;
  timelineText: string;
  finalText: string;
}): string | null {
  if (params.output && params.output.trim().length > 0) {
    return params.output;
  }
  if (params.finalText.trim().length > 0) {
    return params.finalText.trim();
  }
  if (params.timelineText.trim().length > 0) {
    return params.timelineText.trim();
  }
  return null;
}

type ScheduleAgentManager = Pick<
  AgentRunController,
  | "getAgent"
  | "reloadAgentSession"
  | "reloadStalePluginSession"
  | "tryRunOutOfBand"
  | "hasInFlightRun"
  | "replaceAgentRun"
  | "steerOrReplaceActiveTurn"
  | "streamAgent"
> &
  AgentLoaderManager &
  Pick<
    AgentManager,
    | "canSteer"
    | "runAgent"
    | "waitForAgentEvent"
    | "setDaemonBackgroundWork"
    | "removeDaemonBackgroundWork"
    | "supersedePendingResume"
  >;

interface ScheduleWorkspaceCreateInput {
  cwd: string;
  firstAgentContext: FirstAgentContext;
  caller?: DaemonCaller;
}

import type { Logger } from "pino";

function defaultScheduleCaller(scheduleId: string): DaemonCaller {
  return { account: SCHEDULE_PLUGIN_ACCOUNT, origin: { scheduleId } };
}
export interface ScheduleServiceOptions {
  paseoHome: string;
  logger: Logger;
  agentManager: ScheduleAgentManager;
  agentStorage: AgentStorage;
  createAgent: BoundCreateAgentCommand;
  createDirectoryWorkspace: (
    input: ScheduleWorkspaceCreateInput,
  ) => Promise<PersistedWorkspaceRecord>;
  createPaseoWorktreeWorkspace: (
    input: ScheduleWorkspaceCreateInput,
  ) => Promise<CreatePaseoWorktreeWorkflowResult>;
  archiveWorkspace: (workspaceId: string) => Promise<void>;
  now?: () => Date;
  runner?: ScheduleRunner;
}

/** Null when the agent was busy and nothing was sent. */
type ScheduleRunner = (
  schedule: StoredSchedule,
  runId: string,
) => Promise<ScheduleExecutionResult | null>;

function createDispatchReadiness() {
  let resolve!: () => void;
  const promise = new Promise<void>((ready) => {
    resolve = ready;
  });
  return { promise, resolve };
}

export class ScheduleService {
  private readonly store: ScheduleStore;
  private readonly logger: Logger;
  private readonly agentManager: ScheduleAgentManager;
  private readonly agentStorage: AgentStorage;
  private readonly createAgent: BoundCreateAgentCommand;
  private readonly createDirectoryWorkspace: (
    input: ScheduleWorkspaceCreateInput,
  ) => Promise<PersistedWorkspaceRecord>;
  private readonly createPaseoWorktreeWorkspace: (
    input: ScheduleWorkspaceCreateInput,
  ) => Promise<CreatePaseoWorktreeWorkflowResult>;
  private readonly archiveWorkspace: (workspaceId: string) => Promise<void>;
  private readonly now: () => Date;
  private readonly runner: ScheduleRunner;
  private readonly runningScheduleIds = new Set<string>();
  /** Fork (docs/pause.md): one-time runs that fell due while their chat was paused. */
  private readonly owedRuns = new Set<string>();
  private readonly heartbeatStops = new Map<string, () => Promise<void>>();
  private readonly liveHeartbeatListeners = new Set<() => void>();
  /** Due heartbeats that wait for a running turn, and when that turn may be offered them again. */
  private readonly waitingForTurn = new Map<string, number>();
  private recovering = false;
  private recovery: Promise<void> | null = null;
  private dispatchReady: ReturnType<typeof createDispatchReadiness> | null =
    createDispatchReadiness();
  private tickTimer: ReturnType<typeof setInterval> | null = null;

  constructor(options: ScheduleServiceOptions) {
    this.logger = options.logger.child({ module: "schedule-service" });
    this.agentManager = options.agentManager;
    this.store = new ScheduleStore(
      join(options.paseoHome, "schedules"),
      this.logger,
      (schedule, change) => this.handleStoreChange(schedule, change),
    );
    this.agentStorage = options.agentStorage;
    this.createAgent = options.createAgent;
    this.createDirectoryWorkspace = options.createDirectoryWorkspace;
    this.createPaseoWorktreeWorkspace = options.createPaseoWorktreeWorkspace;
    this.archiveWorkspace = options.archiveWorkspace;
    this.now = options.now ?? (() => new Date());
    this.runner = options.runner ?? ((schedule, runId) => this.executeSchedule(schedule, runId));
  }

  recover(): Promise<void> {
    const ready = (this.dispatchReady ??= createDispatchReadiness());
    return (this.recovery ??= this.recoverSchedules().catch((error) => {
      if (this.dispatchReady === ready) {
        this.recovery = null;
        this.dispatchReady = null;
        ready.resolve();
      }
      throw error;
    }));
  }

  private async recoverSchedules(): Promise<void> {
    this.recovering = true;
    try {
      await this.recoverInterruptedRuns();
      await this.sweepOrphanedSchedules();
    } finally {
      this.recovering = false;
    }
    for (const schedule of await this.store.list()) {
      this.syncHeartbeat(schedule, "write");
    }
  }

  async start(): Promise<void> {
    const recovery = this.recover();
    await recovery;
    if (this.tickTimer || this.recovery !== recovery) {
      return;
    }
    const timer = setInterval(() => {
      void this.tick().catch((error) => {
        this.logger.error({ err: error }, "Failed to process schedule tick");
      });
    }, SCHEDULE_TICK_INTERVAL_MS);
    (timer as unknown as { unref?: () => void }).unref?.();
    this.tickTimer = timer;
    this.dispatchReady?.resolve();
  }

  async stop(): Promise<void> {
    this.recovery = null;
    this.dispatchReady?.resolve();
    this.dispatchReady = null;
    if (this.tickTimer) {
      clearInterval(this.tickTimer);
      this.tickTimer = null;
    }
  }

  async create(input: CreateScheduleInput): Promise<StoredSchedule> {
    const prompt = normalizePrompt(input.prompt);
    validateScheduleCadence(input.cadence);
    return this.createScheduleRecord(input, {
      name: trimOptionalName(input.name),
      prompt,
      target: input.target,
    });
  }

  private async createScheduleRecord(
    input: CreateScheduleInput,
    fields: { name: string | null; prompt: string; target: ScheduleTarget },
  ): Promise<StoredSchedule> {
    return this.store.create(this.buildScheduleRecord(input, fields));
  }

  private buildScheduleRecord(
    input: CreateScheduleInput,
    fields: { name: string | null; prompt: string; target: ScheduleTarget },
  ): Omit<StoredSchedule, "id"> {
    const now = this.now();
    const runOnCreate = input.runOnCreate ?? input.cadence.type === "every";
    const nextRunAt = runOnCreate ? now : computeNextRunAt(input.cadence, now);
    return {
      name: fields.name,
      prompt: fields.prompt,
      cadence: input.cadence,
      target: fields.target,
      status: "active",
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      nextRunAt: nextRunAt.toISOString(),
      lastRunAt: null,
      pausedAt: null,
      expiresAt: input.expiresAt ?? null,
      maxRuns: normalizeMaxRuns(input.maxRuns),
      runs: [],
    };
  }

  // Idempotent create for the MCP write path: repeating a create with the same
  // name and target (e.g. babysit-pr re-registering its heartbeat) refreshes the
  // existing non-completed schedule in place instead of minting a duplicate.
  async createOrReplace(input: CreateScheduleInput): Promise<StoredSchedule> {
    const name = trimOptionalName(input.name);
    const prompt = normalizePrompt(input.prompt);
    validateScheduleCadence(input.cadence);
    if (name === null) {
      return this.createScheduleRecord(input, { name, prompt, target: input.target });
    }

    const inputTarget = input.target;
    return this.store.upsertByNameAndTarget(name, inputTarget, {
      create: async () => {
        return this.buildScheduleRecord(input, { name, prompt, target: inputTarget });
      },
      update: async (current) => {
        const now = this.now();
        const cadence = mergeScheduleCadenceTimezone(current.cadence, input.cadence);
        const runOnCreate = input.runOnCreate ?? cadence.type === "every";
        const nextRunAt = runOnCreate ? now : computeNextRunAt(cadence, now);
        return {
          ...current,
          name,
          prompt,
          cadence,
          target: mergeArchiveOnFinish(current.target, inputTarget),
          status: "active",
          pausedAt: null,
          nextRunAt: nextRunAt.toISOString(),
          expiresAt: input.expiresAt ?? null,
          maxRuns: normalizeMaxRuns(input.maxRuns),
          updatedAt: now.toISOString(),
        };
      },
    });
  }

  async list(): Promise<StoredSchedule[]> {
    return this.store.list();
  }

  async listLiveAgentHeartbeats(): Promise<ScheduleSummary[]> {
    return this.store.listLiveAgentHeartbeats();
  }

  /** Fires whenever an agent-targeted schedule is written or deleted (never for `new-agent` schedules). */
  onLiveHeartbeatsChanged(listener: () => void): () => void {
    this.liveHeartbeatListeners.add(listener);
    return () => {
      this.liveHeartbeatListeners.delete(listener);
    };
  }

  private handleStoreChange(schedule: StoredSchedule, change: "write" | "delete"): void {
    this.syncHeartbeat(schedule, change);
    if (change === "delete" || schedule.status !== "active") {
      this.waitingForTurn.delete(schedule.id);
    }
    if (schedule.target.type !== "agent") return;
    for (const listener of Array.from(this.liveHeartbeatListeners)) {
      listener();
    }
  }

  async inspect(id: string): Promise<StoredSchedule> {
    const schedule = await this.store.get(id);
    return requireSchedule(schedule, id);
  }

  async logs(id: string): Promise<ScheduleRun[]> {
    const schedule = await this.inspect(id);
    return [...schedule.runs].sort((left, right) => left.startedAt.localeCompare(right.startedAt));
  }

  async pause(id: string): Promise<StoredSchedule> {
    const paused = await this.store.update(id, (schedule) => {
      if (schedule.status === "completed") {
        throw new ScheduleStateConflictError(`Schedule ${id} is already completed`);
      }
      if (schedule.status === "paused") {
        return schedule;
      }
      const now = this.now();
      return {
        ...schedule,
        status: "paused" as const,
        nextRunAt: null,
        pausedAt: now.toISOString(),
        updatedAt: now.toISOString(),
      };
    });
    return requireSchedule(paused, id);
  }

  async resume(id: string): Promise<StoredSchedule> {
    const resumed = await this.store.update(id, (schedule) => {
      if (schedule.status === "completed") {
        throw new ScheduleStateConflictError(`Schedule ${id} is already completed`);
      }
      if (schedule.status === "active") {
        return schedule;
      }
      const now = this.now();
      return {
        ...schedule,
        status: "active" as const,
        pausedAt: null,
        nextRunAt: computeNextRunAt(schedule.cadence, now).toISOString(),
        updatedAt: now.toISOString(),
      };
    });
    return requireSchedule(resumed, id);
  }

  async update(input: UpdateScheduleInput): Promise<StoredSchedule> {
    const next = await this.store.update(input.id, async (schedule) => {
      const now = this.now();
      let updated: StoredSchedule = schedule;

      if (input.prompt !== undefined) {
        updated = { ...updated, prompt: normalizePrompt(input.prompt) };
      }

      if (input.name !== undefined) {
        updated = { ...updated, name: trimOptionalName(input.name) };
      }

      if (input.cadence !== undefined) {
        const cadence = mergeScheduleCadenceTimezone(updated.cadence, input.cadence);
        validateScheduleCadence(cadence);
        const nextRunAt =
          updated.status === "active" ? computeNextRunAt(cadence, now).toISOString() : null;
        updated = { ...updated, cadence, nextRunAt };
      }

      if (input.newAgentConfig !== undefined) {
        if (updated.target.type !== "new-agent") {
          throw new Error("new-agent config updates are only valid for new-agent target schedules");
        }
        const patchedTarget = applyNewAgentConfig(updated.target, input.newAgentConfig);
        updated = {
          ...updated,
          target: patchedTarget,
        };
      }

      if (input.maxRuns !== undefined) {
        updated = { ...updated, maxRuns: normalizeMaxRuns(input.maxRuns) };
      }

      if (input.expiresAt !== undefined) {
        updated = { ...updated, expiresAt: input.expiresAt };
      }

      return { ...updated, updatedAt: now.toISOString() };
    });
    return requireSchedule(next, input.id);
  }

  async delete(id: string): Promise<void> {
    await this.store.delete(id);
  }

  private syncHeartbeat(schedule: StoredSchedule, change: "write" | "delete"): void {
    if (schedule.target.type !== "agent") {
      return;
    }
    const { agentId } = schedule.target;
    const { id, name, createdAt, nextRunAt } = schedule;
    if (change === "delete" || schedule.status !== "active") {
      this.heartbeatStops.delete(id);
      this.agentManager.removeDaemonBackgroundWork({ agentId, namespace: "heartbeat", id });
      return;
    }
    if (this.recovering) {
      return;
    }
    let stop = this.heartbeatStops.get(id);
    if (!stop) {
      const stopHeartbeat = () =>
        this.store.delete(id, (current) => {
          // A queued Stop can reach the store after a pause and resume replaced its row.
          if (
            current?.status !== "active" ||
            current.target.type !== "agent" ||
            current.target.agentId !== agentId ||
            this.heartbeatStops.get(id) !== stopHeartbeat
          ) {
            throw new ScheduleStateConflictError("Background work is no longer available to stop");
          }
        });
      this.heartbeatStops.set(id, stopHeartbeat);
      stop = stopHeartbeat;
    }
    this.agentManager.setDaemonBackgroundWork({
      agentId,
      namespace: "heartbeat",
      id,
      kind: "heartbeat",
      countsAsRunning: false,
      description: name,
      startedAt: createdAt,
      ...(nextRunAt ? { nextRunAt } : {}),
      stop,
    });
  }

  async completeForAgent(agentId: string): Promise<number> {
    const now = this.now();
    const schedules = await this.store.list();
    const matches = schedules.filter(
      (schedule) =>
        schedule.target.type === "agent" &&
        schedule.target.agentId === agentId &&
        schedule.status !== "completed",
    );
    const results = await Promise.allSettled(
      matches.map((schedule) => this.completeScheduleForAgent(schedule.id, agentId, now)),
    );
    let completed = 0;
    for (const [index, result] of results.entries()) {
      if (result.status === "fulfilled" && result.value) {
        completed += 1;
      } else if (result.status === "rejected") {
        this.logger.warn(
          {
            err: result.reason,
            scheduleId: matches[index].id,
            agentId,
          },
          "Failed to complete schedule for archived agent; continuing",
        );
      }
    }
    return completed;
  }

  private async completeScheduleForAgent(
    scheduleId: string,
    agentId: string,
    now: Date,
  ): Promise<boolean> {
    let completed = false;
    const updated = await this.store.update(scheduleId, (schedule) => {
      if (
        schedule.target.type !== "agent" ||
        schedule.target.agentId !== agentId ||
        schedule.status === "completed"
      ) {
        return schedule;
      }
      completed = true;
      return this.completeForGoneAgent(schedule, agentId, now);
    });
    requireSchedule(updated, scheduleId);
    return completed;
  }

  /** Ends a heartbeat whose agent is gone. A run that was due leaves a failed run behind. */
  private completeForGoneAgent(
    schedule: StoredSchedule,
    agentId: string,
    now: Date,
  ): StoredSchedule {
    const completed = completeSchedule(schedule, now);
    const { nextRunAt } = schedule;
    if (!nextRunAt || new Date(nextRunAt).getTime() > now.getTime()) return completed;
    const missedRun = this.failUnsentRun(schedule.id, agentId, {
      id: randomUUID(),
      scheduledFor: nextRunAt,
      startedAt: now.toISOString(),
      endedAt: now.toISOString(),
      status: "failed",
      agentId: null,
      output: null,
      error: null,
    });
    return { ...completed, runs: [...schedule.runs, missedRun] };
  }

  private failUnsentRun(scheduleId: string, agentId: string, run: ScheduleRun): ScheduleRun {
    const error = `Agent ${agentId} was archived or deleted before the run was sent`;
    this.warnOfFailedRun(scheduleId, run.id, error);
    return { ...run, status: "failed", endedAt: this.now().toISOString(), error };
  }

  private warnOfFailedRun(scheduleId: string, runId: string, reason: string | null): void {
    this.logger.warn({ scheduleId, runId, reason }, "Scheduled run failed");
  }

  async runOnce(id: string): Promise<StoredSchedule> {
    const ready = this.dispatchReady;
    await ready?.promise;
    if (!this.tickTimer || this.dispatchReady !== ready) {
      throw new Error("Schedule service stopped before dispatch");
    }
    const schedule = await this.inspect(id);
    if (schedule.status === "completed") {
      throw new ScheduleStateConflictError(`Schedule ${id} is already completed`);
    }
    if (this.runningScheduleIds.has(id)) {
      throw new ScheduleStateConflictError(`Schedule ${id} is already running`);
    }
    await this.runSchedule(schedule, this.now(), { manual: true });
    const afterRun = await this.inspect(id);
    // An agent that did not take the prompt leaves no run behind.
    if (afterRun.runs.length === schedule.runs.length) {
      throw new ScheduleStateConflictError(
        `Schedule ${id} was not run: its agent is working and takes no message until it is done`,
      );
    }
    return afterRun;
  }

  async tick(): Promise<void> {
    const now = this.now();
    const schedules = await this.store.listActive();
    for (const schedule of schedules) {
      if (schedule.status !== "active" || !schedule.nextRunAt) {
        continue;
      }
      if (this.runningScheduleIds.has(schedule.id)) {
        continue;
      }
      const isDue = new Date(schedule.nextRunAt).getTime() <= now.getTime();
      if (!isDue) this.owedRuns.delete(schedule.id);
      if (!this.owedRuns.has(schedule.id) && shouldCompleteSchedule(schedule, now)) {
        await this.completeScheduleIfDue(schedule.id, now);
        continue;
      }
      if (!isDue || (await this.waitsOutPause(schedule, now))) {
        continue;
      }
      const owed = this.owedRuns.delete(schedule.id);
      await this.runSchedule(schedule, now, { owed });
    }
  }

  private async isTargetPaused(schedule: StoredSchedule): Promise<boolean> {
    if (schedule.target.type !== "agent") return false;
    const { agentId } = schedule.target;
    const chat = this.agentManager.getAgent(agentId) ?? (await this.agentStorage.get(agentId));
    return Boolean(chat?.pausedAt);
  }

  /**
   * Fork (docs/pause.md): a due run of a paused chat. A one-time run waits and is owed after
   * Resume; any other is skipped without a trace, and the next one is planned.
   */
  private async waitsOutPause(schedule: StoredSchedule, now: Date): Promise<boolean> {
    if (schedule.target.type !== "agent") return false;
    if (!(await this.isTargetPaused(schedule))) {
      // The message that ended the pause may still have its turn running.
      return (
        this.owedRuns.has(schedule.id) && this.agentManager.hasInFlightRun(schedule.target.agentId)
      );
    }
    if (schedule.maxRuns === 1) {
      this.owedRuns.add(schedule.id);
      return true;
    }
    await this.store.update(schedule.id, (current) =>
      current.status === "active" && current.nextRunAt === schedule.nextRunAt
        ? {
            ...current,
            nextRunAt: nextRunAfterSlot(current, undefined, now),
            updatedAt: now.toISOString(),
          }
        : current,
    );
    return true;
  }

  private async completeScheduleIfDue(scheduleId: string, now: Date): Promise<void> {
    await this.store.update(scheduleId, (schedule) => {
      if (
        schedule.status !== "active" ||
        !schedule.nextRunAt ||
        !shouldCompleteSchedule(schedule, now)
      ) {
        return schedule;
      }
      return completeSchedule(schedule, now);
    });
  }

  private async recoverInterruptedRuns(): Promise<void> {
    const schedules = await this.store.list();
    const now = this.now();
    await Promise.all(
      schedules.map((schedule) => this.recoverInterruptedSchedule(schedule.id, now)),
    );
  }

  private async recoverInterruptedSchedule(scheduleId: string, now: Date): Promise<void> {
    const interruptedWorkspaces: Array<{
      workspaceId: string;
      agentId: string | null;
      runId: string;
    }> = [];
    await this.store.update(scheduleId, async (current) => {
      if (isOneTimeRunDue(current, now) && (await this.isTargetPaused(current))) {
        this.owedRuns.add(scheduleId);
        return current;
      }
      let updated = { ...current };
      let dirty = false;

      const runningIndex = updated.runs.findIndex((run) => run.status === "running");
      if (runningIndex !== -1) {
        const runs = [...updated.runs];
        const runningRun = runs[runningIndex];
        if (
          updated.target.type === "new-agent" &&
          runningRun.workspaceId &&
          shouldArchiveScheduleRunWorkspace({
            agentId: runningRun.agentId,
            archiveOnFinish: updated.target.config.archiveOnFinish,
          })
        ) {
          interruptedWorkspaces.push({
            workspaceId: runningRun.workspaceId,
            agentId: runningRun.agentId,
            runId: runningRun.id,
          });
        }
        if (runningRun.agentId === null && isLastHeartbeatClaimed(updated)) {
          runs.splice(runningIndex, 1);
          updated = { ...updated, runs, nextRunAt: runningRun.scheduledFor };
        } else {
          runs[runningIndex] = {
            ...runningRun,
            status: "failed",
            endedAt: now.toISOString(),
            error: "Daemon restarted before the scheduled run completed",
          };
          updated = { ...updated, runs };
        }
        dirty = true;
      }

      if ((updated.status === "active" || runningIndex !== -1) && endsAtRestart(updated, now)) {
        return completeSchedule(updated, now);
      }

      if (updated.status === "active" && !isFinalHeartbeatOwed(updated, now)) {
        const nextRunAt = nextRunAfterSlot(updated, updated.runs.at(-1)?.scheduledFor, now);
        if (nextRunAt && nextRunAt !== updated.nextRunAt) {
          updated.nextRunAt = nextRunAt;
          dirty = true;
        }
      }

      if (dirty) {
        return { ...updated, updatedAt: now.toISOString() };
      }
      return current;
    });
    const interruptedWorkspace = interruptedWorkspaces[0];
    if (!interruptedWorkspace) {
      return;
    }
    try {
      await this.archiveWorkspace(interruptedWorkspace.workspaceId);
    } catch (error) {
      this.logger.warn(
        {
          err: error,
          agentId: interruptedWorkspace.agentId,
          workspaceId: interruptedWorkspace.workspaceId,
          scheduleId,
          runId: interruptedWorkspace.runId,
        },
        "Failed to archive interrupted scheduled workspace after daemon restart",
      );
    }
  }

  // Orphaned agent-target schedules (agent deleted while the daemon was down, or
  // archived before completeForAgent existed) can never fire successfully. Complete
  // them on startup so they stop ticking and surface as ended in the UI.
  private async sweepOrphanedSchedules(): Promise<void> {
    const now = this.now();
    const schedules = await this.store.list();
    await Promise.all(schedules.map((schedule) => this.sweepOrphanedSchedule(schedule.id, now)));
  }

  private async sweepOrphanedSchedule(scheduleId: string, now: Date): Promise<void> {
    await this.store.update(scheduleId, async (schedule) => {
      if (schedule.target.type !== "agent" || schedule.status === "completed") {
        return schedule;
      }
      const record = await this.agentStorage.get(schedule.target.agentId);
      if (record && !record.archivedAt) {
        return schedule;
      }
      return this.completeForGoneAgent(schedule, schedule.target.agentId, now);
    });
  }

  /**
   * A due heartbeat never cuts a running turn short. The last one goes into the turn when the
   * provider takes messages there. Any other keeps its slot until the turn ends, so ticks that
   * pass meanwhile arrive as one.
   */
  private waitsForTurn(schedule: StoredSchedule, now: Date): boolean {
    if (schedule.target.type !== "agent") return false;
    const { agentId } = schedule.target;
    if (!this.agentManager.hasInFlightRun(agentId)) return false;
    const offerAgainAt = this.waitingForTurn.get(schedule.id);
    if (
      isFinalRun(schedule, now) &&
      this.agentManager.canSteer(agentId) &&
      now.getTime() >= (offerAgainAt ?? 0)
    ) {
      return false;
    }
    if (offerAgainAt === undefined) this.holdForTurn(schedule.id, agentId, 0);
    return true;
  }

  private holdForTurn(scheduleId: string, agentId: string, offerAgainAt: number): void {
    if (!this.waitingForTurn.has(scheduleId)) {
      this.logger.info({ scheduleId, agentId }, "Heartbeat waits for the running turn");
    }
    this.waitingForTurn.set(scheduleId, offerAgainAt);
  }

  private async runSchedule(
    schedule: StoredSchedule,
    now: Date,
    options?: { manual?: boolean; owed?: boolean },
  ): Promise<void> {
    const manual = options?.manual === true;
    if (!manual && this.waitsForTurn(schedule, now)) return;
    // Reserve before store I/O; persisted history cannot prove a run is still alive.
    this.runningScheduleIds.add(schedule.id);
    try {
      let runId: string;
      let scheduleWithRun: StoredSchedule;
      if (manual) {
        runId = randomUUID();
        const runningRun: ScheduleRun = {
          id: runId,
          scheduledFor: now.toISOString(),
          startedAt: now.toISOString(),
          endedAt: null,
          status: "running",
          agentId: null,
          output: null,
          error: null,
        };
        scheduleWithRun = await this.appendRunningRun(schedule.id, runningRun);
      } else {
        const claimed = await this.claimDueRun(schedule.id, now, options?.owed === true);
        if (!claimed) {
          return;
        }
        ({ schedule: scheduleWithRun, runId } = claimed);
      }

      try {
        const result = await this.runner(scheduleWithRun, runId);
        if (!result) {
          if (manual) await this.removeRun(schedule.id, runId);
          else await this.returnSlot(scheduleWithRun, runId);
          return;
        }
        this.waitingForTurn.delete(schedule.id);
        await this.finishRun({
          scheduleId: schedule.id,
          runId,
          status: "succeeded",
          agentId: result.agentId,
          output: result.output,
          error: null,
          targetGone: false,
          manual,
        });
      } catch (error) {
        if (error instanceof AgentPausedError && !manual) {
          await this.releaseRun(schedule.id, runId);
          return;
        }
        await this.finishRun({
          scheduleId: schedule.id,
          runId,
          status: "failed",
          agentId: null,
          output: null,
          error: error instanceof Error ? error.message : String(error),
          targetGone: error instanceof ScheduleTargetGoneError,
          manual,
        });
      }
    } finally {
      this.runningScheduleIds.delete(schedule.id);
    }
  }

  /**
   * Fork (docs/pause.md): the chat was paused between the claim and the start, so the run never
   * happened. A one-time run gets its slot back, and the next tick finds it owed.
   */
  private async releaseRun(scheduleId: string, runId: string): Promise<void> {
    await this.store.update(scheduleId, (schedule) => {
      const run = schedule.runs.find((entry) => entry.id === runId);
      if (!run) return schedule;
      const now = this.now();
      let { nextRunAt } = schedule;
      if (schedule.status === "active") {
        nextRunAt =
          schedule.maxRuns === 1
            ? run.scheduledFor
            : nextRunAfterSlot(schedule, run.scheduledFor, now);
      }
      return {
        ...schedule,
        nextRunAt,
        updatedAt: now.toISOString(),
        runs: schedule.runs.filter((entry) => entry.id !== runId),
      };
    });
  }

  private async claimDueRun(
    scheduleId: string,
    now: Date,
    owed: boolean,
  ): Promise<{ schedule: StoredSchedule; runId: string } | null> {
    let claimed: { schedule: StoredSchedule; runId: string } | null = null;
    await this.store.update(scheduleId, (schedule) => {
      if (
        schedule.status !== "active" ||
        !schedule.nextRunAt ||
        (!owed && shouldCompleteSchedule(schedule, now)) ||
        new Date(schedule.nextRunAt).getTime() > now.getTime()
      ) {
        return schedule;
      }

      const scheduledFor = schedule.nextRunAt;
      const nextRunAt = isFinalRun(schedule, now)
        ? null
        : advanceNextRunAtPast(
            schedule.cadence,
            computeNextRunAt(schedule.cadence, new Date(scheduledFor)),
            now,
          ).toISOString();

      // Claim the due slot and advance its cursor in the same serialized update.
      // A tick can hold a stale list while another tick finishes this schedule.
      const runId = randomUUID();
      const runningRun: ScheduleRun = {
        id: runId,
        scheduledFor,
        startedAt: now.toISOString(),
        endedAt: null,
        status: "running",
        agentId: null,
        output: null,
        error: null,
      };
      const updated: StoredSchedule = {
        ...schedule,
        nextRunAt,
        updatedAt: now.toISOString(),
        runs: [...schedule.runs, runningRun],
      };
      claimed = { schedule: updated, runId };
      return updated;
    });
    return claimed;
  }

  private async removeRun(scheduleId: string, runId: string): Promise<void> {
    await this.store.update(scheduleId, (schedule) => ({
      ...schedule,
      updatedAt: this.now().toISOString(),
      runs: schedule.runs.filter((entry) => entry.id !== runId),
    }));
  }

  /** The run was claimed and not sent, so it never happened: its slot is due again. */
  private async returnSlot(claimed: StoredSchedule, runId: string): Promise<void> {
    const { target } = claimed;
    if (target.type !== "agent") return;
    const offerAgainAt = this.now().getTime() + STEER_RETRY_MS;
    this.holdForTurn(claimed.id, target.agentId, offerAgainAt);
    await this.store.update(claimed.id, (schedule) => {
      const run = schedule.runs.find((entry) => entry.id === runId);
      if (schedule.status === "completed") {
        // The agent went away while the prompt was on offer, so there is no slot to go back to.
        const runs = schedule.runs.map((entry) =>
          entry.id === runId ? this.failUnsentRun(claimed.id, target.agentId, entry) : entry,
        );
        return { ...schedule, updatedAt: this.now().toISOString(), runs };
      }
      const isUntouched = schedule.status === "active" && schedule.nextRunAt === claimed.nextRunAt;
      return {
        ...schedule,
        ...(run && isUntouched ? { nextRunAt: run.scheduledFor } : {}),
        updatedAt: this.now().toISOString(),
        runs: schedule.runs.filter((entry) => entry.id !== runId),
      };
    });
  }

  private async appendRunningRun(
    scheduleId: string,
    runningRun: ScheduleRun,
  ): Promise<StoredSchedule> {
    const updated = await this.store.update(scheduleId, (schedule) => ({
      ...schedule,
      updatedAt: runningRun.startedAt,
      runs: [...schedule.runs, runningRun],
    }));
    return requireSchedule(updated, scheduleId);
  }

  private async finishRun(params: {
    scheduleId: string;
    runId: string;
    status: "succeeded" | "failed";
    agentId: string | null;
    output: string | null;
    error: string | null;
    targetGone: boolean;
    manual: boolean;
  }): Promise<void> {
    if (params.status === "failed") {
      this.warnOfFailedRun(params.scheduleId, params.runId, params.error);
    }
    // A Stop can delete the schedule while its already launched turn is still running.
    await this.store.update(params.scheduleId, (schedule) => {
      const now = this.now();
      const completedRuns = schedule.runs.map((run) =>
        run.id === params.runId
          ? {
              ...run,
              status: params.status,
              endedAt: now.toISOString(),
              agentId: params.agentId ?? run.agentId,
              output: params.output,
              error: params.error,
            }
          : run,
      );
      let updated: StoredSchedule = {
        ...schedule,
        runs: completedRuns,
        lastRunAt: now.toISOString(),
        updatedAt: now.toISOString(),
      };

      if (params.targetGone) {
        // The target is permanently gone; retrying only burns the schedule down to
        // its expiry, so complete it now regardless of manual/scheduled origin.
        updated = completeSchedule(updated, now);
      } else if (updated.status === "completed") {
        // Completed concurrently (e.g. the target agent was archived mid-run);
        // record the run outcome but leave the schedule terminal — don't advance.
      } else if (params.manual) {
        // Manual one-shot runs do not advance the cadence or recompute completion.
      } else if (shouldCompleteSchedule(updated, now)) {
        updated = completeSchedule(updated, now);
      } else if (updated.status === "paused") {
        updated = {
          ...updated,
          nextRunAt: null,
        };
      } else {
        // Every runner invocation has a recorded run with this id.
        const finishedRun = completedRuns.find((run) => run.id === params.runId)!;
        updated = {
          ...updated,
          nextRunAt: nextRunAfterSlot(updated, finishedRun.scheduledFor, now),
        };
      }

      return updated;
    });
  }

  private async recordRunWorkspace(params: {
    scheduleId: string;
    runId: string;
    workspaceId: string;
    agentId: string | null;
  }): Promise<void> {
    const updatedSchedule = await this.store.update(params.scheduleId, (schedule) => ({
      ...schedule,
      updatedAt: this.now().toISOString(),
      runs: schedule.runs.map((run) =>
        run.id === params.runId && run.status === "running"
          ? {
              ...run,
              workspaceId: params.workspaceId,
              agentId: params.agentId,
            }
          : run,
      ),
    }));
    requireSchedule(updatedSchedule, params.scheduleId);
  }

  /** Says that the agent has the prompt, so a restart does not send it again. */
  private async recordRunSent(scheduleId: string, runId: string, agentId: string): Promise<void> {
    await this.store.update(scheduleId, (schedule) => ({
      ...schedule,
      updatedAt: this.now().toISOString(),
      runs: schedule.runs.map((run) => (run.id === runId ? { ...run, agentId } : run)),
    }));
  }

  /**
   * `busy`: the agent works, and neither its turn nor a new one took the prompt. Any other error is
   * thrown: after a lost answer the agent may have the prompt, so asking again could repeat it.
   */
  private async sendToAgent(
    agentId: string,
    prompt: string,
    caller: DaemonCaller,
  ): Promise<"steered" | "started" | "busy"> {
    let result: PromptDispatchResult;
    try {
      result = await startAgentRun(this.agentManager, agentId, prompt, this.logger, {
        replaceRunning: false,
        activeTurnBehavior: "steer",
        caller,
      });
    } catch (error) {
      if (error instanceof AgentTurnBusyError || error instanceof AgentTurnChangedError) {
        return "busy";
      }
      throw error;
    }
    void takeOverOnceAccepted({
      prompt,
      result,
      takeOver: () => this.agentManager.supersedePendingResume(agentId),
    });
    if (result.disposition !== "turn_started") return "steered";
    await result.started;
    return "started";
  }

  private async waitForHeartbeatTurn(agentId: string): Promise<ScheduleExecutionResult> {
    const waitResult = await this.agentManager.waitForAgentEvent(agentId, { waitForActive: true });
    if (waitResult.permission) {
      throw new Error(`Scheduled agent ${agentId} is waiting for permission`);
    }
    if (waitResult.status === "error") {
      throw new Error(waitResult.lastMessage ?? `Scheduled agent ${agentId} failed`);
    }
    return {
      agentId,
      output: buildRunOutput({
        output: null,
        timelineText: "",
        finalText: waitResult.lastMessage ?? "",
      }),
    };
  }

  private async executeSchedule(
    schedule: StoredSchedule,
    runId: string,
  ): Promise<ScheduleExecutionResult | null> {
    if (schedule.target.type === "agent") {
      const wrappedPrompt = formatSystemNotificationPrompt(buildScheduleFireBody(schedule, runId));
      const record = await this.agentStorage.get(schedule.target.agentId);
      if (!record) {
        throw new ScheduleTargetGoneError(`Agent ${schedule.target.agentId} no longer exists`);
      }
      if (record.archivedAt) {
        throw new ScheduleTargetGoneError(`Agent ${schedule.target.agentId} is archived`);
      }

      const caller = defaultScheduleCaller(schedule.id);
      const agent = await ensureAgentLoaded(schedule.target.agentId, {
        agentManager: this.agentManager,
        agentStorage: this.agentStorage,
        caller,
        logger: this.logger,
      });
      const sent = await this.sendToAgent(agent.id, wrappedPrompt, caller);
      if (sent === "busy") return null;
      // The rest of the turn is not this run's.
      if (sent === "steered") return { agentId: agent.id, output: null };
      await this.recordRunSent(schedule.id, runId, agent.id);
      return this.waitForHeartbeatTurn(agent.id);
    }

    const config = schedule.target.type === "new-agent" ? schedule.target.config : null;
    if (!config) {
      throw new Error(`Schedule ${schedule.id} target changed during execution`);
    }
    await this.assertNewAgentCwdDirectory(config.cwd);
    const caller = defaultScheduleCaller(schedule.id);
    let workspace: PersistedWorkspaceRecord | null = null;
    let agentId: string | null = null;
    try {
      workspace = await this.createScheduleRunWorkspace(config, schedule.prompt, caller);
      await this.recordRunWorkspace({
        scheduleId: schedule.id,
        runId,
        workspaceId: workspace.workspaceId,
        agentId: null,
      });
      const runConfig = { ...config, cwd: workspace.cwd };
      const created = await this.createAgent({
        kind: "mcp",
        provider: formatScheduleProviderModel(runConfig),
        config: buildScheduleAgentConfig(runConfig),
        cwd: workspace.cwd,
        workspaceId: workspace.workspaceId,
        title: resolveScheduleAgentTitle(config, schedule.prompt),
        labels: {
          "paseo.schedule-id": schedule.id,
          "paseo.schedule-run": runId,
        },
        mode: config.modeId,
        thinking: config.thinkingOptionId,
        unattended: true,
        promptFailure: "return-error",
        subscribe: false,
        caller,
      });
      const agent = created.snapshot;
      agentId = agent.id;
      await this.recordRunWorkspace({
        scheduleId: schedule.id,
        runId,
        workspaceId: workspace.workspaceId,
        agentId,
      });
      if (created.initialPromptError) {
        throw created.initialPromptError;
      }
      const result = await this.agentManager.runAgent(agent.id, schedule.prompt, { caller });
      const waitResult = await this.agentManager.waitForAgentEvent(agent.id, {
        waitForActive: true,
      });
      if (result.canceled) {
        throw new Error(`Scheduled agent ${agent.id} was canceled`);
      }
      if (waitResult.permission) {
        throw new Error(`Scheduled agent ${agent.id} is waiting for permission`);
      }
      if (waitResult.status === "error") {
        throw new Error(waitResult.lastMessage ?? `Scheduled agent ${agent.id} failed`);
      }
      const timelineText = curateAgentActivity(result.timeline);
      return {
        agentId: agent.id,
        output: buildRunOutput({
          output: waitResult.lastMessage ?? null,
          timelineText,
          finalText: result.finalText,
        }),
      };
    } finally {
      if (
        workspace &&
        shouldArchiveScheduleRunWorkspace({ agentId, archiveOnFinish: config.archiveOnFinish })
      ) {
        try {
          await this.archiveWorkspace(workspace.workspaceId);
        } catch (error) {
          this.logger.warn(
            {
              err: error,
              agentId,
              workspaceId: workspace.workspaceId,
              scheduleId: schedule.id,
              runId,
            },
            "Failed to archive scheduled workspace after run",
          );
        }
      }
    }
  }

  private async createScheduleRunWorkspace(
    config: Extract<ScheduleTarget, { type: "new-agent" }>["config"],
    prompt: string,
    caller: DaemonCaller,
  ): Promise<PersistedWorkspaceRecord> {
    const firstAgentContext = { prompt };
    switch (config.isolation ?? "local") {
      case "local":
        return this.createDirectoryWorkspace({ cwd: config.cwd, firstAgentContext, caller });
      case "worktree":
        return (
          await this.createPaseoWorktreeWorkspace({ cwd: config.cwd, firstAgentContext, caller })
        ).workspace;
    }
  }

  private async assertNewAgentCwdDirectory(cwd: string): Promise<void> {
    try {
      const stats = await stat(cwd);
      if (!stats.isDirectory()) {
        throw new ScheduleTargetGoneError(`Working directory ${cwd} is not a directory`);
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        throw new ScheduleTargetGoneError(`Working directory ${cwd} no longer exists`);
      }
      throw error;
    }
  }
}

function buildScheduleAgentConfig(
  config: Extract<ScheduleTarget, { type: "new-agent" }>["config"],
): AgentSessionConfig {
  return {
    provider: config.provider,
    cwd: config.cwd,
    modeId: config.modeId,
    model: config.model,
    thinkingOptionId: config.thinkingOptionId,
    title: config.title,
    // COMPAT(featureValues): added in v0.15.0, remove after 2027-05-01.
    providerOptions: foldFeatureValues(config).providerOptions,
    systemPrompt: config.systemPrompt,
    mcpServers: config.mcpServers as AgentSessionConfig["mcpServers"],
  };
}

function resolveScheduleAgentTitle(
  config: Extract<ScheduleTarget, { type: "new-agent" }>["config"],
  prompt: string,
): string {
  return (
    resolveCreateAgentTitles({
      configTitle: config.title,
      initialPrompt: prompt,
    }).provisionalTitle ?? ""
  );
}

function formatScheduleProviderModel(
  config: Extract<ScheduleTarget, { type: "new-agent" }>["config"],
): string {
  return formatProviderModel(config.provider, config.model);
}
