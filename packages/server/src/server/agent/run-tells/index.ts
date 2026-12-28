import { readFile } from "node:fs/promises";
import { join } from "node:path";
import {
  DaemonRpcError,
  HostFeatureUnsupportedError,
} from "@getpaseo/client/internal/daemon-client-core";
import type { Logger } from "pino";
import { z } from "zod";
import { DaemonPermissionSchema, type DaemonPermission } from "@getpaseo/protocol/messages";
import { commandHash, parseRunName, runTabLabel } from "@getpaseo/protocol/command-run";
import { runCommandLabel, todoRunTail } from "@getpaseo/protocol/owner-todo-commands";
import type {
  AgentRunTell,
  AgentRunTellRun,
  TerminalRunEndPayload,
} from "@getpaseo/protocol/run-tells/schemas";
import { RUN_END_TAIL, type RunEnd, type RunEnds } from "../../../terminal/run-ends.js";
import { writeJsonFileAtomic } from "../../atomic-file.js";
import type {
  DaemonBackgroundWorkInput,
  DaemonBackgroundWorkKey,
} from "../background-work/index.js";
import { runEndedMessage, wasStopped, type RunEndedMessage } from "./message.js";

// Fork-only. "Tell the agent when it ends", the switch on the Run box (docs/run-tells.md). The
// chat's own host owns the switch and sends the message, so every rule about it holds in one place:
// one message per run or none, nothing for an archived chat, and a flip that beats the end wins.

/** Switch states kept per chat; the oldest blocks go first. */
const MAX_RUN_TELLS = 50;
/** A run on a host that never comes back counts as lost after this long. */
const MAX_WAIT_MS = 7 * 24 * 60 * 60 * 1000;
const FIRST_RETRY_MS = 2_000;
const LAST_RETRY_MS = 60_000;
/** A wait that held this long was a working link, so the next retry starts quick again. */
const STEADY_WAIT_MS = 60_000;

const watchedRunSchema = z.object({
  agentId: z.string(),
  block: z.string(),
  runId: z.string(),
  terminalId: z.string(),
  /** The host the command runs on, when it is not this one. */
  serverId: z.string().optional(),
  /** What the client that turned the switch may do there. */
  permissions: z.array(DaemonPermissionSchema).optional(),
  command: z.string().nullable(),
  cNumber: z.string().nullable(),
  /** "C6", or what the command goes by. */
  name: z.string(),
  armedAt: z.string(),
});
type WatchedRun = z.infer<typeof watchedRunSchema>;

export interface RunTellInput {
  agentId: string;
  block: string;
  tell: boolean;
  run?: AgentRunTellRun;
  permissions: readonly DaemonPermission[];
}

interface Dependencies {
  paseoHome: string;
  /** This host's id. A `run.serverId` naming it is a run of this host. */
  serverId: string;
  logger: Logger;
  /** Null when this host serves no terminals. */
  runEnds: RunEnds | null;
  terminal(terminalId: string): { name: string; createdAt?: string } | undefined;
  /** Waits on another host for the run's end. Rejects when the link breaks or the host refuses. */
  waitOnHost(input: {
    serverId: string;
    permissions: readonly DaemonPermission[];
    terminalId: string;
    runId: string;
    signal: AbortSignal;
  }): Promise<TerminalRunEndPayload>;
  agents: {
    /** Not archived and not deleted. */
    isActive(agentId: string): Promise<boolean>;
    changeRunTells(
      agentId: string,
      change: (tells: readonly AgentRunTell[]) => AgentRunTell[] | null,
    ): Promise<unknown>;
    findCommandLabel(agentId: string, command: string): Promise<string | null>;
    /** Ticks the to-do that waits on this C-number, and drops the run's chip from the composer. */
    settleRun(
      agentId: string,
      run: { runId: string; cNumber: string | null; exitCode: number | null },
    ): Promise<void>;
    setDaemonBackgroundWork(input: DaemonBackgroundWorkInput): void;
    removeDaemonBackgroundWork(key: DaemonBackgroundWorkKey): void;
  };
  /** Hands the message to the agent's queue. The same run twice reaches the agent once. */
  send(agentId: string, runId: string, message: RunEndedMessage): Promise<void>;
  now?: () => number;
  retryMs?: { first: number; last: number };
}

