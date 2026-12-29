import type { Logger } from "pino";
import {
  parseRunName,
  RUN_NONCE_PREFIX,
  RUN_START_WITHIN_MS,
} from "@getpaseo/protocol/command-run";
import { todoRunTail } from "@getpaseo/protocol/owner-todo-commands";
import { extractRunOutput, findRunLines } from "./run-log.js";
import type { TerminalManager } from "./terminal-manager.js";
import type { TerminalExitInfo } from "./terminal.js";

// How a Run box's command ended, for whoever waits for it (docs/run-tells.md). The shell reports the
// end of a command by itself (OSC 633;D), so nothing here polls and an idle terminal costs nothing.

/** The end of a run's output that travels: enough to see how it went, small enough for a message. */
export const RUN_END_TAIL = { lines: 40, bytes: 6144 };
/** Rows read when a command finished. The whole history is read only when a long run needs it. */
const LOOK_ROWS = 400;
const RETRY_LOOK_MS = 2_000;
/** A command that ends this soon after a Ctrl-C ended because of it, whatever code it gives. */
const STOPS_WITHIN_SECONDS = 10;
/** Enough to still know the press that stopped a run after many more at the empty prompt. */
const KEPT_INTERRUPTS = 50;

export interface RunEnd {
  /**
   * `closed`: someone closed the terminal first. `lost`: it went away, and nobody knows how.
   * `unstarted`: the command never reached the terminal, as when the app lost its link.
   */
  outcome: "exited" | "closed" | "lost" | "unstarted";
  exitCode: number | null;
  durationSeconds: number | null;
  /** The last lines of the output, cleaned and cut to `RUN_END_TAIL`. */
  lines: string[];
  /** Someone pressed Ctrl-C right before it ended. */
  interrupted?: boolean;
  /** Which command the terminal was started for (`commandHash`), when the terminal was seen. */
  commandHash?: string;
}

export interface WatchedRun {
  terminalId: string;
  /** The run's nonce, which its terminal's name carries. */
  runId: string;
}

export interface RunEnds {
  /**
   * Resolves once the run ended, right away when it already has. Rejects for a terminal that was
   * not started for this run.
   */
  wait(run: WatchedRun, signal: AbortSignal): Promise<RunEnd>;
  /** Whether the terminal is open and was started for this run. */
  isOpen(run: WatchedRun): boolean;
  /** Someone asked to close the terminal: its exit is no accident. Call before it closes. */
  noteClosing(terminalId: string): void;
  /** What someone types into a terminal: a run's command, or the Ctrl-C that stops it. */
  noteInput(terminalId: string, data: string): void;
}

type Terminals = Pick<
  TerminalManager,
  | "getTerminal"
  | "captureTerminal"
  | "subscribeTerminalCommandFinished"
  | "subscribeTerminalsChanged"
>;

/** What people did to a terminal, which its own text may not show. */
interface TerminalNotes {
  typedRun: string | null;
  /** The seconds someone pressed Ctrl-C in since the run was typed, the newest last. */
  interruptedAt: readonly number[];
  closing: boolean;
}

const TYPED_RUN = new RegExp(`${RUN_NONCE_PREFIX}[a-z0-9]+`);
/** Ctrl-C as most programs get it, and as the kitty keyboard protocol writes it. */
const CTRL_C = ["\u0003", "\u001b[99;5u"];

