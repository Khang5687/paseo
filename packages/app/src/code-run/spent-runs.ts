import type { CodeRunClient } from "./runner";
import type { CodeRunRecord } from "./store";

/** Runs that ended well and keep their terminal in the chat's drawer, the newest ones. */
export const KEPT_CLEAN_RUNS = 3;
const TAIL_LINES = 40;

/**
 * The runs whose terminals a new run may close: the one it replaces, and the chat's clean ones
 * past the newest few. A run that failed stays, for him to read.
 */
export function spentRuns(
  records: Readonly<Record<string, CodeRunRecord>>,
  chatKey: string,
  replaced: CodeRunRecord | null,
): CodeRunRecord[] {
  const clean = Object.entries(records)
    .filter(([key, run]) => key.startsWith(`${chatKey}\u0000`) && run.inDrawer)
    .map(([, run]) => run)
    .filter((run) => run.exitCode === 0 && run.terminalId !== replaced?.terminalId)
    .sort((left, right) => right.startedAt - left.startedAt)
    .slice(KEPT_CLEAN_RUNS);
  return replaced && replaced.exitCode !== null ? [replaced, ...clean] : clean;
}

function textLines(lines: readonly string[]): string[] {
  return lines.map((line) => line.trimEnd()).filter((line) => line !== "");
}

/**
 * Nothing happened in the terminal since its run ended: under the exit line stands the prompt a
 * new terminal of the same chat shows, and no more. A prompt that changes (a clock, another
 * folder) reads as used, which keeps the terminal.
 */
export function isUntouchedSince(
  nonce: string,
  tail: readonly string[],
  freshScreen: readonly string[],
): boolean {
  const end = tail.findLastIndex((line) => line.startsWith("[exit ") && line.endsWith(nonce));
  if (end === -1) return false;
  const after = textLines(tail.slice(end + 1));
  const prompt = textLines(freshScreen).slice(-after.length);
  return (
    after.length > 0 &&
    prompt.length === after.length &&
    after.every((line, index) => line === prompt[index])
  );
}

/** Closes the terminals of `runs` that nobody used since. One it cannot check stays open. */
export async function closeSpentRuns(input: {
  client: CodeRunClient;
  runs: readonly CodeRunRecord[];
  workspaceId: string;
  /** What a new terminal of this chat shows before its command is typed. */
  freshScreen: readonly string[];
  /** The terminal the open drawer shows. */
  shownTerminalId: string | null;
}): Promise<void> {
  const { client, runs, workspaceId, freshScreen, shownTerminalId } = input;
  const { terminals } = await client.listTerminals(undefined, undefined, { workspaceId });
  const open = new Set(terminals.map((terminal) => terminal.id));
  // Closed below or by hand: a run outlives its terminal on its card.
  const candidates = runs.filter(
    (run) => open.has(run.terminalId) && run.terminalId !== shownTerminalId,
  );
  await Promise.all(
    candidates.map(async (run) => {
      const { lines } = await client.captureTerminal(run.terminalId, {
        start: -TAIL_LINES,
        stripAnsi: true,
        joinWrapped: true,
      });
      if (isUntouchedSince(run.nonce, lines, freshScreen))
        await client.killTerminal(run.terminalId);
    }),
  );
}