export interface RunTells {
  /** Watches again the runs a restart left behind. */
  start(): Promise<void>;
  set(input: RunTellInput): Promise<{ tell: boolean; told: boolean }>;
  /** The chat was archived or deleted: its runs end in silence. */
  dropAgent(agentId: string): Promise<void>;
  /** Stops watching. The runs stay saved for the next start. */
  close(): Promise<void>;
}

export function createRunTells(deps: Dependencies): RunTells {
  const file = join(deps.paseoHome, "run-tells.json");
  const now = deps.now ?? Date.now;
  const retryMs = deps.retryMs ?? { first: FIRST_RETRY_MS, last: LAST_RETRY_MS };
  const watched = new Map<string, { run: WatchedRun; stop: AbortController }>();
  let closed = false;
  // One change at a time: a flip and the end of a run never see half of each other.
  let turn: Promise<unknown> = Promise.resolve();

  function inTurn<T>(action: () => Promise<T>): Promise<T> {
    const result = turn.then(action);
    turn = result.catch(() => undefined);
    return result;
  }

  async function save(): Promise<void> {
    const runs = [...watched.values()].map(({ run }) => run);
    await writeJsonFileAtomic(file, { runs });
  }

  function workKey(run: WatchedRun): DaemonBackgroundWorkKey {
    return { agentId: run.agentId, namespace: "run-tell", id: run.runId };
  }

  /** The chat shows that it waits for the command, as it does for any background work. */
  function watch(run: WatchedRun): void {
    const stop = new AbortController();
    watched.set(run.runId, { run, stop });
    deps.agents.setDaemonBackgroundWork({
      ...workKey(run),
      kind: "shell",
      description: run.name,
      startedAt: run.armedAt,
      countsAsRunning: true,
      canStop: false,
      stop: async () => {
        throw new Error("The command is stopped from its Run box");
      },
    });
    void waitForEnd(run, stop.signal).then(
      (ended) => deliver(run, ended, stop.signal),
      () => undefined,
    );
  }

  async function forget(run: WatchedRun): Promise<void> {
    const entry = watched.get(run.runId);
    if (!entry) return;
    watched.delete(run.runId);
    entry.stop.abort();
    deps.agents.removeDaemonBackgroundWork(workKey(run));
    await save();
  }

  function watchedOn(agentId: string, block: string): WatchedRun | undefined {
    for (const { run } of watched.values())
      if (run.agentId === agentId && run.block === block) return run;
    return undefined;
  }

  async function waitForEnd(run: WatchedRun, signal: AbortSignal): Promise<Ended> {
    if (run.serverId === undefined) {
      if (!deps.runEnds) return lost("This host serves no terminals.");
      try {
        return { end: await deps.runEnds.wait(run, signal) };
      } catch (error) {
        signal.throwIfAborted();
        deps.logger.debug({ err: error, runId: run.runId }, "A run's terminal is not its own");
        return lost("Its terminal is not the one it started in.");
      }
    }
    let delay = retryMs.first;
    while (now() - Date.parse(run.armedAt) < MAX_WAIT_MS) {
      const startedAt = now();
      try {
        const end = await deps.waitOnHost({
          serverId: run.serverId,
          permissions: run.permissions ?? [],
          terminalId: run.terminalId,
          runId: run.runId,
          signal,
        });
        return { end: readHostEnd(end) };
      } catch (error) {
        signal.throwIfAborted();
        const refusal = whyNeverAgain(error);
        if (refusal) return lost(refusal);
        deps.logger.debug({ err: error, runId: run.runId }, "Lost the host a run is on");
      }
      if (now() - startedAt > STEADY_WAIT_MS) delay = retryMs.first;
      await pause(delay, signal);
      delay = Math.min(delay * 2, retryMs.last);
    }
    return lost("Its host did not answer for 7 days.");
  }

  async function deliver(run: WatchedRun, ended: Ended, signal: AbortSignal): Promise<void> {
    let delay = retryMs.first;
    while (!signal.aborted) {
      try {
        await inTurn(() => tell(run, ended));
        return;
      } catch (error) {
        deps.logger.warn(
          { err: error, agentId: run.agentId, runId: run.runId },
          "Could not tell an agent that a command ended",
        );
      }
      await pause(delay, signal).catch(() => undefined);
      delay = Math.min(delay * 2, retryMs.last);
    }
  }

  async function tell(run: WatchedRun, { end, lostBecause }: Ended): Promise<void> {
    // Turned off, replaced by a newer run, or archived while the end was on its way.
    if (closed || watched.get(run.runId)?.run !== run) return;
    if (!(await deps.agents.isActive(run.agentId))) {
      await forget(run);
      return;
    }
    const { command, cNumber, name } = isItsCommand(run, end) ? run : UNKNOWN_COMMAND;
    await deps.send(
      run.agentId,
      run.runId,
      runEndedMessage({ runId: run.runId, name, command, end, lostBecause }),
    );
    await putState(run.agentId, { block: run.block, tell: true, runId: run.runId, told: true });
    const stopped = end.outcome !== "exited" || wasStopped(end);
    await deps.agents.settleRun(run.agentId, {
      runId: run.runId,
      cNumber,
      exitCode: stopped ? null : end.exitCode,
    });
    await forget(run);
  }

  async function putState(agentId: string, state: Omit<AgentRunTell, "at">): Promise<void> {
    const entry: AgentRunTell = { ...state, at: new Date(now()).toISOString() };
    await deps.agents.changeRunTells(agentId, (tells) =>
      [...tells.filter((other) => other.block !== entry.block), entry].slice(-MAX_RUN_TELLS),
    );
  }

  async function wasTold(agentId: string, runId: string): Promise<boolean> {
    let told = false;
    await deps.agents.changeRunTells(agentId, (tells) => {
      told = tells.some((entry) => entry.runId === runId && entry.told === true);
      return null;
    });
    return told;
  }

  /** The switch before Run: how the next run of the block starts. */
  async function setForNextRun(input: RunTellInput): Promise<void> {
    const { agentId, block, tell: on } = input;
    // Another device may already have it running; "off" then means that run too.
    const running = watchedOn(agentId, block);
    if (running && !on) await forget(running);
    await putState(agentId, { block, tell: on, ...(running ? { runId: running.runId } : {}) });
  }

  async function setForRun(
    input: RunTellInput,
    run: AgentRunTellRun,
  ): Promise<{ tell: boolean; told: boolean }> {
    const { agentId, block, tell: on } = input;
    const { runId } = run;
    if (watched.has(runId) && watched.get(runId)?.run.agentId !== agentId)
      throw new Error("This run belongs to another chat");
    if (await wasTold(agentId, runId)) return { tell: true, told: true };
    // The same run shows under more than one block: its to-do's row and the chat's own.
    const watchedRun = watched.get(runId)?.run;
    const onBlock = watchedOn(agentId, block);
    if (!on) {
      if (watchedRun) await forget(watchedRun);
      // A device that still shows an older run must not turn off the block's newer one.
      else if (onBlock) return { tell: false, told: false };
      await putState(agentId, { block: watchedRun?.block ?? block, tell: false, runId });
      return { tell: false, told: false };
    }
    if (watchedRun) return { tell: true, told: false };
    const next = await describeRun(input, run);
    // The same for "on": the agent hears about the block's newest run only.
    if (onBlock && openedAfter(onBlock, next)) return { tell: false, told: false };
    if (onBlock) await forget(onBlock);
    watch(next);
    await save();
    await putState(agentId, { block, tell: true, runId });
    return { tell: true, told: false };
  }

  /** Known only for two runs of this host. */
  function openedAfter(run: WatchedRun, other: WatchedRun): boolean {
    if (run.serverId !== undefined || other.serverId !== undefined) return false;
    const [at, otherAt] = [run, other].map(
      ({ terminalId }) => deps.terminal(terminalId)?.createdAt,
    );
    return at !== undefined && otherAt !== undefined && Date.parse(at) > Date.parse(otherAt);
  }

  async function describeRun(input: RunTellInput, run: AgentRunTellRun): Promise<WatchedRun> {
    const { agentId, block } = input;
    const { runId, terminalId } = run;
    const onThisHost = run.serverId === undefined || run.serverId === deps.serverId;
    let command = run.command ?? null;
    let title: string | null = null;
    if (onThisHost) {
      if (!deps.runEnds?.isOpen({ terminalId, runId }))
        throw new Error("This command's terminal is not open");
      const name = parseRunName(deps.terminal(terminalId)?.name ?? "");
      title = name?.label ?? null;
      // The terminal says which command it started. Any other text is not what ran.
      if (command !== null && name?.commandHash !== commandHash(command)) command = null;
    }
    const cNumber = command === null ? null : await deps.agents.findCommandLabel(agentId, command);
    return {
      agentId,
      block,
      runId,
      terminalId,
      ...(onThisHost ? {} : { serverId: run.serverId, permissions: [...input.permissions] }),
      command,
      cNumber,
      name: cNumber ?? nameOf(command === null ? title : runCommandLabel(command)),
      armedAt: new Date(now()).toISOString(),
    };
  }

  return {
    async start() {
      const text = await readFile(file, "utf8").catch(() => null);
      if (text === null) return;
      let runs: WatchedRun[];
      try {
        runs = z.object({ runs: z.array(watchedRunSchema) }).parse(JSON.parse(text)).runs;
      } catch (error) {
        deps.logger.warn({ err: error }, "Could not read the runs agents wait for");
        return;
      }
      await inTurn(async () => {
        for (const run of runs) if (!closed && !watched.has(run.runId)) watch(run);
      });
    },

    set(input) {
      return inTurn(async () => {
        if (closed) throw new Error("The host is shutting down");
        if (!(await deps.agents.isActive(input.agentId))) throw new Error("This chat is archived");
        if (input.run) return setForRun(input, input.run);
        await setForNextRun(input);
        return { tell: input.tell, told: false };
      });
    },

    dropAgent(agentId) {
      return inTurn(async () => {
        for (const { run } of watched.values()) if (run.agentId === agentId) await forget(run);
      });
    },

    async close() {
      closed = true;
      for (const { stop } of watched.values()) stop.abort();
      await turn;
    },
  };
}

