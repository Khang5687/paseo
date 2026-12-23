import type { AgentStorage, StoredAgentRecord } from "../agent-storage.js";
interface Dependencies {
  storage: Pick<AgentStorage, "get" | "listAll" | "upsert" | "flush">;
  settings(): { enabled: boolean; prompt: string };
  eligible(record: StoredAgentRecord): Promise<boolean>;
  dispatch(agentId: string, prompt: string): Promise<unknown>;
  /** Writes a line in the chat. */
  noteStopped(agentId: string, message: string): Promise<unknown>;
  report(agentId: string, error: unknown): void;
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
export function createRestartRecovery(deps: Dependencies) {
  // Candidates are chosen at startup; each settles once its resume was sent or abandoned.
  const resuming = new Map<string, { promise: Promise<void>; resolve(): void }>();
  // Marked at startup; the line in each chat waits until the timeline can be written.
  const stoppedAgentIds: string[] = [];
  const canTellOwner = (record: StoredAgentRecord) => !record.archivedAt && !record.internal;
  const eligible = async (record: StoredAgentRecord) =>
    !record.archivedAt && !record.internal && !record.owner && (await deps.eligible(record));
  async function giveUp(agentId: string) {
    const record = await deps.storage.get(agentId);
    if (!record || !canTellOwner(record)) return;
    await deps.storage.upsert(markStoppedByRestart(record));
    await deps.noteStopped(agentId, STOPPED_BY_RESTART_MESSAGE);
  }
  async function resume(agentId: string) {
    const record = await deps.storage.get(agentId);
    if (!record?.resumeOnStartup) return;
    await deps.storage.upsert({ ...record, resumeOnStartup: false });
    if (!deps.settings().enabled || !(await eligible(record))) return giveUp(agentId);
    try {
      await deps.dispatch(agentId, deps.settings().prompt);
    } catch (error) {
      await giveUp(agentId);
      throw error;
    }
  }
  return {
    /** Choose candidates before anything else reads or repairs persisted running status. */
    async prepareStartup() {
      // Startup recovery repairs persisted running status once before agents are restored.
      for (const record of await deps.storage.listAll()) {
        const pending =
          deps.settings().enabled &&
          (record.resumeOnStartup === true || record.lastStatus === "running") &&
          (await eligible(record));
        const wasCutOff = record.stoppedByRestart === true || record.lastStatus === "running";
        const lastStatus =
          record.lastStatus === "running" || record.lastStatus === "initializing"
            ? "closed"
            : record.lastStatus;
        // Each upsert is an fsync'd atomic write and the daemon does not listen until this loop
        // ends, so skip records that would not change. Large histories are mostly archived agents.
        if (
          Boolean(record.resumeOnStartup) !== pending ||
          record.lastStatus !== lastStatus ||
          record.stoppedByRestart
        ) {
          const { stoppedByRestart: _settled, ...rest } = record;
          const next = { ...rest, resumeOnStartup: pending, lastStatus };
          const isStopped = wasCutOff && !pending && canTellOwner(record);
          await deps.storage.upsert(isStopped ? markStoppedByRestart(next) : next);
          if (isStopped) stoppedAgentIds.push(record.id);
        }
        if (pending) {
          let resolve!: () => void;
          const promise = new Promise<void>((settle) => {
            resolve = settle;
          });
          resuming.set(record.id, { promise, resolve });
        }
      }
    },
    async captureRunningAgents() {
      await deps.storage.flush();
      // Shutdown recovery captures running state once before the daemon exits.
      for (const record of await deps.storage.listAll()) {
        if (record.lastStatus !== "running" || !canTellOwner(record)) continue;
        const resumeOnStartup = deps.settings().enabled && (await eligible(record));
        await deps.storage.upsert({ ...record, resumeOnStartup, stoppedByRestart: true });
      }
    },
    /**
     * Resume every candidate in the background; a slow provider holds back only its agent. The
     * turns that are not resumed get a line in their chat.
     */
    resumePending() {
      for (const agentId of stoppedAgentIds.splice(0)) {
        void deps
          .noteStopped(agentId, STOPPED_BY_RESTART_MESSAGE)
          .catch((error) => deps.report(agentId, error));
      }
      for (const [agentId, settled] of resuming) {
        void resume(agentId)
          .catch((error) => deps.report(agentId, error))
          .finally(() => {
            resuming.delete(agentId);
            settled.resolve();
          });
      }
    },
    /** Wait until this agent's resume was sent or abandoned. Others return at once. */
    async waitForResume(agentId: string, signal: AbortSignal) {
      const settled = resuming.get(agentId);
      if (!settled) return;
      let abort!: () => void;
      const aborted = new Promise<never>((_resolve, reject) => {
        abort = () => reject(signal.reason);
        if (signal.aborted) abort();
        else signal.addEventListener("abort", abort, { once: true });
      });
      try {
        await Promise.race([settled.promise, aborted]);
      } finally {
        signal.removeEventListener("abort", abort);
      }
    },
  };
}
