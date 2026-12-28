import { mkdir, readdir, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Run logs kept per host; the oldest go first, so the folder never fills the disk. */
export const MAX_RUN_LOGS = 50;
const NAME_LENGTH = 64;

/** The run's `[start …]` and `[exit …]` lines, which the app's wrapper prints with the nonce. */
export function findRunLines(
  lines: readonly string[],
  nonce: string,
): {
  start?: { index: number; at: number };
  exit?: { index: number; code: number; at: number };
} {
  const end = `] ${nonce}`;
  let start: { index: number; at: number } | undefined;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index].trimEnd();
    if (!line.endsWith(end)) continue;
    const started = /^\[start (\d+)\] /.exec(line);
    if (started) start = { index, at: Number(started[1]) };
    const exited = /^\[exit (\d+) (\d+)\] /.exec(line);
    if (exited) return { start, exit: { index, code: Number(exited[1]), at: Number(exited[2]) } };
  }
  return { start };
}

/**
 * One Run's output from the terminal's plain text: the lines between the run's `[start …]` and
 * `[exit …]` lines (the app's wrapper prints both with the nonce). A start line that scrolled out
 * of the terminal's history leaves the output from the top; a missing exit line, to the end.
 */
export function extractRunOutput(lines: readonly string[], nonce: string): string[] {
  const { start, exit } = findRunLines(lines, nonce);
  const output = lines.slice(start ? start.index + 1 : 0, exit?.index);
  while (output.length > 0 && output[output.length - 1].trim() === "") output.pop();
  return output;
}

/**
 * Writes one Run's output to `<dir>/<name>-<nonce>.log` and drops the oldest logs past
 * `MAX_RUN_LOGS`. The `.log` ending lets agents read it under `~/.paseo`, where their secret guard
 * allows only `*.log` files. Returns the file's path.
 */
export async function saveRunLog(input: {
  dir: string;
  name: string;
  nonce: string;
  lines: readonly string[];
}): Promise<string> {
  await mkdir(input.dir, { recursive: true, mode: 0o700 });
  const path = join(
    input.dir,
    `${safeFilePart(input.name, "run")}-${safeFilePart(input.nonce, "nonce")}.log`,
  );
  const text = input.lines.length === 0 ? "" : `${input.lines.join("\n")}\n`;
  // Output can hold anything the command printed; only this user reads it.
  await writeFile(path, text, { mode: 0o600 });
  await pruneRunLogs(input.dir);
  return path;
}

async function pruneRunLogs(dir: string): Promise<void> {
  const names = (await readdir(dir)).filter((name) => name.endsWith(".log"));
  if (names.length <= MAX_RUN_LOGS) return;
  // A save running at the same time may delete a file between the list and its stat.
  const found = await Promise.all(
    names.map(async (name) => {
      const path = join(dir, name);
      const info = await stat(path).catch(() => null);
      return info ? { path, modified: info.mtimeMs } : null;
    }),
  );
  const logs = found.filter((log) => log !== null);
  logs.sort((left, right) => right.modified - left.modified);
  await Promise.all(logs.slice(MAX_RUN_LOGS).map((log) => unlink(log.path).catch(() => {})));
}

function safeFilePart(text: string, fallback: string): string {
  const safe = text.replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, NAME_LENGTH);
  return safe.replace(/^_+|_+$/g, "") || fallback;
}
