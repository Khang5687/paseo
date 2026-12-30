import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import {
  INTERRUPTED_EXIT_CODE,
  RUN_START_WITHIN_MS,
  createRunNonce,
  formatRunName,
  runTitle,
} from "@getpaseo/protocol/command-run";
import { buildRunInput, hasRunStarted, readRunOutput } from "./command";
import { codeRunChatKey, fenceHashOfKey } from "./run-key";
import { closeSpentRuns, spentRuns } from "./spent-runs";
import type { RunPlace } from "./target";
import {
  forgetCodeRun,
  rememberCodeRun,
  setCodeRunLive,
  updateCodeRun,
  useCodeRunStore,
  type CodeRunLive,
  type CodeRunRecord,
} from "./store";

export type CodeRunClient = Pick<
  DaemonClient,
  | "createTerminal"
  | "observeTerminal"
  | "captureTerminal"
  | "sendTerminalInput"
  | "listTerminals"
  | "killTerminal"
>;

const RUN_TERMINAL_SIZE = { rows: 24, cols: 80 };
/** Captured tail of the terminal. The card shows less, and the agent gets only the end of it. */
const CAPTURE_LINES = 400;
/** Output arrives in bursts; one capture per burst keeps the card current. */
const CAPTURE_COALESCE_MS = 120;
/** A shell that prints no prompt still gets the command once its rc files had time to run. */
const SHELL_READY_TIMEOUT_MS = 3000;
const TYPE_WITHIN_MS = RUN_START_WITHIN_MS - 15_000;
/** The command is typed by then; a screen still without its wrapper is the command's own. */
const SCREEN_SETTLE_MS = SHELL_READY_TIMEOUT_MS + 2000;

export class CodeRunStartError extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = "CodeRunStartError";
  }
}

/**
 * Starts the command in a terminal of its own. A re-run gets a new one too, so every device finds
 * it by its name in the host's list, and it starts from a clean shell.
 */
export async function startCodeRun(input: {
  client: CodeRunClient;
  /** The workspace is resolved by now: a terminal cannot open outside one. */
  place: RunPlace & { workspaceId: string };
  key: string;
  command: string;
  /** The terminal the chat's open drawer shows; it stays open. */
  shownTerminalId: string | null;
  /** The terminal is open and the command is not typed yet. */
  onOpened?: (run: { terminalId: string; nonce: string }) => void;
}): Promise<void> {
  const { client, place, key, command, shownTerminalId, onOpened } = input;
  const nonce = createRunNonce();
  const name = formatRunName(command, fenceHashOfKey(key), nonce);
  const payload = await client.createTerminal(place.cwd, name, undefined, {
    workspaceId: place.workspaceId,
    size: RUN_TERMINAL_SIZE,
    ...(place.drawerAgentId ? { ownerAgentId: place.drawerAgentId } : {}),
  });
  if (!payload.terminal) throw new CodeRunStartError(payload.error ?? "Terminal was not created");
  const terminalId = payload.terminal.id;
  const openedAt = Date.now();
  const { records } = useCodeRunStore.getState();
  const spent = place.drawerAgentId
    ? spentRuns(records, codeRunChatKey(place.serverId, place.drawerAgentId), records[key] ?? null)
    : [];
  rememberCodeRun(key, {
    terminalId,
    workspaceId: place.workspaceId,
    command,
    nonce,
    startedAt: openedAt,
    exitCode: null,
    durationSeconds: null,
    stopped: false,
    ...(place.drawerAgentId ? { inDrawer: true } : {}),
  });
  onOpened?.({ terminalId, nonce });
  await waitForShellOutput(client, terminalId);
  // The phone slept in between. The host says by now that the command never started, so it must not.
  if (Date.now() - openedAt > TYPE_WITHIN_MS) {
    forgetCodeRun(key);
    void client.killTerminal(terminalId).catch((error) => {
      console.error("Unable to close the terminal of a run that did not start", error);
    });
    throw new CodeRunStartError("The command was not typed in time");
  }
  if (spent.length > 0) {
    // Asked before the command is typed, so the capture shows the bare prompt.
    void client
      .captureTerminal(terminalId, { stripAnsi: true, joinWrapped: true })
      .then(({ lines }) =>
        closeSpentRuns({
          client,
          runs: spent,
          workspaceId: place.workspaceId,
          freshScreen: lines,
          shownTerminalId,
        }),
      )
      .catch((error) => console.error("Unable to close finished run terminals", error));
  }
  // Stopped while the shell still opened: his command never runs, and every device reads "Stopped".
  const stopped = useCodeRunStore.getState().records[key]?.stopped === true;
  client.sendTerminalInput(terminalId, {
    type: "input",
    data: buildRunInput(
      stopped ? `(exit ${INTERRUPTED_EXIT_CODE})` : command,
      nonce,
      runTitle(command),
    ),
  });
  setCodeRunLive(key, { kind: "output", lines: [] });
}

