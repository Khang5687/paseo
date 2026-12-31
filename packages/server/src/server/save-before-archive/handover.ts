import { readFile } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import type { Logger } from "pino";
import { z } from "zod";
import { getErrorMessage } from "@getpaseo/protocol/error-utils";
import { writeJsonFileAtomic } from "../atomic-file.js";
import type { HandoverCli } from "./agent-home.js";

/** How often a running handover is asked for its stage. */
const POLL_MS = 5_000;
/** How long one chat's handover may take. agent-home limits each stage; this catches a dead one. */
const HANDOVER_TIMEOUT_MS = 60 * 60_000;
/** Status reads that may fail in a row, about a minute: agent-home asks a daemon still starting. */
const MAX_STATUS_ERRORS = 12;

const HandoverRecordSchema = z.object({
  workspaceId: z.string(),
  startedAt: z.string(),
  handovers: z.array(
    z.object({
      agentId: z.string(),
      name: z.string(),
      to: z.string(),
      /** agent-home was asked to start it. Before that, its status is an older handover's. */
      started: z.boolean(),
    }),
  ),
  /** The workspace's other chats, saved before the first handover starts. */
  saved: z.array(z.string()),
  /** Set once every handover is done and the workspace waits for the chats still working in it. */
  keptReason: z.string().nullable(),
});
export type HandoverRecord = z.infer<typeof HandoverRecordSchema>;

export interface HandoverStore {
  load(): Promise<HandoverRecord[]>;
  save(records: HandoverRecord[]): Promise<void>;
}

/** The workspaces being handed over, on disk, so a restarted daemon goes on with them. */
export function createHandoverStore(filePath: string): HandoverStore {
  return {
    load: async () => {
      let text: string;
      try {
        text = await readFile(filePath, "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw error;
      }
      return z.array(HandoverRecordSchema).parse(JSON.parse(text));
    },
    save: (records) => writeJsonFileAtomic(filePath, records),
  };
}

interface HandoverRunnerDeps {
  cli: HandoverCli;
  /** Resumes the chat when it is on hold or paused; agent-home has to wake it. */
  endHold: (agentId: string) => Promise<void>;
  store: HandoverStore;
  logger: Logger;
  pollMs?: number;
  timeoutMs?: number;
}

const NEVER_BEGAN = "Paseo restarted before the handover began";

/**
 * Runs handovers one at a time through agent-home and keeps their records on disk. agent-home does
 * the work in its own process; this starts it and watches its stage.
 */
export class HandoverRunner {
  private readonly records = new Map<string, HandoverRecord>();
  private writes: Promise<void> = Promise.resolve();
  private queue: Promise<unknown> = Promise.resolve();
  private readonly pollMs: number;
  private readonly timeoutMs: number;

  constructor(private readonly deps: HandoverRunnerDeps) {
    this.pollMs = deps.pollMs ?? POLL_MS;
    this.timeoutMs = deps.timeoutMs ?? HANDOVER_TIMEOUT_MS;
  }

  async load(): Promise<HandoverRecord[]> {
    const records = await this.deps.store.load();
    for (const record of records) this.records.set(record.workspaceId, record);
    return records;
  }

  /** Writes the records down. Rejects when it cannot: an unrecorded handover would be lost. */
  put(records: readonly HandoverRecord[]): Promise<void> {
    for (const record of records) this.records.set(record.workspaceId, record);
    return this.persist();
  }

  async remove(workspaceId: string): Promise<void> {
    if (!this.records.delete(workspaceId)) return;
    await this.persist().catch((error: unknown) => {
      this.deps.logger.warn({ err: error, workspaceId }, "archive_handover.record_remove_failed");
    });
  }

  /** Hands over the record's chats in turn. Null once all are done, else why it stopped. */
  run(record: HandoverRecord, resumed: boolean): Promise<string | null> {
    const run = this.queue.then(async () => {
      // The restart may have cut off the save of the workspace's other chats.
      if (resumed && !record.handovers.some((handover) => handover.started)) return NEVER_BEGAN;
      for (const handover of record.handovers) {
        const problem = await this.handOver(record, handover, resumed);
        if (problem) return record.handovers.length > 1 ? `${handover.name}: ${problem}` : problem;
      }
      return null;
    });
    this.queue = run.catch(() => undefined);
    return run;
  }

  private async handOver(
    record: HandoverRecord,
    handover: HandoverRecord["handovers"][number],
    resumed: boolean,
  ): Promise<string | null> {
    if (!handover.started) {
      const problem = await this.begin(record, handover);
      if (problem) return problem;
    }
    const { cli, logger } = this.deps;
    const { agentId } = handover;
    const deadline = Date.now() + this.timeoutMs;
    let errors = 0;
    for (;;) {
      try {
        const status = await cli.status(agentId);
        errors = 0;
        if (status.stage === "done") return null;
        if (status.stage === "failed") return status.why || "the handover failed without a reason";
        if (status.stage === "none") return resumed ? NEVER_BEGAN : "the handover was canceled";
      } catch (error) {
        errors += 1;
        logger.warn({ err: error, agentId }, "archive_handover.status_failed");
        if (errors >= MAX_STATUS_ERRORS) return this.giveUp(agentId, getErrorMessage(error));
      }
      if (Date.now() >= deadline) {
        const minutes = Math.round(this.timeoutMs / 60_000);
        return this.giveUp(agentId, `the handover did not finish in ${minutes} minutes`);
      }
      await delay(this.pollMs, undefined, { ref: false });
    }
  }

  private async begin(
    record: HandoverRecord,
    handover: HandoverRecord["handovers"][number],
  ): Promise<string | null> {
    const { agentId, to } = handover;
    try {
      handover.started = true;
      await this.put([record]);
      await this.deps.endHold(agentId);
      const status = await this.deps.cli.start(agentId, to);
      this.deps.logger.info({ agentId, to, stage: status.stage }, "archive_handover.started");
      return status.stage === "failed" ? status.why || "the handover did not start" : null;
    } catch (error) {
      return getErrorMessage(error);
    }
  }

  /** Tells agent-home to drop it, so the taker does not go on with work this chat keeps. */
  private async giveUp(agentId: string, why: string): Promise<string> {
    try {
      await this.deps.cli.cancel(agentId);
      return `${why}, so it was canceled`;
    } catch (error) {
      this.deps.logger.warn({ err: error, agentId }, "archive_handover.cancel_failed");
      return `${why}, and it could not be canceled`;
    }
  }

  private persist(): Promise<void> {
    const write = this.writes.then(() => this.deps.store.save([...this.records.values()]));
    this.writes = write.catch(() => undefined);
    return write;
  }
}