interface Ended {
  end: RunEnd;
  /** Why a lost run is lost, when it is not its terminal. */
  lostBecause?: string;
}

const LOST: RunEnd = { outcome: "lost", exitCode: null, durationSeconds: null, lines: [] };
const UNKNOWN_COMMAND = { command: null, cNumber: null, name: "The command" };

const lost = (lostBecause: string): Ended => ({ end: LOST, lostBecause });

/** One short printable line: the name stands outside the message's fences. */
const nameOf = (text: string | null): string => runTabLabel(text ?? "") || UNKNOWN_COMMAND.name;

/**
 * Whether the run that ended is the command the client named. A run of this host was checked when
 * it was armed; another host says with the end which command its terminal was started for. A
 * terminal that is gone cannot say, and then there is no result to mix up either.
 */
function isItsCommand(run: WatchedRun, end: RunEnd): boolean {
  if (run.serverId === undefined || run.command === null) return true;
  if (end.commandHash === undefined) return end.outcome === "lost";
  return end.commandHash === commandHash(run.command);
}

const NO_ROUTE = new Set(["host_unknown", "host_disabled"]);
const REFUSED = new Set(["access_denied", "permission_denied"]);

/** Why asking the other host again is no use; null for a link that may come back. */
function whyNeverAgain(error: unknown): string | null {
  const code = error instanceof Error && "code" in error ? String(error.code) : "";
  if (NO_ROUTE.has(code)) return "Its host is no longer connected to this one.";
  const refused = error instanceof DaemonRpcError || error instanceof HostFeatureUnsupportedError;
  return refused || REFUSED.has(code) ? "Its host could not say how it ended." : null;
}

/** Another host's word on a run. Anything this version does not know is no result. */
function readHostEnd(end: TerminalRunEndPayload): RunEnd {
  const lines = todoRunTail(end.lines, RUN_END_TAIL);
  const { exitCode, durationSeconds, interrupted, commandHash: hash } = end;
  const known = { durationSeconds, lines, commandHash: hash };
  if (end.outcome === "exited" && exitCode !== null)
    return { ...known, outcome: "exited", exitCode, interrupted };
  if (end.outcome === "closed" || end.outcome === "unstarted")
    return { ...known, outcome: end.outcome, exitCode: null };
  return { ...LOST, lines, commandHash: hash };
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    signal.addEventListener("abort", onAbort, { once: true });
  });
}
