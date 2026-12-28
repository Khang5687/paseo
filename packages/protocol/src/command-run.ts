// What the app's Run card and the host both know about a run: its nonce, its terminal's name and
// how a run reads. The card starts runs (packages/app/src/code-run); the host watches them
// (docs/run-tells.md).

export const RUN_NONCE_PREFIX = "paseo-run-";

/** Short random token that marks one run's wrapper lines in the terminal. */
export function createRunNonce(): string {
  return `${RUN_NONCE_PREFIX}${Math.random().toString(36).slice(2, 10)}`;
}

/** Stable identity of a fence's text inside one message. */
export function hashCode(code: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < code.length; index += 1) {
    hash ^= code.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16);
}

/**
 * A run whose command did not reach its terminal by then never started, and the host says so. The
 * app types it seconds after it opens the terminal, and not at all once this time is nearly up.
 */
export const RUN_START_WITHIN_MS = 60_000;

/** What a shell reports for a command Ctrl-C ended. */
export const INTERRUPTED_EXIT_CODE = 130;

/** `3s`, `2m 05s`, `1h 02m`: compact enough for a status line on a phone. */
export function formatRunDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/**
 * A run's identity travels in its terminal's name, which the host lists to every device:
 * `npm test [run <fence><command>-<nonce>]`. The host needs no field for it, and it survives a
 * daemon restart with the terminal. `terminalNameLabel` is what people see.
 */
const RUN_TAG = / \[run ([0-9a-f]{8})([0-9a-f]{8})-([a-z0-9]+)\]$/;
const LABEL_LENGTH = 40;
const TITLE_LENGTH = 200;

export interface RunName {
  /** The command's title, cut to fit a tab. */
  label: string;
  /** The message and block the run was started from (`codeRunFenceHash`). */
  fenceHash: string;
  /** The command that ran, which he may have edited first (`commandHash`). */
  commandHash: string;
  nonce: string;
}

function paddedHash(text: string): string {
  return hashCode(text).padStart(8, "0");
}

export function commandHash(command: string): string {
  return paddedHash(command);
}

export function codeRunFenceHash(messageKey: string, codeHash: string): string {
  return paddedHash(`${messageKey}\u0000${codeHash}`);
}

function cut(text: string, length: number): string {
  return text.length > length ? `${text.slice(0, length - 1)}…` : text;
}

/** One printable line for the top of the run's terminal: the command's first that is no comment. */
export function runTitle(command: string): string {
  const lines = command.split("\n").map((line) => line.replace(/\p{Cc}+/gu, " ").trim());
  const firstLine = lines.find((line) => line !== "" && !line.startsWith("#")) ?? "";
  return cut(firstLine, TITLE_LENGTH);
}

/** The title cut to fit a tab or one line of a message. */
export function runTabLabel(command: string): string {
  return cut(runTitle(command), LABEL_LENGTH);
}

export function formatRunName(command: string, fenceHash: string, nonce: string): string {
  const id = nonce.slice(RUN_NONCE_PREFIX.length);
  return `${runTabLabel(command)} [run ${fenceHash}${commandHash(command)}-${id}]`;
}

/** Null for a terminal no Run card started. */
export function parseRunName(name: string): RunName | null {
  const match = RUN_TAG.exec(name);
  if (!match) return null;
  return {
    label: name.slice(0, match.index),
    fenceHash: match[1],
    commandHash: match[2],
    nonce: `${RUN_NONCE_PREFIX}${match[3]}`,
  };
}

/** A terminal's name as people read it. */
export function terminalNameLabel(name: string): string {
  return name.replace(RUN_TAG, "");
}
