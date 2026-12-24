import { createHash } from "node:crypto";
import type { AgentOwnerTodo, AgentOwnerTodoCommand } from "@getpaseo/protocol/messages";
import {
  hasJobBesideRun,
  openTodoCommands,
  splitJobBeforeRun,
} from "@getpaseo/protocol/owner-todo-commands";

/**
 * The owner's own to-dos, from the `Left to do` section that ends an agent's reply:
 *
 *   Left to do:
 *   - **You:** answer Q277 to Q286 from the demo page;
 *   - **You, from before:**
 *     - install the phone app by hand once;
 *     - run C19 (deletes the leftover folder) and C20 (...);
 *   - **Me:** start the build.
 *
 * Every item under a bullet whose label starts with "You" is the owner's: one per sub-bullet, or
 * the bullet's own text when it has none. Any other label (Me, Builder, a subagent) is not.
 * An item that names `C19` links to the command the agent gave as `C19: what it does` with a
 * fenced block under it, in this reply or an earlier one. A line right under the command gives the
 * owner reasons not to run it, `Skip C19 if: you pick option 1; the form is already sent`.
 */

const LEFT_TO_DO = /^\s*(?:#{1,6}\s+)?[*_`]*left to do[*_`]*\s*(?::[*_`]*\s*(.*))?$/i;
const LIST_ITEM = /^(\s*)(?:[-*+]|\d+[.)])\s+(.*)$/;
const BOLD_LABEL = /^(?:\*\*|__)(.+?)(?:\*\*|__)\s*:?\s*(.*)$/;
const PLAIN_LABEL = /^([A-Za-z][^:*`]{0,40}):\s*(.*)$/;
const OWNER_LABEL = /^you\b/i;
const EMPTY_ITEM = /^(?:none|nothing(?: left)?|n\/a|-+)\.?$/i;
const COMMAND_LINE = /^[\s>*-]*\*{0,2}(C\d+)\*{0,2}\s*:\*{0,2}\s*(.*)$/;
const INLINE_COMMAND = /^`([^`]+)`/;
const FENCE_OPEN = /^\s*(`{3,}|~{3,})\s*(.*)$/;
const SKIP_LINE = /^[\s>*_-]*skip\s+(C\d+)\s+if[*_]*\s*:[*_]*\s*(.*)$/i;
const COMMAND_MENTION = /\bC\d+\b/g;
// Skip reasons are buttons: a few short ones.
const MAX_SKIP_REASONS = 4;
const MAX_SKIP_REASON_CHARS = 80;
const MAX_TITLE_CHARS = 200;
// A chat never lists more to-dos than this.
const MAX_TODOS = 50;
// Done items remembered per chat; the oldest are forgotten first.
const MAX_DONE = 200;

/** What a to-do's words reduce to, so a reworded list (case, punctuation, emphasis) still matches. */
export function normalizeTodoText(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

function cleanItemText(text: string): string {
  return text
    .replace(/\*\*|__|`/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/(?:[\s;,]|\band)+$/i, "")
    .trim();
}

interface TopBullet {
  text: string;
  children: string[];
}

/** The `Left to do` section's lines, or null when the reply has none. The last section wins. */
function findSection(lines: readonly string[]): { inline: string; body: string[] } | null {
  let start = -1;
  let inline = "";
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const match = LEFT_TO_DO.exec(lines[index]);
    if (match) {
      start = index;
      inline = (match[1] ?? "").trim();
      break;
    }
  }
  if (start === -1) return null;
  const body: string[] = [];
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index];
    // The section is a list; the first line that is neither a list item, an indented
    // continuation nor blank ends it (`Parked:`, `Board:`).
    if (line.trim() !== "" && !LIST_ITEM.test(line) && !/^\s+\S/.test(line)) break;
    body.push(line);
  }
  return { inline, body };
}

