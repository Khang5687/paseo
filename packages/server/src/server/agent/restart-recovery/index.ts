import pLimit from "p-limit";
import type { Logger } from "pino";
import type { AgentManager, PendingResumeCancellation } from "../agent-manager.js";
import type { AgentMessageDelivery } from "../agent-messages/index.js";
import { AgentTurnBusyError, sendPromptToAgent } from "../agent-prompt.js";
import { isMidTurn, type AgentStorage, type StoredAgentRecord } from "../agent-storage.js";

const DEFAULT_CONCURRENCY = 4;
const DEFAULT_SLOT_LEASE_MS = 30_000;
/** A run that lives this long is not part of a crash loop. */
const DEFAULT_CRASH_LOOP_WINDOW_MS = 10 * 60_000;
/** The longest delay a Node timer honours. */
const MAX_TIMER_MS = 2_147_483_647;

/**
 * How a daemon run stands, saved so the next one can tell a crash from a planned stop.
 * "after-crash" also means the run is younger than the crash loop window.
 */
type DaemonRun = "stopped" | "running" | "running-after-crash";

interface Dependencies {
  storage: Pick<
    AgentStorage,
    | "get"
    | "listActive"
    | "listArchivedMidTurn"
    | "upsert"
    | "flush"
    | "clearResumeOnStartup"
    | "readDaemonRun"
    | "writeDaemonRun"
  >;
  settings(): { enabled: boolean; prompt: string };
  eligible(record: StoredAgentRecord): Promise<boolean>;
  /** Start the resume turn. Resolves without one if the agent already has a turn. */
  dispatch(agentId: string, prompt: string): Promise<unknown>;
  /** Writes a line in the chat. */
  noteStopped(agentId: string, message: string): Promise<unknown>;
  /** `agentId` is null for a failure that belongs to no agent. */
  report(agentId: string | null, error: unknown): void;
  /** How many resumes start at once. */
  concurrency?: number;
  /** How long one resume may hold the next one back. It carries on after losing its slot. */
  slotLeaseMs?: number;
  /** A second crash this soon after a start leaves every agent stopped at the next one. */
  crashLoopWindowMs?: number;
  /** This start resumes nothing, because the daemon keeps crashing. */
  reportCrashLoop?(): void;
  /** Agents a queued message was on its way to when the last run ended. */
  listMidDispatch?(): Promise<ReadonlySet<string>>;
}

// People see this in the chat and as the chat's error.
export const STOPPED_BY_RESTART_MESSAGE =
  "Stopped by a restart before it was done. Send a message to go on.";

/** A turn the shutdown cut off must not read as finished: the chat shows as failed until read. */
function markStoppedByRestart(record: StoredAgentRecord): StoredAgentRecord {
  const { stoppedByRestart: _settled, ...settled } = record;
  const stopped = { ...settled, lastError: STOPPED_BY_RESTART_MESSAGE };
  // A background agent reports to its creator, never to the user.
  if (record.background) return stopped;
  return {
    ...stopped,
    requiresAttention: true,
    attentionReason: "error",
    attentionTimestamp: new Date().toISOString(),
    awaitingAnswer: undefined,
  };
}

/** A resume an agent is waiting for, from startup until it is sent or abandoned. */
interface PendingResume {
  sent: boolean;
  settled: Promise<void>;
  settle(): void;
}

function createPendingResume(): PendingResume {
  let settle!: () => void;
  const settled = new Promise<void>((resolve) => {
    settle = resolve;
  });
  return { sent: false, settled, settle };
}

interface ResumeDispatchDependencies {
  agentManager: AgentManager;
  agentStorage: AgentStorage;
  /** Undefined until the daemon accepts agent messages. */
  agentMessages(): AgentMessageDelivery | undefined;
  logger: Logger;
}

/** A resume is a prompt that never replaces a running turn. */
export function createResumeDispatch({
  agentManager,
  agentStorage,
  agentMessages,
  logger,
}: ResumeDispatchDependencies) {
  return async (agentId: string, prompt: string): Promise<void> => {
    const delivery = agentMessages();
    if (!delivery) throw new Error("Daemon is not accepting agent messages");
    try {
      await sendPromptToAgent({
        agentMessages: delivery,
        agentId,
        prompt,
        agentManager,
        agentStorage,
        logger,
        unarchive: false,
        resumesTurn: true,
        idleOnly: true,
      });
    } catch (error) {
      // A turn that started in the meantime has taken the agent over.
      if (!(error instanceof AgentTurnBusyError)) throw error;
    }
  };
}

