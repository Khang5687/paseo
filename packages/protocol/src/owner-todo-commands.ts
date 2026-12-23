/**
 * A to-do from the end of an agent's reply that names a C-number command (`run C19`) has a Run
 * button. Each one waits on the owner like an open question: it puts the chat in `needs_input`
 * and adds to the purple count (`features.ownerTodoCommands`). A to-do with no command stays
 * quiet, and so does an old one: its command may be wrong by now (owner decision Q643). A Run that
 * ends with exit 0 ticks it off.
 */
export function waitingCommandTodos<T extends { commands?: readonly unknown[]; old?: boolean }>(
  todos: readonly T[] | null | undefined,
): T[] {
  return (todos ?? []).filter((todo) => !todo.old && (todo.commands?.length ?? 0) > 0);
}

/** How many of a chat's to-dos wait on the owner: the host's `needs_input` input. */
export function countWaitingCommandTodos(
  todos: readonly { commands?: readonly unknown[]; old?: boolean }[] | null | undefined,
): number {
  return waitingCommandTodos(todos).length;
}

/** Lines of output a to-do run's message carries (owner decision Q585). */
export const TODO_RUN_TAIL_LINES = 30;
/** Most bytes (UTF-8) of output a to-do run's message carries; the end is kept. */
export const TODO_RUN_TAIL_BYTES = 4096;

export interface TodoRunMessage {
  /** "C19". */
  label: string;
  exitCode: number;
  /** The end of the output, already trimmed by `todoRunTail`. Empty: the short line. */
  lines: string[];
  /** The full log, on the host that ran the command. */
  log?: { path: string; host: string };
}

// Escape sequences strip-ansi leaves behind, and C0 controls other than tab (\r, bell, backspace).
const CONTROL_CHARACTERS =
  // eslint-disable-next-line no-control-regex -- matching control characters is the point.
  /\u001b\[[0-?]*[ -/]*[@-~]|\u001b[\]P^_][^\u0007\u001b]*(?:\u0007|\u001b\\)?|\u001b.|[\u0000-\u0008\u000b-\u001f\u007f]/g;

/**
 * The end of a run's output for its message: control codes removed, blank lines at both ends
 * dropped, the last `TODO_RUN_TAIL_LINES` lines, then at most `TODO_RUN_TAIL_BYTES` bytes, cut
 * from the front so the end stays whole.
 */
export function todoRunTail(lines: readonly string[]): string[] {
  const clean = lines.map((line) => line.replace(CONTROL_CHARACTERS, "").trimEnd());
  let start = 0;
  let end = clean.length;
  while (start < end && clean[start] === "") start += 1;
  while (end > start && clean[end - 1] === "") end -= 1;
  const tail = clean.slice(Math.max(start, end - TODO_RUN_TAIL_LINES), end);
  const kept: string[] = [];
  let budget = TODO_RUN_TAIL_BYTES;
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

/**
 * What the chat gets when a Run of one of its to-dos ends: `ran C19, exit 0`, then the end of the
 * output in a fence and where the full log is. The app folds it (`splitTodoRunResults`).
 */
export function formatTodoRunMessage(message: TodoRunMessage): string {
  const head = `ran ${message.label}, exit ${message.exitCode}`;
  const logLine = message.log ? `full log on ${message.log.host}: ${message.log.path}` : null;
  if (message.lines.length === 0) return logLine ? `${head}\n${logLine}` : head;
  const body = message.lines.join("\n");
  const fence = "`".repeat(Math.max(3, longestBacktickRun(body) + 1));
  const count = message.lines.length;
  const parts = [
    `${head}, last ${count} ${count === 1 ? "line" : "lines"}:`,
    `${fence}text`,
    body,
    fence,
  ];
  if (logLine) parts.push(logLine);
  return parts.join("\n");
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

// One result at the start of the rest of a message: the short line, or the line with its fenced
// output, then the log line when there is one. Ends at a blank line or the end of the message.
const TODO_RUN_BLOCK =
  /^ran (\S+), exit (-?\d+)(?:, last (\d+) lines?:\n(`{3,})text\n([\s\S]*?)\n\4(?=\n|$))?(?:\nfull log on ([^\n]+?): ([^\n]+))?(?=\n\n|$)/;

/**
 * Splits the run results `appendTodoRunResults` put at the end of a message from the owner's own
 * words. A message that is only results has empty text; one with none returns no runs.
 */
export function splitTodoRunResults(message: string): { text: string; runs: TodoRunMessage[] } {
  // A results section starts the message or follows a blank line, and runs to the end.
  for (let start = 0; start !== -1; start = message.indexOf("\n\nran ", start + 1)) {
    const from = start === 0 ? 0 : start + 2;
    if (start === 0 && !message.startsWith("ran ")) continue;
    const runs = readTodoRunBlocks(message.slice(from));
    if (runs) return { text: message.slice(0, start === 0 ? 0 : start), runs };
  }
  return { text: message, runs: [] };
}

function readTodoRunBlocks(section: string): TodoRunMessage[] | null {
  const runs: TodoRunMessage[] = [];
  let rest = section;
  while (true) {
    const match = TODO_RUN_BLOCK.exec(rest);
    if (!match) return null;
    const lines = match[5] === undefined ? [] : match[5].split("\n");
    if (match[3] !== undefined && lines.length !== Number(match[3])) return null;
    const run: TodoRunMessage = { label: match[1], exitCode: Number(match[2]), lines };
    if (match[6] !== undefined && match[7] !== undefined)
      run.log = { host: match[6], path: match[7] };
    runs.push(run);
    rest = rest.slice(match[0].length);
    if (rest === "") return runs;
    rest = rest.slice(2);
  }
}

function longestBacktickRun(text: string): number {
  let longest = 0;
  for (const run of text.match(/`+/g) ?? []) longest = Math.max(longest, run.length);
  return longest;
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