/** Whether the run still goes on, as far as this device knows. */
export function isCodeRunLive(
  record: Pick<CodeRunRecord, "exitCode">,
  live: CodeRunLive | undefined,
): boolean {
  return record.exitCode === null && live?.kind !== "terminalClosed";
}

/** Ctrl-C ended it, here or in its terminal: neither good nor bad. */
export function wasInterrupted(record: Pick<CodeRunRecord, "exitCode">): boolean {
  return record.exitCode === INTERRUPTED_EXIT_CODE;
}

/**
 * The card's X. Closing the card closes the run's terminal, which ends a command that still runs,
 * so he is asked first. False when he keeps it.
 */
export async function closeCodeRun(input: {
  client: CodeRunClient | null;
  key: string;
  confirmStop: () => Promise<boolean>;
}): Promise<boolean> {
  const { client, key, confirmStop } = input;
  const record = useCodeRunStore.getState().records[key];
  const readLive = () => useCodeRunStore.getState().live[key];
  if (record && isCodeRunLive(record, readLive()) && !(await confirmStop())) return false;
  // Its terminal may have closed while the question was open.
  if (record && readLive()?.kind !== "terminalClosed") {
    if (!client) return false;
    await client.killTerminal(record.terminalId);
  }
  forgetCodeRun(key);
  return true;
}

/** Typing before the shell prints its prompt can lose the input to rc-file setup. */
async function waitForShellOutput(client: CodeRunClient, terminalId: string): Promise<void> {
  let markReady = () => {};
  const ready = new Promise<void>((resolve) => {
    markReady = resolve;
  });
  const subscription = client.observeTerminal(terminalId, (event) => {
    if (event.type === "output" && event.data.length > 0) markReady();
  });
  const timer = setTimeout(markReady, SHELL_READY_TIMEOUT_MS);
  void hasPrompt(client, terminalId, subscription.ready).then((printed) => {
    if (printed) markReady();
    return printed;
  }, markReady);
  await ready;
  clearTimeout(timer);
  void subscription.release().catch(console.error);
}

/** The prompt may have printed before the subscription attached; the screen still shows it. */
async function hasPrompt(
  client: CodeRunClient,
  terminalId: string,
  subscribed: Promise<unknown>,
): Promise<boolean> {
  await subscribed;
  const capture = await client.captureTerminal(terminalId, { stripAnsi: true });
  return capture.lines.some((line) => line.trim() !== "");
}

/**
 * Follows a run while its card is on screen: each output burst triggers one plain-text capture.
 * Stops on its own once the status line shows up, because a finished command prints no more.
 */
