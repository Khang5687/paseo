import type { AgentTodoRunResult } from "./messages.js";

/**
 * A to-do from the end of an agent's reply that names a C-number command (`run C19`) has a Run
 * button. Each one waits on the owner like an open question: it puts the chat in `needs_input`
 * and adds to the purple count (`features.ownerTodoCommands`). A to-do with no command stays
 * quiet, and so does an old one: its command may be wrong by now (owner decision Q643). A Run that
 * ends with exit 0 ticks it off, or only its command when the item holds another job too.
 */
export function waitingCommandTodos<
  T extends { commands?: readonly { ranAt?: string }[]; old?: boolean },
>(todos: readonly T[] | null | undefined): T[] {
  return (todos ?? []).filter((todo) => !todo.old && openTodoCommands(todo).length > 0);
}

/** The commands of a to-do that have not run yet: what Skip leaves out. */
export function openTodoCommands<T extends { ranAt?: string }>(todo: {
  commands?: readonly T[];
}): T[] {
  return (todo.commands ?? []).filter((command) => !command.ranAt);
}

/** How many of a chat's to-dos wait on the owner: the host's `needs_input` input. */
export function countWaitingCommandTodos(
  todos: readonly { commands?: readonly { ranAt?: string }[]; old?: boolean }[] | null | undefined,
): number {
  return waitingCommandTodos(todos).length;
}

// "then run C4" is left out: whoever runs C4 has done what comes before it.
const RUN_AFTER_JOB =
  /^(.+?)[\s,;]+(?:and|và)\s+((?:please\s+)?(?:run|chạy)\s+C\d+(?![\p{L}\p{N}]).*)$/isu;

/**
 * An item that holds two jobs, the run as the second: "send the email, and run C21 to delete the
 * copy" is "send the email" and "run C21 to delete the copy". Null for any other item.
 */
export function splitJobBeforeRun(text: string): { job: string; run: string } | null {
  const match = RUN_AFTER_JOB.exec(text);
  if (!match || /(?<![\p{L}\p{N}])C\d+/iu.test(match[1])) return null;
  return { job: match[1].trim(), run: match[2] };
}

// What follows the last C-number: ", then restart the phone". With a subject it is what happens next
// and not his to do: "then I publish the site". So is a name, which starts with a capital.
const JOB_AFTER_RUN =
  /^\s*,?\s*(?:(?:and|và)(?:\s+then)?|then|rồi)\s+(?!(?:a|all|an|anh|agents?|bạn|both|each|em|everything|i|it|its|mình|my|nó|nothing|one|our|that|the|there|they|this|tôi|we|you|your)(?![\p{L}\p{N}]))\p{Ll}/u;

/** Whether the item still has a job for him once its commands ran. In doubt it has none. */
export function hasJobBesideRun(text: string): boolean {
  if (splitJobBeforeRun(text)) return true;
  const afterRuns = text
    .replace(/\([^()]*\)/g, " ")
    .split(/(?<![\p{L}\p{N}])C\d+(?![\p{L}\p{N}])/u);
  return afterRuns.length > 1 && JOB_AFTER_RUN.test(afterRuns.at(-1) ?? "");
}

/** Lines of output a run's message carries (owner decision Q585). */
export const TODO_RUN_TAIL_LINES = 30;
/** Most bytes (UTF-8) of output a run's message carries; the end is kept. */
export const TODO_RUN_TAIL_BYTES = 4096;
/** Longest command a run's message carries; the start is kept. */
const RUN_COMMAND_MAX = 16_000;
const RUN_LABEL_MAX = 40;

/** A finished run in a chat message: a C-number command's, or any other command's. */
export interface TodoRunMessage {
  /** "C19", or `runCommandLabel(command)` when the command has no C-number. */
  label: string;
  /** The whole command, only when it has no C-number: the chat already knows what C19 is. */
  command?: string;
  /** Null when the run was stopped before it reported a code. */
  exitCode: number | null;
  /** The end of the output, already trimmed by `todoRunTail`. Empty: the short line. */
  lines: string[];
  /** The full log, on the host that ran the command. */
  log?: { path: string; host: string };
}

/** A result waiting on the chat, as the message that carries it writes it. */
export function todoRunMessage(result: AgentTodoRunResult): TodoRunMessage {
  return {
    label: result.label,
    ...(result.command === undefined ? {} : { command: result.command }),
    exitCode: result.stopped ? null : result.exitCode,
    lines: result.lines,
    ...(result.log ? { log: result.log } : {}),
  };
}

