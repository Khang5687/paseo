import { hashCode, RUN_NONCE_PREFIX } from "./command";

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

export function formatRunName(command: string, fenceHash: string, nonce: string): string {
  const id = nonce.slice(RUN_NONCE_PREFIX.length);
  return `${cut(runTitle(command), LABEL_LENGTH)} [run ${fenceHash}${commandHash(command)}-${id}]`;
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