export function observeCodeRun(input: {
  client: CodeRunClient;
  key: string;
  record: Pick<CodeRunRecord, "terminalId" | "nonce" | "startedAt">;
  liveRestore: boolean;
  /**
   * Called once when this observation sees the run end, with the output it last read. `watched`:
   * this app started the run or saw it going, so the end is news, however fast it came.
   */
  onFinish: (end: { exitCode: number; lines: readonly string[]; watched: boolean }) => void;
}): () => void {
  const { client, key, record, liveRestore, onFinish } = input;
  const settleAt = record.startedAt + SCREEN_SETTLE_MS;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  let capturing = false;
  let captureAgain = false;
  let watched = useCodeRunStore.getState().live[key] !== undefined;

  const subscription = client.observeTerminal(
    record.terminalId,
    (event) => {
      if (event.type === "output") scheduleCapture();
    },
    liveRestore ? { restore: { mode: "live" } } : undefined,
  );
  subscription.subscribe({
    snapshot: () => scheduleCapture(),
    update: (message) => {
      if (message.type === "terminal_stream_exit" && !message.payload.error) markClosed();
    },
  });
  // A missing terminal and a dropped connection both reject here; only a capture tells them apart.
  void subscription.ready.then(scheduleCapture, scheduleCapture);

  function scheduleCapture() {
    if (disposed || timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      void capture().catch(console.error);
    }, CAPTURE_COALESCE_MS);
  }

  async function capture() {
    if (capturing) {
      captureAgain = true;
      return;
    }
    capturing = true;
    try {
      const result = await client.captureTerminal(record.terminalId, {
        start: -CAPTURE_LINES,
        stripAnsi: true,
        joinWrapped: true,
      });
      if (disposed) return;
      // A live terminal always has at least its screen rows; none means it is gone.
      if (result.totalLines === 0) {
        markClosed();
        return;
      }
      const settled = Date.now() >= settleAt;
      const output = readRunOutput({
        lines: result.lines,
        nonce: record.nonce,
        complete: result.totalLines <= CAPTURE_LINES,
        settled,
      });
      const known = useCodeRunStore.getState().records[key]?.exitCode;
      if (output.exitCode !== null)
        updateCodeRun(key, { exitCode: output.exitCode, durationSeconds: output.durationSeconds });
      setCodeRunLive(key, {
        kind: "output",
        lines: output.lines,
        screen: output.screen,
        secretInput: result.secretInput,
      });
      if (output.exitCode !== null) {
        dispose();
        if (known === null) onFinish({ exitCode: output.exitCode, lines: output.lines, watched });
        return;
      }
      watched = true;
      // A program that drew its screen and now waits (a password prompt in tmux) prints
      // nothing more, so look once more when the screen starts to count as the command's.
      if (!settled && output.lines.length === 0 && !settleTimer) {
        settleTimer = setTimeout(scheduleCapture, settleAt - Date.now());
      }
    } finally {
      capturing = false;
      if (captureAgain && !disposed) {
        captureAgain = false;
        scheduleCapture();
      }
    }
  }

  function markClosed() {
    const live = useCodeRunStore.getState().live[key];
    const lines = live?.kind === "output" || live?.kind === "terminalClosed" ? live.lines : [];
    setCodeRunLive(key, { kind: "terminalClosed", lines });
    dispose();
  }

  function dispose() {
    if (disposed) return;
    disposed = true;
    clearTimeout(timer);
    clearTimeout(settleTimer);
    void subscription.release().catch(console.error);
  }

  return dispose;
}

/**
 * Ctrl-C, as if typed. A command may clean up first or go on, so the run ends only with its exit
 * line; until then the card says it is stopping and keeps its controls.
 */
export async function interruptCodeRun(
  client: CodeRunClient,
  key: string,
  record: CodeRunRecord,
): Promise<void> {
  updateCodeRun(key, { stopped: true });
  await waitForCommandStart(client, record).catch(console.error);
  // Ended by itself, or closed, while this waited.
  if (useCodeRunStore.getState().records[key]?.exitCode !== null) return;
  client.sendTerminalInput(record.terminalId, { type: "input", data: "\u0003" });
}

/**
 * A Ctrl-C that lands while the shell still reads the typed command drops it, wrapper and all, and
 * then no exit line ever comes. So one pressed right after Run waits for the start line, and a
 * moment more for the command's own process.
 */
async function waitForCommandStart(
  client: CodeRunClient,
  record: Pick<CodeRunRecord, "terminalId" | "nonce" | "startedAt">,
): Promise<void> {
  // An adopted run's start is on the host's clock, which may be ahead.
  const deadline = Math.min(record.startedAt, Date.now()) + SCREEN_SETTLE_MS;
  let started = false;
  while (!started && Date.now() < deadline) {
    const { lines } = await client.captureTerminal(record.terminalId, {
      start: -CAPTURE_LINES,
      stripAnsi: true,
      joinWrapped: true,
    });
    started = hasRunStarted(lines, record.nonce);
    await new Promise((resolve) => setTimeout(resolve, CAPTURE_COALESCE_MS));
  }
}

/**
 * Sends what was typed into the card's answer box. Each line goes with its own Enter, the last
 * one too, the way a terminal pastes lines; `\r\n` counts as one break, and an empty answer is
 * one bare Enter. The text is not kept anywhere on this side.
 */
export function answerCodeRun(client: CodeRunClient, record: CodeRunRecord, answer: string): void {
  const data = answer
    .split(/\r\n|\r|\n/)
    .map((line) => `${line}\r`)
    .join("");
  client.sendTerminalInput(record.terminalId, { type: "input", data });
}

/** A single key the phone keyboard has no good way to type into the run. */
export type CodeRunKey = "enter" | "tab";

const KEY_INPUT: Record<CodeRunKey, string> = { enter: "\r", tab: "\t" };

export function pressCodeRunKey(client: CodeRunClient, record: CodeRunRecord, key: CodeRunKey) {
  client.sendTerminalInput(record.terminalId, { type: "input", data: KEY_INPUT[key] });
}