// Escape sequences strip-ansi leaves behind, and C0 controls other than tab (\r, bell, backspace).
const CONTROL_CHARACTERS =
  // eslint-disable-next-line no-control-regex -- matching control characters is the point.
  /\u001b\[[0-?]*[ -/]*[@-~]|\u001b[\]P^_][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\u001b.|[\u0000-\u0008\u000b-\u001f\u007f]/g;

/**
 * The end of a run's output for its message: control codes removed, blank lines at both ends
 * dropped, the last lines, then at most so many bytes (`TODO_RUN_TAIL_LINES` and
 * `TODO_RUN_TAIL_BYTES` unless the caller sets its own), cut from the front so the end stays whole.
 */
export function todoRunTail(
  lines: readonly string[],
  limit: { lines: number; bytes: number } = {
    lines: TODO_RUN_TAIL_LINES,
    bytes: TODO_RUN_TAIL_BYTES,
  },
): string[] {
  const clean = lines.map((line) => line.replace(CONTROL_CHARACTERS, "").trimEnd());
  let start = 0;
  let end = clean.length;
  while (start < end && clean[start] === "") start += 1;
  while (end > start && clean[end - 1] === "") end -= 1;
  const tail = clean.slice(Math.max(start, end - limit.lines), end);
  const kept: string[] = [];
  let budget = limit.bytes;
  for (let index = tail.length - 1; index >= 0; index -= 1) {
    const line = tail[index];
    // Each kept line costs its bytes plus the newline that joins it.
    const cost = utf8Length(line) + (kept.length > 0 ? 1 : 0);
    if (cost <= budget) {
      kept.unshift(line);
      budget -= cost;
      continue;
    }
    if (kept.length === 0) kept.unshift(utf8Tail(line, budget));
    break;
  }
  return kept;
}

/** A command as a message carries it: control codes and blank lines around it removed. */
export function cleanRunCommand(command: string): string {
  const clean = command
    .replace(/\r\n?/g, "\n")
    .replace(CONTROL_CHARACTERS, "")
    .replace(/^(?:[ \t]*\n)+/, "")
    .trimEnd();
  if (clean.length <= RUN_COMMAND_MAX) return clean;
  // Never ends on half a character.
  return `${clean.slice(0, RUN_COMMAND_MAX).replace(/[\uD800-\uDBFF]$/, "")}…`;
}

const COMMENT_LINES = /^(?:[ \t]*(?:#.*)?\n)+/;
const LEADING_CD = /^cd[ \t]+[^;&|\n]+(?:&&|;|\n)\s*(?=\S)/;
const LEADING_ASSIGNMENTS = /^(?:[A-Za-z_]\w*=(?:"[^"]*"|'[^']*'|[^\s"'])*[ \t]+)+(?=\S)/;
const LEADING_ADMIN = /^(?:sudo|doas)[ \t]+(?=[^-\s])/;
/** A word that reads as itself: no flag, quote, variable or shell operator. */
const PLAIN_WORD = /^[\w.@%+=:,/~][\w.@%+=:,/~-]*$/;
const PATH = /^(?:~|\.{0,2})\//;

/**
 * What a command without a C-number goes by: the program's own name and its first word,
 * `/opt/scripts/type-login shop --code` as `type-login shop`.
 */
export function runCommandLabel(command: string): string {
  const line = command
    .replace(COMMENT_LINES, "")
    .trimStart()
    .replace(LEADING_CD, "")
    .replace(LEADING_ASSIGNMENTS, "")
    .replace(LEADING_ADMIN, "")
    .split("\n", 1)[0];
  const [program = "", next = ""] = line.split(/\s+/);
  const name = pathName(program.replace(/["']/g, "").replace(/[;&|)]+$/, "")) || line.trim();
  const word = next.replace(/[;&|)]+$/, "");
  const label =
    !/[;&|)]$/.test(program) && PLAIN_WORD.test(word)
      ? `${name} ${PATH.test(word) ? pathName(word) : word}`
      : name;
  const characters = Array.from(label);
  if (characters.length <= RUN_LABEL_MAX) return label;
  return `${characters.slice(0, RUN_LABEL_MAX - 1).join("")}…`;
}

function pathName(word: string): string {
  return word.replace(/\/+$/, "").split("/").at(-1) || word;
}

/**
 * What the chat gets for a finished run: `ran C19, exit 0`, then the end of the output in a fence
 * and where the full log is. A command without a C-number is written out in a fence of its own.
 * The app folds both (`splitTodoRunResults`).
 */
export function formatTodoRunMessage(message: TodoRunMessage): string {
  const ended = message.exitCode === null ? "stopped" : `exit ${message.exitCode}`;
  const count = message.lines.length;
  const tail = count === 0 ? null : `last ${count} ${count === 1 ? "line" : "lines"}:`;
  const parts: string[] = [];
  if (message.command === undefined) {
    const head = `ran ${message.label}, ${ended}`;
    parts.push(tail ? `${head}, ${tail}` : head);
  } else {
    parts.push(`ran this command, ${ended}:`, fenced("bash", message.command));
    if (tail) parts.push(tail);
  }
  if (tail) parts.push(fenced("text", message.lines.join("\n")));
  if (message.log) parts.push(`full log on ${message.log.host}: ${message.log.path}`);
  return parts.join("\n");
}

/** A fence longer than any run of backticks in its body, so nothing in the body closes it. */
export function fenced(language: string, body: string): string {
  let longest = 0;
  for (const run of body.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}${language}\n${body}\n${fence}`;
}

/**
 * The owner's message with the run results that waited in the composer (owner decision Q606):
 * the text, a blank line, then each result as `formatTodoRunMessage` writes it, a blank line
 * between them. `splitTodoRunResults` reads it back.
 */
export function appendTodoRunResults(text: string, runs: readonly TodoRunMessage[]): string {
  if (runs.length === 0) return text;
  const blocks = runs.map(formatTodoRunMessage).join("\n\n");
  const head = text.trimEnd();
  return head ? `${head}\n\n${blocks}` : blocks;
}

// One result at the start of the rest of a message: the C-number line or the command in its fence,
// then the fenced output and the log line when there are any. Ends at a blank line or the end of
// the message.
const TODO_RUN_BLOCK =
  /^ran (?:(?<label>C\d+), (?:exit (?<code>-?\d+)|stopped)|this command, (?:exit (?<commandCode>-?\d+)|stopped):\n(?<commandFence>`{3,})bash\n(?<command>[\s\S]*?)\n\k<commandFence>)(?:(?:, |\n)last \d+ lines?:\n(?<fence>`{3,})text\n(?<output>[\s\S]*?)\n\k<fence>(?=\n|$))?(?:\nfull log on (?<host>[^\n]+?): (?<path>[^\n]+))?(?=\n\n|$)/;

/**
 * Splits the run results `appendTodoRunResults` put at the end of a message from the owner's own
 * words. A message that is only results has empty text; one with none returns no runs. Only text
 * `formatTodoRunMessage` writes letter for letter counts, so words that look like a result stay
 * words.
 */
export function splitTodoRunResults(message: string): { text: string; runs: TodoRunMessage[] } {
  // A results section starts the message or follows a blank line, and runs to the end.
  for (let start = 0; start !== -1; start = message.indexOf("\n\nran ", start + 1)) {
    const from = start === 0 ? 0 : start + 2;
    if (start === 0 && !message.startsWith("ran ")) continue;
    const section = message.slice(from);
    const runs = readTodoRunBlocks(section);
    if (runs && appendTodoRunResults("", runs) === section)
      return { text: message.slice(0, start), runs };
  }
  return { text: message, runs: [] };
}

function readTodoRunBlocks(section: string): TodoRunMessage[] | null {
  const runs: TodoRunMessage[] = [];
  let rest = section;
  while (true) {
    const match = TODO_RUN_BLOCK.exec(rest);
    if (!match?.groups) return null;
    const { label, command = "", output, host, path } = match.groups;
    const code = match.groups.code ?? match.groups.commandCode;
    runs.push({
      ...(label ? { label } : { label: runCommandLabel(command), command }),
      exitCode: code === undefined ? null : Number(code),
      lines: output === undefined ? [] : output.split("\n"),
      ...(host && path ? { log: { host, path } } : {}),
    });
    rest = rest.slice(match[0].length);
    if (rest === "") return runs;
    rest = rest.slice(2);
  }
}

function utf8Length(text: string): number {
  let bytes = 0;
  for (const character of text) bytes += utf8CharLength(character);
  return bytes;
}

function utf8CharLength(character: string): number {
  const code = character.codePointAt(0)!;
  if (code < 0x80) return 1;
  if (code < 0x800) return 2;
  if (code < 0x10000) return 3;
  return 4;
}

/** The longest end of `text` that fits in `bytes`, never splitting a character. */
function utf8Tail(text: string, bytes: number): string {
  const characters = Array.from(text);
  let used = 0;
  let start = characters.length;
  while (start > 0) {
    const cost = utf8CharLength(characters[start - 1]);
    if (used + cost > bytes) break;
    used += cost;
    start -= 1;
  }
  return characters.slice(start).join("");
}
