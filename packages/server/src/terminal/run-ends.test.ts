import { commandHash, formatRunName } from "@getpaseo/protocol/command-run";
import pino from "pino";
import { describe, expect, it, vi } from "vitest";
import { createRunEnds, RUN_END_TAIL, type RunEnd } from "./run-ends.js";
import type { TerminalExitInfo, TerminalSession } from "./terminal.js";

const RUN = { terminalId: "term-1", runId: "paseo-run-abc123" };
const START = "[start 1000] paseo-run-abc123";
const exitLine = (code: number, at = 1065) => `[exit ${code} ${at}] paseo-run-abc123`;

/** One terminal whose text the test writes; it reports a finished command as a shell does. */
function fakeTerminals(openedAt: number) {
  const exits = new Set<(info: TerminalExitInfo) => void>();
  const finished = new Set<(event: { terminalId: string; exitCode: number | null }) => void>();
  const changed = new Set<(event: { cwd: string; terminals: never[] }) => void>();
  const terminal = {
    id: RUN.terminalId,
    name: formatRunName("npm test", "aaaaaaaa", RUN.runId),
    createdAt: new Date(openedAt).toISOString(),
    onExit(listener: (info: TerminalExitInfo) => void) {
      exits.add(listener);
      return () => exits.delete(listener);
    },
  } as unknown as TerminalSession;
  const state = { open: true, lines: [START, "working"], reads: [] as Array<number | undefined> };
  return {
    state,
    exit(info: TerminalExitInfo) {
      state.open = false;
      for (const listener of exits) listener(info);
    },
    /** The terminal worker came back without this terminal, and nobody saw it exit. */
    vanish() {
      state.open = false;
      for (const listener of changed) listener({ cwd: "/", terminals: [] });
    },
    commandFinished(terminalId = RUN.terminalId) {
      for (const listener of finished) listener({ terminalId, exitCode: 0 });
    },
    manager: {
      getTerminal: (id: string) => (state.open && id === terminal.id ? terminal : undefined),
      captureTerminal: async (_id: string, options?: { start?: number }) => {
        if (!state.open) throw new Error("Terminal not found");
        state.reads.push(options?.start);
        const lines = options?.start === undefined ? state.lines : state.lines.slice(options.start);
        return { lines, totalLines: state.lines.length };
      },
      subscribeTerminalCommandFinished(
        listener: (event: { terminalId: string; exitCode: number | null }) => void,
      ) {
        finished.add(listener);
        return () => finished.delete(listener);
      },
      subscribeTerminalsChanged(listener: (event: { cwd: string; terminals: never[] }) => void) {
        changed.add(listener);
        return () => changed.delete(listener);
      },
    },
  };
}

