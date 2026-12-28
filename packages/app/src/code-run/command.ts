import { trimBlankLines, untaggedShellCommand } from "./detect";

/** Fence languages whose body is a command a reader would paste into a shell. */
const SHELL_FENCE_LANGUAGES: Record<string, true> = {
  bash: true,
  sh: true,
  shell: true,
  zsh: true,
  console: true,
};

/** Whether a fence info string (`bash host=…`, `console`) tags a shell fence. */
export function isShellFenceLanguage(language: string | null | undefined): boolean {
  const fenceLanguage = language?.trim().split(/\s+/)[0]?.toLowerCase();
  return fenceLanguage !== undefined && Object.hasOwn(SHELL_FENCE_LANGUAGES, fenceLanguage);
}

const CONSOLE_PROMPT = /^\s*\$ ?(.*)$/;
const CONSOLE_CONTINUATION_PREFIX = /^\s*> ?/;
const COMMENT_LINE = /^\s*#/;
const PASSWORD_PROMPT = /\[sudo\] password for|password:|passphrase/i;
/** A line that ends by asking (`:`, `?` or `>`) and names a secret or says the answer stays hidden. */
const SECRET_PROMPT =
  /\b(?:password|passcode|secret|token|pin|(?:api|access|private|secret|2fa|recovery) (?:key|code)|hidden|(?:not|won't|will not) (?:be )?(?:shown|show|echoed|displayed)|no echo)\b.*[:?>]\s*$/i;

/**
 * The command a fence runs, or null when the fence is not a runnable shell block. Untagged
 * fences run only when they read as commands; other languages never run.
 */
export function shellFenceCommand(
  language: string | null | undefined,
  code: string,
): string | null {
  const fenceLanguage = language?.trim().split(/\s+/)[0]?.toLowerCase();
  if (!fenceLanguage) return untaggedShellCommand(code);
  if (!isShellFenceLanguage(fenceLanguage)) return null;
  const lines = code.replace(/\r\n?/g, "\n").split("\n");
  const commandLines = trimBlankLines(
    fenceLanguage === "console" ? consoleCommandLines(lines) : lines,
  );
  // A block of comments alone leaves the wrapping `{ }` group empty, which no shell accepts.
  const hasCommand = commandLines.some((line) => line.trim() !== "" && !COMMENT_LINE.test(line));
  return hasCommand ? commandLines.join("\n") : null;
}

/** `$ ` lines are commands; a trailing backslash carries the command onto the next line. */
function consoleCommandLines(lines: readonly string[]): string[] {
  const commands: string[] = [];
  let continuing = false;
  for (const line of lines) {
    if (continuing) {
      const continued = line.replace(CONSOLE_CONTINUATION_PREFIX, "");
      commands.push(continued);
      continuing = continued.endsWith("\\");
      continue;
    }
    const prompt = CONSOLE_PROMPT.exec(line);
    if (!prompt) continue;
    commands.push(prompt[1]);
    continuing = prompt[1].endsWith("\\");
  }
  return commands;
}

/**
 * The keystrokes that run a command in a fresh interactive POSIX shell and leave its timing and
 * exit status in the terminal text.
 *
 * - The first line turns on comments for zsh, which ignores `#` at its prompt by default.
 *   Other shells reject `setopt` silently.
 * - The `{ }` group makes the shell read every line before running any, so a command that
 *   reads stdin (sudo, a confirmation) cannot swallow the lines after it, and one status
 *   covers the whole block.
 * - The start and status lines are text stamped with the host's clock, so a card that
 *   reattaches after the command ended reads both from the captured screen. They are printed
 *   hidden (SGR 8): a capture keeps them, a person sees `$ <title>` and the output.
 * - The group clears the terminal first, which takes the echo of this wrapper away.
 * - Ctrl-C drops the rest of the typed line, so the status is also printed from the shell's next
 *   prompt (bash and zsh). An INT trap cannot do it: with one set, the shell runs the lines after
 *   the command Ctrl-C killed. The function runs once. Its name starts with `_paseo_precmd`, which
 *   Paseo's bash integration takes for its own prompt hook and not for a command he typed.
 */
export function buildRunInput(command: string, nonce: string, title: string): string {
  const shown = `'${title.replaceAll("'", "'\\''")}'`;
  const lines = [
    `: ${nonce}; setopt interactive_comments 2>/dev/null`,
    [
      "{ _paseo_precmd_run() { set -- $?",
      "unset -f _paseo_precmd_run",
      "PROMPT_COMMAND=${PROMPT_COMMAND#_paseo_precmd_run; }",
      `printf '\\n\\033[8m[exit %s %s] %s\\033[m\\n' "$1" "$(date +%s)" ${nonce}`,
      'return "$1"; }',
      'PROMPT_COMMAND="_paseo_precmd_run; ${PROMPT_COMMAND-}"',
      `if [ -n "\${ZSH_VERSION-}" ]; then eval 'precmd_functions+=(_paseo_precmd_run)'; fi`,
      // The title too: the shell integration would show this wrapper as the running program.
      `printf '\\033[H\\033[2J\\033[3J\\033]2;%s\\007$ %s\\n\\033[8m[start %s] %s\\033[m\\n' ${shown} ${shown} "$(date +%s)" ${nonce}`,
    ].join("; "),
    ...command.split("\n"),
    `}; _paseo_precmd_run ${nonce}`,
  ];
  return `${lines.join("\r")}\r`;
}

/** What a shell reports for a command Ctrl-C ended. */
export const INTERRUPTED_EXIT_CODE = 130;

export interface RunOutput {
  /** Lines the command printed, without the shell's echo of the wrapper. */
  lines: string[];
  exitCode: number | null;
  /** Whole seconds on the host's clock; null until the run ends. */
  durationSeconds: number | null;
  /**
   * The run's wrapper lines are gone from a screen that still shows text: a full-screen
   * program (tmux, vim, less) switched to the alternate screen, or the command cleared it.
   * `lines` is then the screen as it is now.
   */
  screen: boolean;
}

function startLinePattern(nonce: string): RegExp {
  return new RegExp(`^\\[start (\\d+)\\] ${nonce}$`);
}

/** Whether the shell has read the whole typed command and begun to run it. */
export function hasRunStarted(lines: readonly string[], nonce: string): boolean {
  const startLine = startLinePattern(nonce);
  return lines.some((line) => startLine.test(line));
}

/**
 * Reads a run's output from the terminal's captured text.
 *
 * `complete` says the capture starts at the top of the terminal. When it does not, and the
 * wrapper echo has scrolled out of the window, every captured line is output.
 *
 * `settled` says the shell has had time to echo the command. Before that, a screen without
 * the wrapper is the shell's own prompt; after it, the command drew that screen.
 */
export function readRunOutput(input: {
  lines: readonly string[];
  nonce: string;
  complete: boolean;
  settled: boolean;
}): RunOutput {
  const { lines, nonce, complete, settled } = input;
  const startLine = startLinePattern(nonce);
  const statusLine = new RegExp(`^\\[exit (\\d+) (\\d+)\\] ${nonce}$`);
  let echoEnd = -1;
  let statusIndex = -1;
  let startedAt: number | null = null;
  let exitCode: number | null = null;
  let durationSeconds: number | null = null;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    const status = statusLine.exec(line);
    if (status) {
      statusIndex = index;
      exitCode = Number(status[1]);
      if (startedAt !== null) durationSeconds = Math.max(0, Number(status[2]) - startedAt);
      break;
    }
    const start = startLine.exec(line);
    if (start) startedAt = Number(start[1]);
    if (line.includes(nonce)) echoEnd = index;
  }
  // The shell still shows the typed wrapper: it has not started the command yet.
  if (echoEnd !== -1 && startedAt === null && exitCode === null)
    return { lines: [], exitCode, durationSeconds, screen: false };
  if (echoEnd === -1 && complete) {
    if (!settled) return { lines: [], exitCode, durationSeconds, screen: false };
    // The command cleared the screen or switched to the alternate one. Show what it drew;
    // once the status line is back, the text above it is ordinary output.
    const end = statusIndex === -1 ? lines.length : statusIndex;
    const drawn = trimBlankLines(lines.slice(0, end));
    if (exitCode !== null) return { lines: drawn, exitCode, durationSeconds, screen: false };
    // A full screen pads its rows with blanks (tmux keeps its status bar on the last row);
    // the card follows the bottom, so long gaps would scroll the prompt out of view.
    const screen = drawn.filter(
      (line, index) => line.trim() !== "" || drawn[index - 1]?.trim() !== "",
    );
    return { lines: screen, exitCode, durationSeconds, screen: screen.length > 0 };
  }
  const end = statusIndex === -1 ? lines.length : statusIndex;
  const output = trimBlankLines(lines.slice(echoEnd + 1, end));
  return { lines: output, exitCode, durationSeconds, screen: false };
}

/**
 * What the command is waiting for. `named`: the printed line says password, so the field can
 * say so too; a hidden line the pty reported with no such word gets a plain masked field.
 */
export type RunPrompt =
  | { kind: "password"; sudo: boolean; named: boolean }
  | { kind: "confirm" }
  | null;

const CONFIRM_PROMPT = /\[y\/n\]|\(y\/n\)|\[yes\/no\]|\(yes\/no\)|continue\?/i;

/**
 * Reads the prompt from the line the command last printed. `screen` output is a whole screen
 * whose bottom row is often the program's own status bar (tmux), so the prompt may sit on the
 * last text line above it.
 */
export function readRunPrompt(lines: readonly string[], screen = false): RunPrompt {
  const textLines = lines.filter((line) => line.trim() !== "");
  const candidates = screen ? textLines.slice(-2).toReversed() : textLines.slice(-1);
  for (const line of candidates) {
    if (PASSWORD_PROMPT.test(line))
      return { kind: "password", sudo: /\[sudo\]/i.test(line), named: true };
    if (CONFIRM_PROMPT.test(line)) return { kind: "confirm" };
    if (SECRET_PROMPT.test(line)) return { kind: "password", sudo: false, named: false };
  }
  return null;
}

/**
 * The pty's echo flag beats the printed line when the host reads it (`secretInput` from a
 * capture). The text guess decides only when the pty cannot tell: raw mode (a password asked
 * inside ssh or tmux, or by a script under sudo, which runs it in a pty of its own) or a host
 * without the reading.
 */
export function resolveRunPrompt(input: {
  lines: readonly string[];
  screen: boolean;
  secretInput: boolean | undefined;
}): RunPrompt {
  const guess = readRunPrompt(input.lines, input.screen);
  if (input.secretInput === undefined) return guess;
  if (!input.secretInput) return guess?.kind === "password" ? null : guess;
  return guess?.kind === "password" ? guess : { kind: "password", sudo: false, named: false };
}

/** Commands worth a second look before the tap: elevated, or deleting recursively. */
export type CommandRisk = "admin" | "deletes" | null;

const COMMAND_SEPARATOR = /[\n;&|()]/;
const LEADING_ASSIGNMENTS = /^(?:[A-Za-z_]\w*=\S*\s+)+/;
const ELEVATED = /^(?:sudo|doas)(?:\s|$)/;
const RECURSIVE_DELETE = /\brm\s+(?:-[A-Za-z]*r[A-Za-z]*f|-[A-Za-z]*f[A-Za-z]*r|-r\s+-f|-f\s+-r)\b/;

export function commandRisk(command: string): CommandRisk {
  const segments = command.split(COMMAND_SEPARATOR);
  if (segments.some((segment) => ELEVATED.test(segment.trim().replace(LEADING_ASSIGNMENTS, ""))))
    return "admin";
  if (RECURSIVE_DELETE.test(command)) return "deletes";
  return null;
}

/** `3s`, `2m 05s`, `1h 02m`: compact enough for a status line on a phone. */
export function formatRunDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
  return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

const AGENT_OUTPUT_LIMIT = 8000;

export interface RunReport {
  command: string;
  output: readonly string[];
  /** Null when the run was stopped before it reported a status. */
  exitCode: number | null;
  labels: { exitStatus: string; stopped: string; truncated: string };
}

/** Markdown for the composer: the command, the tail of its output and how it ended. */
export function formatRunReport(report: RunReport): string {
  let output = report.output.join("\n");
  let truncated = false;
  if (output.length > AGENT_OUTPUT_LIMIT) {
    output = output.slice(output.length - AGENT_OUTPUT_LIMIT);
    output = output.slice(output.indexOf("\n") + 1);
    truncated = true;
  }
  const body = [`$ ${report.command}`, ...(truncated ? [report.labels.truncated] : []), output]
    .filter((part) => part !== "")
    .join("\n");
  const fence = "`".repeat(Math.max(3, longestBacktickRun(body) + 1));
  const ending =
    report.exitCode === null
      ? report.labels.stopped
      : `${report.labels.exitStatus} ${report.exitCode}`;
  return `${fence}console\n${body}\n${fence}\n${ending}`;
}

function longestBacktickRun(text: string): number {
  let longest = 0;
  for (const run of text.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  return longest;
}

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