function readBullets(section: { inline: string; body: string[] }): TopBullet[] {
  const bullets: TopBullet[] = [];
  if (section.inline) bullets.push({ text: section.inline, children: [] });
  let topIndent: number | null = null;
  let childIndent: number | null = null;
  for (const line of section.body) {
    if (line.trim() === "") continue;
    const item = LIST_ITEM.exec(line);
    const current = bullets.at(-1);
    if (!item) {
      // A wrapped line belongs to whatever it continues.
      if (!current) continue;
      if (current.children.length > 0) {
        current.children[current.children.length - 1] += ` ${line.trim()}`;
      } else current.text += ` ${line.trim()}`;
      continue;
    }
    const indent = item[1].replace(/\t/g, "    ").length;
    topIndent ??= indent;
    if (indent <= topIndent || !current) {
      bullets.push({ text: item[2], children: [] });
      childIndent = null;
      continue;
    }
    childIndent ??= indent;
    const last = current.children.length - 1;
    if (indent <= childIndent || last < 0) current.children.push(item[2]);
    // A deeper sub-bullet is part of the item above it.
    else current.children[last] = `${current.children[last].replace(/[\s;,]+$/, "")}; ${item[2]}`;
  }
  return bullets;
}

function splitLabel(text: string): { label: string | null; rest: string } {
  const trimmed = text.trim();
  const bold = BOLD_LABEL.exec(trimmed);
  if (bold) return { label: bold[1].replace(/:\s*$/, "").trim(), rest: bold[2] };
  const plain = PLAIN_LABEL.exec(trimmed);
  if (plain) return { label: plain[1].trim(), rest: plain[2] };
  return { label: null, rest: trimmed };
}

/**
 * The owner's items in a reply's `Left to do` section, in order and without repeats. Null when
 * the reply has no such section: a reply that does not list leaves the chat's list as it was.
 */
export function parseOwnerTodoTexts(reply: string | null | undefined): string[] | null {
  if (!reply) return null;
  const section = findSection(reply.split("\n"));
  if (!section) return null;
  const texts: string[] = [];
  const seen = new Set<string>();
  for (const bullet of readBullets(section)) {
    const { label, rest } = splitLabel(bullet.text);
    if (!label || !OWNER_LABEL.test(label)) continue;
    const items = bullet.children.length > 0 ? bullet.children : [rest];
    for (const raw of items) {
      const text = cleanItemText(raw);
      const key = normalizeTodoText(text);
      if (!key || EMPTY_ITEM.test(text) || seen.has(key)) continue;
      seen.add(key);
      texts.push(text);
    }
  }
  return texts;
}

/**
 * The reasons on the `Skip C19 if: a; b` line right under C19's command, which starts at `from`
 * (one blank line may come first). A reason too long for a button is left out, not cut: half a
 * reason can say something else.
 */
function readSkipReasons(
  lines: readonly string[],
  from: number,
  label: string,
): { skipReasons?: string[] } {
  const match = SKIP_LINE.exec(lines[lines[from]?.trim() === "" ? from + 1 : from] ?? "");
  if (match?.[1].toUpperCase() !== label) return {};
  const reasons = match[2]
    .split(";")
    .map(cleanItemText)
    .filter((reason) => reason !== "" && reason.length <= MAX_SKIP_REASON_CHARS);
  const skipReasons = [...new Set(reasons)].slice(0, MAX_SKIP_REASONS);
  return skipReasons.length > 0 ? { skipReasons } : {};
}

/**
 * What a command does, from the words after `C19:` (after the code, for an inline command). Empty
 * when the agent wrote none. A long one ends at a word.
 */
