import type { AgentOwnerTodo, AgentOwnerTodoCommand } from "@getpaseo/protocol/messages";
import {
  hasJobBesideRun,
  splitJobBeforeRun,
  waitingCommandTodos,
} from "@getpaseo/protocol/owner-todo-commands";
import type { TFunction } from "i18next";
import { commandRisk } from "@/code-run/command";
import { runnableCommands, type RunnableCommand } from "./todo-runs";

// What a command he is asked to run is for, for every place that offers one (docs/owner-todos.md,
// "What a command is for").

/**
 * What the agent said a command does. `unsaid`: it gave no words after `C19:`. `unknown`: the host
 * or the ask is older than titles, so nobody knows whether it did.
 */
export type CommandTitle =
  | { kind: "said"; text: string }
  | { kind: "unsaid" }
  | { kind: "unknown" };

export function commandTitle(command: AgentOwnerTodoCommand): CommandTitle {
  if (command.title === undefined) return { kind: "unknown" };
  const text = titleWithoutPasswordNote(command);
  return text === "" ? { kind: "unsaid" } : { kind: "said", text: sentenceCase(text) };
}

/**
 * A command in one line of text: what it does, else its C-number. It follows a colon ("Waiting on
 * you: ..."), so it keeps the agent's own first letter.
 */
export function commandName(command: AgentOwnerTodoCommand): string {
  return titleWithoutPasswordNote(command) || command.label;
}

/** Lower-cased words, without the "s" that tells "installs" from "install". */
function wordsOf(text: string): string[] {
  const words = text.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  return words.map((word) => word.replace(/(?<=..)s$/, ""));
}

const wordSet = (words: string): ReadonlySet<string> => new Set(wordsOf(words));

const PASSWORD_WORDS = wordSet("password sudo khẩu");
const PASSWORD_NOTE_WORDS = wordSet(
  "password sudo mật khẩu a admin and ask bạn cần của enter for hỏi it need needed nhập require " +
    "required root the type use will with you your",
);

/** "needs your sudo password", and nothing else. */
function onlyAsksPassword(text: string): boolean {
  const words = wordsOf(text);
  return (
    words.some((word) => PASSWORD_WORDS.has(word)) &&
    words.every((word) => PASSWORD_NOTE_WORDS.has(word))
  );
}

/** The agent's title without a closing "(needs sudo)" that the small line under it repeats. */
function titleWithoutPasswordNote(command: AgentOwnerTodoCommand): string {
  const title = command.title ?? "";
  const note = /(?:^|\s*\()([^()]*)\)?$/.exec(title);
  if (!note || !onlyAsksPassword(note[1])) return title;
  const metaSaysIt =
    commandRisk(command.code) === "admin" && runnableCommands([command]).length > 0;
  return metaSaysIt ? title.slice(0, note.index) : title;
}