export function createRestartRecovery(deps: Dependencies) {
  const slotLeaseMs = deps.slotLeaseMs ?? DEFAULT_SLOT_LEASE_MS;
  if (!(slotLeaseMs >= 1 && slotLeaseMs <= MAX_TIMER_MS)) {
    throw new RangeError(`slotLeaseMs must be between 1 and ${MAX_TIMER_MS}`);
  }
  const slots = pLimit(deps.concurrency ?? DEFAULT_CONCURRENCY);
  const leases = new Set<NodeJS.Timeout>();
  // Candidates are chosen at startup and held here until each resume is sent or abandoned.
  const pending = new Map<string, PendingResume>();
  // Dropped resumes still being cleared, so a second Stop or archive waits for the same write.
  const clearing = new Map<string, Promise<void>>();
  // Marked at startup; the line in each chat waits until the timeline can be written.
  const stoppedAgentIds: string[] = [];
  const crashStopped = new Set<string>();
  let closed = false;
  let previousRun: DaemonRun = "stopped";
  let crashLoopWindow: NodeJS.Timeout | undefined;

  const canTellOwner = (record: StoredAgentRecord) => !record.archivedAt && !record.internal;
  const eligible = async (record: StoredAgentRecord) =>
    !record.archivedAt && !record.internal && !record.owner && (await deps.eligible(record));

  async function saveRun(daemonRun: DaemonRun) {
    try {
      await deps.storage.writeDaemonRun(daemonRun);
    } catch (error) {
      deps.report(null, error);
    }
  }

  /** What the last run left behind. Missing or unreadable counts as a planned stop. */
  async function readPreviousRun(): Promise<DaemonRun> {
    try {
      const saved = await deps.storage.readDaemonRun();
      if (saved === "running" || saved === "running-after-crash") return saved;
    } catch (error) {
      deps.report(null, error);
    }
    return "stopped";
  }

  /** The turn stays cut off, so the chat says so. */
  async function giveUp(agentId: string) {
    const record = await deps.storage.get(agentId);
    if (!record || !canTellOwner(record)) return;
    await deps.storage.upsert(markStoppedByRestart(record));
    await deps.noteStopped(agentId, STOPPED_BY_RESTART_MESSAGE);
  }

  async function send(agentId: string, resume: PendingResume) {
    // A shutdown or a takeover can arrive during any of these awaits.
    const dropped = () => closed || pending.get(agentId) !== resume;
    if (dropped()) return;
    // Cleared only now that the resume has a slot, so a shutdown leaves queued agents marked.
    await deps.storage.clearResumeOnStartup(agentId);
    const record = await deps.storage.get(agentId);
    const goesOn = record && deps.settings().enabled && (await eligible(record));
    if (dropped()) return;
    resume.sent = true;
    if (!goesOn) return giveUp(agentId);
    try {
      await deps.dispatch(agentId, deps.settings().prompt);
    } catch (error) {
      await giveUp(agentId);
      throw error;
    }
  }

  async function run(agentId: string, resume: PendingResume) {
    try {
      await send(agentId, resume);
    } catch (error) {
      deps.report(agentId, error);
    } finally {
      // A resume that shutdown cut off before it was sent is still pending.
      if (!closed || resume.sent) {
        if (pending.get(agentId) === resume) pending.delete(agentId);
        resume.settle();
      }
    }
  }

  /** Keep a slot until the resume settles or its lease runs out, whichever is first. */
  async function holdSlot(resuming: Promise<void>): Promise<void> {
    let lease!: NodeJS.Timeout;
    const expired = new Promise<void>((resolve) => {
      lease = setTimeout(resolve, slotLeaseMs);
      lease.unref?.();
    });
    leases.add(lease);
    try {
      await Promise.race([resuming, expired]);
    } finally {
      clearTimeout(lease);
      leases.delete(lease);
    }
  }

  /** The resume still waiting for a slot. Shutdown freezes these for the next start. */
  function queued(agentId: string): PendingResume | null {
    const resume = pending.get(agentId);
    return closed || !resume || resume.sent ? null : resume;
  }

  /** Forget a queued resume and store that the record no longer asks for one. */
  function drop(agentId: string) {
    const resume = queued(agentId);
    if (!resume) return null;
    pending.delete(agentId);
    const persisted = deps.storage
      .clearResumeOnStartup(agentId)
      .catch((error) => deps.report(agentId, error))
      .finally(() => clearing.delete(agentId));
    clearing.set(agentId, persisted);
    return { resume, persisted };
  }

  /** Store what this start decided about a record. */
  async function settleRecord(record: StoredAgentRecord, resumes: boolean, wasCutOff: boolean) {
    const isStopped = wasCutOff && !resumes && canTellOwner(record);
    const lastStatus = isMidTurn(record.lastStatus) ? "closed" : record.lastStatus;
    // The daemon does not listen until every record is settled, so skip those that would not change.
    if (
      Boolean(record.resumeOnStartup) !== resumes ||
      record.lastStatus !== lastStatus ||
      record.stoppedByRestart ||
      isStopped
    ) {
      const { stoppedByRestart: _settled, ...rest } = record;
      const next = { ...rest, resumeOnStartup: resumes, lastStatus };
      await deps.storage.upsert(isStopped ? markStoppedByRestart(next) : next);
    }
    if (isStopped) stoppedAgentIds.push(record.id);
    if (resumes) pending.set(record.id, createPendingResume());
  }

  return {
    /** Choose candidates before anything else reads or repairs persisted running status. */
    async prepareStartup() {
      previousRun = await readPreviousRun();
      // The work the last run resumed may be what brought it down, so do not resume it again.
      const crashLoop = previousRun === "running-after-crash";
      if (crashLoop) deps.reportCrashLoop?.();
      // Such a message can be the crash itself, and the agent has no running status yet.
      const midDispatch = crashLoop ? await deps.listMidDispatch?.() : undefined;
      const isCutOff = (record: StoredAgentRecord) =>
        record.stoppedByRestart === true ||
        record.resumeOnStartup === true ||
        record.lastStatus === "running" ||
        midDispatch?.has(record.id) === true;
      // Startup recovery repairs persisted running status once before agents are restored.
      const records = [
        ...(await deps.storage.listActive()),
        ...(await deps.storage.listArchivedMidTurn()),
      ];
      for (const record of records) {
        const resumes =
          !crashLoop &&
          deps.settings().enabled &&
          (record.resumeOnStartup === true || record.lastStatus === "running") &&
          (await eligible(record));
        const wasCutOff = isCutOff(record);
        // One an earlier crash loop start stopped, and nobody wrote to since, stays stopped too.
        if (crashLoop && (wasCutOff || record.lastError === STOPPED_BY_RESTART_MESSAGE)) {
          crashStopped.add(record.id);
        }
        await settleRecord(record, resumes, wasCutOff);
      }
    },
    /** Agents a crash loop left stopped. Their queues wait until someone writes to them. */
    crashStopped: crashStopped as ReadonlySet<string>,
    /** Save that this run is on. Call it before agents can work: a crash counts from here. */
    async beginRun() {
      if (previousRun === "stopped") return saveRun("running");
      await saveRun("running-after-crash");
      // Cleared by a timer in this run: the next run cannot know when this one died.
      crashLoopWindow = setTimeout(
        () => void saveRun("running"),
        deps.crashLoopWindowMs ?? DEFAULT_CRASH_LOOP_WINDOW_MS,
      );
      crashLoopWindow.unref?.();
    },
    /** Someone asked for this stop, so the next start resumes even if the shutdown gets killed. */
    markPlannedStop: () => saveRun("stopped"),
    /** The daemon could not start and said so. That is no crash: put back what the last run left. */
    undoStart: () => saveRun(previousRun),
    async captureRunningAgents() {
      await deps.storage.flush();
      // Shutdown recovery captures running state once before the daemon exits.
      for (const record of await deps.storage.listActive()) {
        const interrupted =
          record.lastStatus === "running" || pending.get(record.id)?.sent === false;
        if (!interrupted || !canTellOwner(record)) continue;
        const resumeOnStartup = deps.settings().enabled && (await eligible(record));
        await deps.storage.upsert({ ...record, resumeOnStartup, stoppedByRestart: true });
      }
    },
    /**
     * Resume every candidate in the background, a few at a time. The turns that are not resumed
     * get a line in their chat.
     */
    resumePending() {
      if (closed) return;
      for (const agentId of stoppedAgentIds.splice(0)) {
        void deps
          .noteStopped(agentId, STOPPED_BY_RESTART_MESSAGE)
          .catch((error) => deps.report(agentId, error));
      }
      for (const [agentId, resume] of pending) {
        void slots(() => holdSlot(run(agentId, resume)));
      }
    },
    hasPending: (agentId: string) => queued(agentId) !== null,
    /**
     * A prompt reached the agent. Its own turn now decides what the record asks for.
     * True when that replaced a queued resume.
     */
    supersedePending(agentId: string): boolean {
      const dropped = drop(agentId);
      dropped?.resume.settle();
      return dropped !== null;
    },
    /** The agent was stopped or put away. Its waiters are released once that is stored. */
    cancelPending(agentId: string): PendingResumeCancellation | null {
      const dropped = drop(agentId);
      if (dropped) {
        return { dropped: true, persisted: dropped.persisted.finally(dropped.resume.settle) };
      }
      const persisted = clearing.get(agentId);
      return persisted ? { dropped: false, persisted } : null;
    },
    /** Stop starting resumes. Those not sent stay pending, on disk and for their waiters. */
    close() {
      closed = true;
      clearTimeout(crashLoopWindow);
      slots.clearQueue();
      for (const lease of leases) clearTimeout(lease);
      leases.clear();
    },
    /** Wait until this agent's resume was sent or abandoned. Others return at once. */
    async waitForResume(agentId: string, signal: AbortSignal) {
      const resume = pending.get(agentId);
      if (!resume) return;
      let abort!: () => void;
      const aborted = new Promise<never>((_resolve, reject) => {
        abort = () => reject(signal.reason);
        if (signal.aborted) abort();
        else signal.addEventListener("abort", abort, { once: true });
      });
      try {
        await Promise.race([resume.settled, aborted]);
      } finally {
        signal.removeEventListener("abort", abort);
      }
    },
  };
}