function readCommandTitle(words: string): string {
  const title = cleanItemText(
    words
      // The next command on the same line is not part of this one's words.
      .replace(/[*_]*\bC\d+[*_]*\s*:.*$/, "")
      .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1"),
  )
    .replace(/^(?:[\s:,;.\-\u2013\u2014]|and\b)+/i, "")
    .replace(/[\s:.]+$/, "")
    .replace(/^\(([^()]*)\)$/, "$1")
    .replace(/^(["'])(.*)\1$/, "$2")
    .replace(/^\u201c(.*)\u201d$/, "$1")
    .trim();
  if (title.length <= MAX_TITLE_CHARS) return title;
  const cut = title.slice(0, MAX_TITLE_CHARS);
  return `${cut.replace(/\s+\S*$/, "")}…`;
}

/** Every `C19: what it does` command a reply gives, with the fenced block right under it. */
export function parseReplyCommands(
  reply: string | null | undefined,
): Map<string, AgentOwnerTodoCommand> {
  const commands = new Map<string, AgentOwnerTodoCommand>();
  if (!reply) return commands;
  const lines = reply.split("\n");
  for (let index = 0; index < lines.length; index += 1) {
    const head = COMMAND_LINE.exec(lines[index]);
    if (!head) continue;
    const label = head[1].toUpperCase();
    let next = index + 1;
    if (next < lines.length && lines[next].trim() === "") next += 1;
    const fence = next < lines.length ? FENCE_OPEN.exec(lines[next]) : null;
    if (fence) {
      const marker = fence[1];
      const code: string[] = [];
      let end = next + 1;
      while (end < lines.length && !lines[end].trim().startsWith(marker)) {
        code.push(lines[end]);
        end += 1;
      }
      if (code.join("").trim() !== "") {
        commands.set(label, {
          label,
          code: code.join("\n"),
          info: fence[2].trim(),
          title: readCommandTitle(head[2]),
          ...readSkipReasons(lines, end + 1, label),
        });
      }
      index = end;
      continue;
    }
    const words = head[2].trim();
    const inline = INLINE_COMMAND.exec(words);
    if (inline && inline[1].trim() !== "") {
      commands.set(label, {
        label,
        code: inline[1].trim(),
        info: "",
        title: readCommandTitle(words.slice(inline[0].length)),
        ...readSkipReasons(lines, index + 1, label),
      });
    }
  }
  return commands;
}

/**
 * The C-number the chat gave a command that ran, from its replies, newest first. Null when it gave
 * none, which includes a command edited before it ran.
 */
export async function findCommandLabel(
  ranCommand: string,
  scanReplies: (visit: (reply: string) => boolean) => Promise<void>,
): Promise<string | null> {
  const wanted = ranCommand.trim();
  let found: string | null = null;
  await scanReplies((reply) => {
    for (const command of parseReplyCommands(reply).values()) {
      if (command.code.replace(/\r\n?/g, "\n").trim() === wanted) found = command.label;
    }
    return found !== null;
  });
  return found;
}

function mentionedLabels(text: string): string[] {
  return [...new Set((text.match(COMMAND_MENTION) ?? []).map((label) => label.toUpperCase()))];
}

/**
 * The chat's to-dos after one turn-ending reply. Null when the reply has no `Left to do`
 * section, so the list stays as it was. Otherwise the reply's list replaces the old one: an item
 * the agent stops listing goes away, and an item the owner ticked off (`done`, normalized words)
 * stays away. Commands come from this reply first, then the earlier list, then older replies.
 */
export async function applyReplyTodos(input: {
  previous: readonly AgentOwnerTodo[] | undefined;
  done: readonly string[] | undefined;
  reply: string | null | undefined;
  /**
   * Hands older assistant replies to `visit`, newest first, until it returns true. Called only
   * for a command this reply does not give.
   */
  scanEarlierReplies: (visit: (reply: string) => boolean) => Promise<void>;
  now: string;
}): Promise<AgentOwnerTodo[] | null> {
  const texts = parseOwnerTodoTexts(input.reply);
  if (texts === null) return null;
  const done = new Set(input.done ?? []);
  const previous = new Map((input.previous ?? []).map((todo) => [todo.id, todo]));
  const known = parseReplyCommands(input.reply);
  for (const todo of input.previous ?? []) {
    for (const command of todo.commands ?? []) {
      if (!known.has(command.label)) known.set(command.label, command);
    }
  }
  // What he skipped on an item stays skipped while the item is listed.
  const openLabels = (text: string) => {
    const skipped = previous.get(todoIdOf(text))?.skipped;
    return mentionedLabels(text).filter((label) => !skipped?.includes(label));
  };
  const missing = new Set(texts.flatMap(openLabels).filter((label) => !known.has(label)));
  if (missing.size > 0) {
    await input.scanEarlierReplies((earlier) => {
      for (const [label, command] of parseReplyCommands(earlier)) {
        if (missing.delete(label)) known.set(label, command);
      }
      return missing.size === 0;
    });
  }
  const todos: AgentOwnerTodo[] = [];
  for (const text of texts) {
    if (done.has(normalizeTodoText(text))) continue;
    const id = todoIdOf(text);
    const before: Partial<AgentOwnerTodo> = previous.get(id) ?? {};
    const { skipped, lastRun } = before;
    const commands = openLabels(text).flatMap((label) => {
      const command = known.get(label);
      return command ? [keepRanAt(command, before.commands)] : [];
    });
    todos.push({
      id,
      text,
      ...(commands.length > 0 ? { commands } : {}),
      ...(skipped ? { skipped } : {}),
      listedAt: before.listedAt ?? input.now,
      lastListedAt: input.now,
      // A failed run stays on the row while the item still names that command.
      ...(lastRun && commands.some((command) => command.label === lastRun.label)
        ? { lastRun }
        : {}),
    });
  }
  return todos.slice(0, MAX_TODOS);
}

/** The same words give the same id in every reply. */
function todoIdOf(text: string): string {
  return `t${createHash("sha1").update(normalizeTodoText(text)).digest("hex").slice(0, 12)}`;
}

/** How long after the last reply that listed it a to-do turns old (owner decision Q643). */
const OLD_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Marks the to-dos no reply has listed for 7 days as old. Null when none turned old. The next
 * reply that lists one writes it anew, which brings it back.
 */
export function foldOldTodos(
  todos: readonly AgentOwnerTodo[],
  now: number,
): { todos: AgentOwnerTodo[] } | null {
  const turnsOld = (todo: AgentOwnerTodo) =>
    !todo.old && Date.parse(todo.lastListedAt ?? todo.listedAt) + OLD_AFTER_MS <= now;
  if (!todos.some(turnsOld)) return null;
  return { todos: todos.map((todo) => (turnsOld(todo) ? { ...todo, old: true } : todo)) };
}

/** A step he already ran stays ticked while its item still names the same command. */
function keepRanAt(
  { ranAt: _, ...command }: AgentOwnerTodoCommand,
  previous: readonly AgentOwnerTodoCommand[] | undefined,
): AgentOwnerTodoCommand {
  const ranAt = previous?.find(
    (entry) => entry.label === command.label && entry.code === command.code,
  )?.ranAt;
  return ranAt ? { ...command, ranAt } : command;
}

/**
 * Ticks off one listed to-do. Returns null when it is not listed. Its normalized words join the
 * done list, so a later reply that still lists it does not bring it back.
 */
export function markTodoDone(
  todos: readonly AgentOwnerTodo[],
  done: readonly string[],
  todoIdToMark: string,
): { todo: AgentOwnerTodo; todos: AgentOwnerTodo[]; done: string[] } | null {
  const todo = todos.find((entry) => entry.id === todoIdToMark);
  if (!todo) return null;
  const key = normalizeTodoText(todo.text);
  return {
    todo,
    todos: todos.filter((entry) => entry.id !== todoIdToMark),
    done: [...done.filter((entry) => entry !== key), key].slice(-MAX_DONE),
  };
}

/**
 * Skips the commands of a to-do that have not run. The item leaves the list like Done, unless it
 * holds another job ("send the email, and run C21"): that one stays, without the commands. A second
 * skip is of that job. Returns the to-do as it was, or null when it is not listed.
 */
export function skipTodo(
  todos: readonly AgentOwnerTodo[],
  done: readonly string[],
  todoIdToSkip: string,
): { todo: AgentOwnerTodo; todos: AgentOwnerTodo[]; done?: string[] } | null {
  const todo = todos.find((entry) => entry.id === todoIdToSkip);
  if (!todo) return null;
  const open = openTodoCommands(todo).map((command) => command.label);
  if (open.length === 0 || !hasJobBesideRun(todo.text)) {
    return markTodoDone(todos, done, todoIdToSkip);
  }
  // A failed run belongs to a command he now skips.
  const { commands, lastRun: _, ...rest } = todo;
  const ran = (commands ?? []).filter((command) => command.ranAt);
  const next: AgentOwnerTodo = {
    ...rest,
    ...(ran.length > 0 ? { commands: ran } : {}),
    skipped: [...(todo.skipped ?? []), ...open],
  };
  return { todo, todos: todos.map((entry) => (entry.id === todo.id ? next : entry)) };
}

/**
 * What the chat gets when the owner skips a to-do's commands, or in quotes the job left beside them:
 * never read as "done".
 */
export function formatTodoSkip(todo: AgentOwnerTodo, reason: string | undefined): string {
  const labels = openTodoCommands(todo).map((command) => command.label);
  const what = labels.join(", ") || `"${splitJobBeforeRun(todo.text)?.job ?? todo.text}"`;
  const words = (reason ?? "").replace(/\s+/g, " ").trim();
  return words ? `skipped ${what}: ${words}` : `skipped ${what}, no reason given`;
}

/**
 * Whether a chat message is one `formatTodoSkip` wrote. Its reason may name an open question ("you
 * said no to Q12") without answering it.
 */
export function isTodoSkipMessage(text: string): boolean {
  return /^skipped (?:C\d+(?:, C\d+)*|".+")(?::|, no reason given$)/.test(text);
}

export type TodoRunResult =
  | { kind: "ticked"; todo: AgentOwnerTodo; todos: AgentOwnerTodo[]; done: string[] }
  | { kind: "step" | "failed"; todo: AgentOwnerTodo; todos: AgentOwnerTodo[] };

/**
 * A Run of one of a to-do's commands ended. Exit 0 ticks the to-do off, the same as Done, once
 * every command it names ended so; until then, or when the item holds another job too ("send the
 * email, and run C21"), it ticks that step. Any other code stays on the row as `lastRun`. Null when
 * the to-do or that command is no longer listed, or when this run was already reported (two devices
 * watching the same run).
 */
export function recordTodoRun(
  todos: readonly AgentOwnerTodo[],
  done: readonly string[],
  run: { todoId: string; label: string; exitCode: number; runId: string; at: string },
): TodoRunResult | null {
  const todo = todos.find((entry) => entry.id === run.todoId);
  const label = run.label.toUpperCase();
  if (!todo?.commands?.some((command) => command.label === label)) return null;
  if (todo.lastRun?.runId === run.runId) return null;
  const clean = run.exitCode === 0;
  const commands = todo.commands.map((command): AgentOwnerTodoCommand => {
    if (command.label !== label) return command;
    const { ranAt: _, ...rest } = command;
    return clean ? { ...rest, ranAt: run.at } : rest;
  });
  if (clean && commands.every((command) => command.ranAt) && !hasJobBesideRun(todo.text)) {
    const marked = markTodoDone(todos, done, todo.id);
    return marked ? { kind: "ticked", ...marked } : null;
  }
  const { lastRun, ...rest } = todo;
  const next: AgentOwnerTodo = { ...rest, commands };
  if (!clean) next.lastRun = { label, exitCode: run.exitCode, runId: run.runId, at: run.at };
  // A clean run takes back only its own failure.
  else if (lastRun && lastRun.label !== label) next.lastRun = lastRun;
  return {
    kind: clean ? "step" : "failed",
    todo: next,
    todos: todos.map((entry) => (entry.id === todo.id ? next : entry)),
  };
}