/** Opened long before this process, unless the test says otherwise. */
function setUp({ openedAt = 990_000, startWithinMs = 60_000 } = {}) {
  const terminals = fakeTerminals(openedAt);
  const ends = createRunEnds({
    startWithinMs,
    terminals: terminals.manager as unknown as Parameters<typeof createRunEnds>[0]["terminals"],
    logger: pino({ enabled: false }),
  });
  const stop = new AbortController();
  return { terminals, ends, stop, wait: () => ends.wait(RUN, stop.signal) };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

describe("run ends", () => {
  it("reads the exit code, the time and the last lines when the command finishes", async () => {
    const { terminals, wait } = setUp();
    const end = wait();
    await settle();

    const printed = Array.from({ length: 60 }, (_, index) => `line ${index + 1}`);
    terminals.state.lines = [START, ...printed, "", exitLine(3), "$ "];
    terminals.commandFinished();

    expect(await end).toEqual({
      outcome: "exited",
      exitCode: 3,
      durationSeconds: 65,
      lines: printed.slice(-RUN_END_TAIL.lines),
      interrupted: false,
      commandHash: commandHash("npm test"),
    } satisfies RunEnd);
  });

  it("knows a run that ended before anyone asked", async () => {
    const { terminals, wait } = setUp();
    terminals.state.lines = [START, "ok", exitLine(0)];
    expect(await wait()).toMatchObject({ outcome: "exited", exitCode: 0, lines: ["ok"] });
  });

  it("reads the terminal once per finished command, and never on its own", async () => {
    const { terminals, wait, stop } = setUp();
    void wait().catch(() => undefined);
    await settle();
    const first = terminals.state.reads.length;

    terminals.commandFinished("another-terminal");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(terminals.state.reads.length).toBe(first);

    terminals.commandFinished();
    await settle();
    expect(terminals.state.reads.length).toBe(first + 1);
    stop.abort();
  });

  it("reads the whole history only when the start of a long run scrolled away", async () => {
    const { terminals, wait } = setUp();
    const end = wait();
    await settle();
    terminals.state.reads.length = 0;

    const printed = Array.from({ length: 900 }, (_, index) => `row ${index}`);
    terminals.state.lines = [START, ...printed, exitLine(0, 3466)];
    terminals.commandFinished();

    expect(await end).toMatchObject({ exitCode: 0, durationSeconds: 2466 });
    expect(terminals.state.reads).toEqual([-400, undefined]);
  });

  it("tells a terminal someone closed from one that was lost", async () => {
    const closed = setUp();
    const closedEnd = closed.wait();
    await settle();
    closed.ends.noteClosing(RUN.terminalId);
    closed.terminals.exit({ exitCode: null, signal: 1, lastOutputLines: [START, "working"] });
    expect(await closedEnd).toMatchObject({
      outcome: "closed",
      exitCode: null,
      lines: ["working"],
    });

    const lost = setUp();
    const lostEnd = lost.wait();
    await settle();
    lost.terminals.exit({ exitCode: null, signal: null, lastOutputLines: [] });
    expect(await lostEnd).toMatchObject({ outcome: "lost", exitCode: null });

    const vanished = setUp();
    const vanishedEnd = vanished.wait();
    await settle();
    vanished.terminals.vanish();
    expect(await vanishedEnd).toMatchObject({ outcome: "lost", exitCode: null });
  });

  it("takes the shell's own exit code when the command ended the shell", async () => {
    const { terminals, wait } = setUp();
    const end = wait();
    await settle();
    terminals.exit({ exitCode: 4, signal: null, lastOutputLines: [START, "giving up"] });
    expect(await end).toMatchObject({ outcome: "exited", exitCode: 4, lines: ["giving up"] });
  });

  it("keeps the result of a run whose terminal closed right after it ended", async () => {
    const { terminals, ends, wait } = setUp();
    const end = wait();
    await settle();
    ends.noteClosing(RUN.terminalId);
    terminals.exit({ exitCode: null, signal: 1, lastOutputLines: [START, "ok", exitLine(0)] });
    expect(await end).toMatchObject({ outcome: "exited", exitCode: 0, durationSeconds: 65 });
  });

  it("is open only for the run its terminal was started for", () => {
    const { ends } = setUp();
    expect(ends.isOpen(RUN)).toBe(true);
    expect(ends.isOpen({ ...RUN, runId: "paseo-run-other" })).toBe(false);
  });

  it("does not take a later `exit` for the result of a command that never came", async () => {
    const { terminals, wait } = setUp();
    terminals.state.lines = ["$ "];
    const end = wait();
    await settle();
    terminals.exit({ exitCode: 0, signal: null, lastOutputLines: ["$ exit"] });
    expect(await end).toMatchObject({ outcome: "lost", exitCode: null });
  });

  it("says a command never started once it had its time", async () => {
    const fresh = { openedAt: Date.now() + 60_000, startWithinMs: 20 };
    const { terminals, wait } = setUp(fresh);
    terminals.state.lines = ["$ "];
    expect(await wait()).toMatchObject({ outcome: "unstarted", exitCode: null });

    // One that cleared its own screen was seen when the app typed it.
    const cleared = setUp(fresh);
    cleared.terminals.state.lines = [""];
    cleared.ends.noteInput(RUN.terminalId, `: ${RUN.runId}; clear; sleep 60\r`);
    const end = cleared.wait();
    await new Promise((resolve) => setTimeout(resolve, 60));
    cleared.terminals.exit({ exitCode: 2, signal: null, lastOutputLines: [] });
    expect(await end).toMatchObject({ outcome: "exited", exitCode: 2 });

    // A terminal older than this process may have had its command typed before.
    const older = setUp({ startWithinMs: 20 });
    older.terminals.state.lines = [""];
    const olderEnd = older.wait();
    await new Promise((resolve) => setTimeout(resolve, 60));
    older.terminals.state.lines = [exitLine(0)];
    older.terminals.commandFinished();
    expect(await olderEnd).toMatchObject({ outcome: "exited", exitCode: 0 });
  });

  it("notes a Ctrl-C right before the end, not one the program lived on after", async () => {
    const seconds = Math.floor(Date.now() / 1000);
    const endedAfter = async (delay: number) => {
      const { terminals, ends, wait } = setUp();
      const end = wait();
      await settle();
      ends.noteInput(RUN.terminalId, "\u0003");
      terminals.state.lines = [START, "64 bytes", exitLine(0, seconds + delay)];
      terminals.commandFinished();
      return (await end).interrupted;
    };
    expect(await endedAfter(1)).toBe(true);
    expect(await endedAfter(300)).toBe(false);
  });

  it("still knows the Ctrl-C that ended a run after more of them at the empty prompt", async () => {
    const { terminals, ends, wait } = setUp();
    const now = vi.spyOn(Date, "now");
    try {
      const pressAt = (second: number) => {
        now.mockReturnValue(second * 1000);
        ends.noteInput(RUN.terminalId, "\u0003");
      };
      pressAt(1065);
      pressAt(1067);
      pressAt(1300);
    } finally {
      now.mockRestore();
    }
    terminals.state.lines = [START, "64 bytes", exitLine(0, 1066), "$ ^C", "$ ^C"];
    expect(await wait()).toMatchObject({ exitCode: 0, interrupted: true });

    // Typed again, the next run starts with none of them.
    ends.noteInput(RUN.terminalId, `: ${RUN.runId}; ping host\r`);
    expect(await wait()).toMatchObject({ exitCode: 0, interrupted: false });
  });

  it("turns down a terminal that was started for something else", async () => {
    const { ends, stop } = setUp();
    await expect(ends.wait({ ...RUN, runId: "paseo-run-other" }, stop.signal)).rejects.toThrow(
      "not started for that command",
    );
  });
});