/** The first letter as a capital, unless the first word is a name or a file ("iPad", "run.sh"). */
export function sentenceCase(text: string): string {
  return /^[\p{Ll}\p{M}'’-]+[,.:;]?(?:\s|$)/u.test(text)
    ? text.charAt(0).toUpperCase() + text.slice(1)
    : text;
}

// Words that carry nothing a title could lack.
const FILLER = wordSet(
  "a an and can chạy in is it my of on please run so that the this to which your",
);
// A reason with one of these may hold a step, a condition or a deadline.
const STEP_WORDS = wordSet(
  "after again before but by don except first if keep later must need never next not once only " +
    "or reply should step sure t tell then today tomorrow tonight twice until wait when while " +
    "with without " +
    "cần chỉ hoặc khi không lại nhớ nếu phải rồi sau trước xong đừng",
);
const RUN_COMMAND = /^(?:please\s+)?(?:run|chạy)\s+(C\d+)(?![\p{L}\p{N}])/iu;
// "in my 08:10 report", "earlier message", "above".
const WHERE =
  "(?:see\\s+)?(?:above|below|(?:in|from)\\s+(?:[^\\s(),;]+\\s+){0,4}(?:report|reply|message|answer)|" +
  "(?:(?:an|my|the)\\s+)?earlier\\s+(?:report|reply|message|answer)|" +
  "(?:ở|bên)\\s+(?:trên|dưới)|trong\\s+(?:báo cáo|tin nhắn)(?:\\s+[\\d:]+)?)";
const LEADING_WHERE = new RegExp(`^[\\s,]*(?:\\(${WHERE}\\)|${WHERE}(?![\\p{L}\\p{N}]))`, "iu");
const LEADING_BRACKET = /^[\s,]*\(([^()]*)\)/;
const REASON = /^[\s,]*(?:so|to|because|which|để|vì)\s/iu;
// What follows a comma or an "and" in a reason goes on with it when it has a subject. Without one
// it may be a step: "so the app installs, open it".
const HAS_SUBJECT =
  /^(?:the|your|my|our|its|this|that|it|we|they|agents|you (?:can|will|get|see)|bạn (?:có thể|sẽ))\s/iu;

// Where a sentence turns to its reason: ", so it can install the app". Only "so" with a subject:
// "to" and "để" ("leave it there") may start a step.
const REASON_AT_END =
  /[\s,]+so\s+(?:that\s+)?(?=(?:the|your|my|our|its|this|that|it|we|they|agents|you (?:can|will|get|see))\s)/giu;

/** "so your iPad can install the app and you can test both pens": a reason, and surely no step. */
function isReason(text: string): boolean {
  if (!REASON.test(text) || /[(;!?–—]|[.:]\s|\s-\s/.test(text)) return false;
  if (wordsOf(text).some((word) => STEP_WORDS.has(word) || /^[cq]\d+$/.test(word))) return false;
  const [, ...more] = text
    .replace(/^[\s,]+/, "")
    .split(/,\s*(?:(?:and|và)\s+)?|\s+(?:and|và)\s+/iu);
  return more.every((part) => part === "" || HAS_SUBJECT.test(part));
}

/** "run C7 when the iPad is near, so it can install the app": the sentence up to its reason. */
function withoutReasonAtEnd(text: string): string {
  const sentence = text.replace(/[\s.]+$/, "");
  const start = [...sentence.matchAll(REASON_AT_END)].at(-1)?.index;
  if (start === undefined || !isReason(sentence.slice(start))) return text;
  return sentence.slice(0, start) + text.slice(sentence.length);
}

/**
 * What the to-do's own sentence adds to the title of its one command: a step or a condition, as in
 * "run C19, then restart the phone", without the reason it may end with. Of "send the email, and run
 * C7" it is the other job. Null when it is "run C7" with the reason, or where it was written. In
 * doubt it is the whole sentence: hiding a step is worse than saying a thing twice.
 */
export function addedSentence(text: string, step: CommandStep): string | null {
  const jobs = splitJobBeforeRun(text);
  if (jobs) return addedSentence(jobs.run, step) === null ? jobs.job : text;
  const { command, title, needsPassword } = step;
  const known = new Set([command.label.toLowerCase(), ...wordsOf(command.title ?? "")]);
  const addsNothing = (part: string) =>
    wordsOf(part).every((word) => known.has(word) || FILLER.has(word));
  if (addsNothing(text)) return null;
  const run = RUN_COMMAND.exec(text);
  if (run?.[1].toUpperCase() !== command.label) return text;
  let rest = text.slice(run[0].length).replace(/[\s.]+$/, "");
  // With no words from the agent, the reason is all he has to go by.
  const isKnown = (part: string) =>
    addsNothing(part) ||
    (needsPassword && onlyAsksPassword(part)) ||
    (title.kind === "said" && isReason(part));
  for (;;) {
    const bracket = LEADING_BRACKET.exec(rest);
    const lead = LEADING_WHERE.exec(rest) ?? (bracket && isKnown(bracket[1]) ? bracket : null);
    if (!lead) break;
    rest = rest.slice(lead[0].length);
  }
  if (isKnown(rest)) return null;
  return title.kind === "said" ? withoutReasonAtEnd(text) : text;
}

/**
 * The to-do's own sentence as a card shows it beside its steps. Null when the title of its one
 * command says it already. With its commands skipped it is the job that is left.
 */
export function todoSentence(
  { text, skipped }: Pick<AgentOwnerTodo, "text" | "skipped">,
  steps: readonly CommandStep[],
): string | null {
  if (skipped && steps.length === 0) {
    const jobs = splitJobBeforeRun(text);
    return sentenceCase(jobs && !hasJobBesideRun(jobs.run) ? jobs.job : text);
  }
  const only = steps.length === 1 ? steps[0] : null;
  // Older than titles: the item's own words are all there is.
  if (!only || only.title.kind === "unknown") return sentenceCase(text);
  const added = addedSentence(text, only);
  return added === null ? null : sentenceCase(added);
}

/**
 * Whether the item's own sentence is a job beside its one command, so the command stands under it as
 * a step and not over it as the row's title.
 */
export function leadsWithOwnJob(text: string, steps: readonly CommandStep[]): boolean {
  return steps.length === 1 && steps[0].title.kind !== "unknown" && hasJobBesideRun(text);
}

/** "install the updated broker +2 more": the first name, and how many wait after it. */
export function firstAndMore(t: TFunction, names: readonly string[]): string {
  if (names.length < 2) return names.join("");
  return `${names[0]} ${t("needsYou.todos.more", { total: names.length - 1 })}`;
}

/** One command of a to-do, in the order the item names them. */
export interface CommandStep {
  command: AgentOwnerTodoCommand;
  /** What Run starts; null when the block is not shell. */
  run: RunnableCommand | null;
  title: CommandTitle;
  /** It runs something as admin, so the terminal asks for his password. */
  needsPassword: boolean;
  /** A run of it ended with exit 0. */
  ran: boolean;
  /** The first step not yet run: the one with the strong button. */
  current: boolean;
}

export function commandSteps(
  commands: readonly AgentOwnerTodoCommand[] | undefined,
): CommandStep[] {
  let found = false;
  return (commands ?? []).map((command) => {
    const run = runnableCommands([command])[0] ?? null;
    const ran = command.ranAt !== undefined;
    const current = !found && !ran && run !== null;
    found ||= current;
    return {
      command,
      run,
      title: commandTitle(command),
      needsPassword: commandRisk(command.code) === "admin",
      ran,
      current,
    };
  });
}

/** The commands these to-dos still wait on, each C-number once, in list order. */
export function pendingCommands(
  todos: readonly AgentOwnerTodo[] | null | undefined,
): AgentOwnerTodoCommand[] {
  const byLabel = new Map<string, AgentOwnerTodoCommand>();
  for (const todo of waitingCommandTodos(todos)) {
    for (const command of todo.commands ?? []) {
      if (!command.ranAt && !byLabel.has(command.label)) byLabel.set(command.label, command);
    }
  }
  return [...byLabel.values()];
}