export function createRunEnds(deps: {
  terminals: Terminals;
  logger: Logger;
  startWithinMs?: number;
}): RunEnds {
  const { terminals } = deps;
  const createdAt = Date.now();
  const notes = new Map<string, TerminalNotes>();

  function note(terminalId: string, change: Partial<TerminalNotes>): void {
    const known = notes.get(terminalId);
    if (!known) for (const id of notes.keys()) if (!terminals.getTerminal(id)) notes.delete(id);
    notes.set(terminalId, {
      typedRun: null,
      interruptedAt: [],
      closing: false,
      ...known,
      ...change,
    });
  }

  function noteInterrupt(terminalId: string): void {
    const now = Math.floor(Date.now() / 1000);
    const known = notes.get(terminalId)?.interruptedAt ?? [];
    if (known.at(-1) === now) return;
    note(terminalId, { interruptedAt: [...known, now].slice(-KEPT_INTERRUPTS) });
  }

  /** Any press counts: a second one often lands at the prompt, after the first ended the run. */
  function wasInterrupted(terminalId: string, endedAt: number): boolean {
    const pressed = notes.get(terminalId)?.interruptedAt ?? [];
    return pressed.some((at) => at <= endedAt && endedAt - at <= STOPS_WITHIN_SECONDS);
  }

  const readTerminal = async (terminalId: string, start?: number): Promise<string[]> => {
    const { lines } = await terminals.captureTerminal(terminalId, {
      ...(start === undefined ? {} : { start }),
      stripAnsi: true,
      joinWrapped: true,
    });
    return lines;
  };

  /** The run as the terminal shows it now; no `end` while the command still runs. */
  async function look(run: WatchedRun): Promise<{ started: boolean; end: RunEnd | null }> {
    const { terminalId, runId } = run;
    const recent = await readTerminal(terminalId, -LOOK_ROWS);
    const found = findRunLines(recent, runId);
    if (!found.exit) return { started: found.start !== undefined, end: null };
    // The start line scrolled past the rows just read; its time and the output are further up.
    const lines = found.start ? recent : await readTerminal(terminalId);
    const { start, exit = found.exit } = findRunLines(lines, runId);
    // A command that cleared the terminal took the start line with it. The terminal opened then.
    const startedAt = start ? start.at : terminalOpenedAt(terminalId);
    return {
      started: true,
      end: {
        outcome: "exited",
        exitCode: exit.code,
        durationSeconds: startedAt === null ? null : Math.max(0, Math.round(exit.at - startedAt)),
        lines: todoRunTail(extractRunOutput(lines, runId), RUN_END_TAIL),
        interrupted: wasInterrupted(terminalId, exit.at),
      },
    };
  }

  function terminalOpenedAt(terminalId: string): number | null {
    const openedAt = terminals.getTerminal(terminalId)?.createdAt;
    return openedAt === undefined ? null : Date.parse(openedAt) / 1000;
  }

  const wasTyped = (run: WatchedRun) => notes.get(run.terminalId)?.typedRun === run.runId;

  /** The end of a run whose terminal exited, from the few lines it left behind. */
  function endOfExit(run: WatchedRun, info: TerminalExitInfo, seenStarted: boolean): RunEnd {
    const { start, exit } = findRunLines(info.lastOutputLines, run.runId);
    const lines = todoRunTail(extractRunOutput(info.lastOutputLines, run.runId), RUN_END_TAIL);
    if (exit) {
      const durationSeconds = start ? Math.max(0, exit.at - start.at) : null;
      const interrupted = wasInterrupted(run.terminalId, exit.at);
      return { outcome: "exited", exitCode: exit.code, durationSeconds, lines, interrupted };
    }
    const unknown = { exitCode: null, durationSeconds: null, lines };
    if (notes.get(run.terminalId)?.closing) return { outcome: "closed", ...unknown };
    // The command ended the shell itself (`exit 3`), so the shell's code is the command's. Only
    // for a command that ran: an `exit` typed into a waiting shell says nothing about it.
    const started = seenStarted || start !== undefined || wasTyped(run);
    if (started && info.exitCode !== null && info.signal === null) {
      const interrupted = wasInterrupted(run.terminalId, Math.floor(Date.now() / 1000));
      return { outcome: "exited", ...unknown, exitCode: info.exitCode, interrupted };
    }
    return { outcome: "lost", ...unknown };
  }

  /**
   * Whether the command surely never reached this terminal. Says no when it cannot know: this
   * process did not see everything typed into a terminal older than itself.
   */
  async function neverStarted(run: WatchedRun): Promise<boolean> {
    const openedAt = terminals.getTerminal(run.terminalId)?.createdAt;
    if (openedAt === undefined || Date.parse(openedAt) < createdAt || wasTyped(run)) return false;
    const { start, exit } = findRunLines(await readTerminal(run.terminalId), run.runId);
    return !start && !exit && !wasTyped(run);
  }

  return {
    isOpen: ({ terminalId, runId }) => {
      const terminal = terminals.getTerminal(terminalId);
      return terminal !== undefined && parseRunName(terminal.name)?.nonce === runId;
    },

    noteClosing: (terminalId) => note(terminalId, { closing: true }),

    noteInput(terminalId, data) {
      const typedRun = TYPED_RUN.exec(data)?.[0];
      if (typedRun) note(terminalId, { typedRun, interruptedAt: [] });
      else if (CTRL_C.some((key) => data.includes(key))) noteInterrupt(terminalId);
    },

    wait(run, signal) {
      return new Promise<RunEnd>((resolve, reject) => {
        const stops: Array<() => void> = [];
        let settled = false;
        let looking = false;
        let lookAgain = false;
        let started = false;
        let watched: object | null = null;
        let hash: string | undefined;

        const stop = () => {
          settled = true;
          signal.removeEventListener("abort", onAbort);
          for (const unsubscribe of stops) unsubscribe();
        };
        const finish = (end: RunEnd) => {
          if (settled) return;
          stop();
          resolve({ ...end, commandHash: hash });
        };
        const fail = (reason: unknown) => {
          if (settled) return;
          stop();
          reject(reason);
        };
        const onAbort = () => fail(signal.reason);
        const later = (action: () => void, ms: number) => {
          const timer = setTimeout(action, ms);
          stops.push(() => clearTimeout(timer));
        };
        // One read at a time; a signal that comes during a read asks for one more.
        const check = async () => {
          if (settled) return;
          if (looking) {
            lookAgain = true;
            return;
          }
          looking = true;
          try {
            do {
              lookAgain = false;
              const seen = await look(run);
              started ||= seen.started;
              if (seen.end) finish(seen.end);
            } while (lookAgain);
          } catch (error) {
            // The terminal's exit, or the worker's return, normally follows and settles this.
            deps.logger.debug({ err: error, terminalId: run.terminalId }, "Could not read a run");
            if (!settled) later(watchTerminal, RETRY_LOOK_MS);
          } finally {
            looking = false;
          }
        };
        // A terminal keeps its id but becomes a new object when the terminal worker comes back.
        const watchTerminal = () => {
          if (settled) return;
          const terminal = terminals.getTerminal(run.terminalId);
          if (!terminal) {
            // Also one that someone closed: the command may have ended before that.
            finish({ outcome: "lost", exitCode: null, durationSeconds: null, lines: [] });
            return;
          }
          if (!watched) {
            const name = parseRunName(terminal.name);
            if (name?.nonce !== run.runId) {
              fail(new Error("This terminal was not started for that command"));
              return;
            }
            hash = name.commandHash;
          }
          if (terminal !== watched) {
            watched = terminal;
            stops.push(
              terminal.onExit((info) => {
                if (terminal === watched) finish(endOfExit(run, info, started));
              }),
            );
          }
          void check();
        };
        const checkStart = async () => {
          if (settled || started) return;
          const never = await neverStarted(run).catch(() => false);
          if (never && !started)
            finish({ outcome: "unstarted", exitCode: null, durationSeconds: null, lines: [] });
        };

        if (signal.aborted) {
          reject(signal.reason);
          return;
        }
        signal.addEventListener("abort", onAbort, { once: true });
        stops.push(
          terminals.subscribeTerminalCommandFinished(({ terminalId }) => {
            if (terminalId === run.terminalId) void check();
          }),
          terminals.subscribeTerminalsChanged(() => {
            if (terminals.getTerminal(run.terminalId) !== watched) watchTerminal();
          }),
        );
        later(() => void checkStart(), deps.startWithinMs ?? RUN_START_WITHIN_MS);
        watchTerminal();
      });
    },
  };
}
