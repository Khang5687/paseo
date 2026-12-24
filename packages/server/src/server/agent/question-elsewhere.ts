import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { AgentOpenQuestion } from "@getpaseo/protocol/messages";
import { parseWithdrawLine } from "@getpaseo/protocol/question-withdraw";
import { runGitCommand } from "../../utils/run-git-command.js";
import {
  applyReplyQuestions,
  mergeAskedQuestions,
  questionLineLabel,
  type QuestionChatStep,
} from "./text-questions.js";

/**
 * One question, one box (docs/questions.md): a question another chat has open does not open again.
 *
 * "The same question" is the rule of agent-home's `hooks/question-log`, so the daemon and the hook
 * never disagree: the same label in the same project, where a chat's project is the one
 * `agent-home q next` gave it that number in, else the repository of its folder. A chat that never
 * drew the number repeats another chat's question wherever that chat drew it.
 */

/** A question a chat asked while another chat had it open. */
export interface ElsewhereQuestion {
  label: string;
  /** The ❓ line as written, which the chat view marks; empty when there is no line to mark. */
  line: string;
  /** The chat that has it open, and its title when this chat asked. */
  agentId: string;
  title: string;
  /**
   * This chat's copy, which opens here if the other chat moves the question away or is archived
   * without an answer. Absent once this chat closed it or asked it again.
   */
  waiting?: AgentOpenQuestion;
}

const MAX_ELSEWHERE = 50;

export interface QuestionProject {
  project: string;
  /** `agent-home q next` gave this chat the number. */
  drawn: boolean;
}

export function isSameQuestion(asker: QuestionProject, keeper: QuestionProject): boolean {
  return asker.project === keeper.project || (!asker.drawn && keeper.drawn);
}

export type QuestionProjectLookup = (
  chat: { id: string; cwd: string },
  label: string,
) => Promise<QuestionProject>;

// Where `agent-home q next` notes the project of each number it gave a chat; the same files and
// overrides as hooks/question-log.
function issuedFile(env: NodeJS.ProcessEnv): string {
  if (env.QUESTION_ISSUED_FILE) return env.QUESTION_ISSUED_FILE;
  const state = env.XDG_STATE_HOME || join(homedir(), ".local", "state");
  const log = env.QUESTION_LOG_FILE || join(state, "agent-home", "questions.jsonl");
  return join(dirname(log), "q-issued.jsonl");
}

async function readIssued(env: NodeJS.ProcessEnv): Promise<Map<string, string>> {
  // Absent wherever agent-home does not run.
  const text = await readFile(issuedFile(env), "utf8").catch(() => "");
  const issued = new Map<string, string>();
  for (const line of text.split("\n")) {
    if (!line.startsWith("{")) continue;
    try {
      const row: unknown = JSON.parse(line);
      if (!row || typeof row !== "object") continue;
      const { agent, n, project } = row as { agent?: unknown; n?: unknown; project?: unknown };
      if (typeof agent === "string" && typeof n === "number" && typeof project === "string") {
        issued.set(`${agent} Q${n}`, project);
      }
    } catch {
      // A half-written line.
    }
  }
  return issued;
}

// The repository's name: from `origin`, else the main checkout's folder, so a worktree counts as
// its repository; else the folder itself.
async function folderProject(cwd: string): Promise<string> {
  const git = (args: string[]) =>
    runGitCommand(args, { cwd, timeout: 3000 }).then(
      (result) => result.stdout.trim(),
      () => "",
    );
  const url = await git(["remote", "get-url", "origin"]);
  if (url) {
    const name = url
      .replace(/\/+$/, "")
      .replace(/\.git$/, "")
      .split(/[/:]/)
      .pop();
    return name || basename(cwd);
  }
  const common = await git(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
  if (common) {
    return basename(basename(common) === ".git" ? dirname(common) : common).replace(/\.git$/, "");
  }
  return basename(cwd);
}

/** A lookup for one look at the chats: it reads the numbers once and each folder once. */
export async function loadQuestionProjects(
  env: NodeJS.ProcessEnv = process.env,
): Promise<QuestionProjectLookup> {
  const issued = await readIssued(env);
  const folders = new Map<string, Promise<string>>();
  return async (chat, label) => {
    const drawn = issued.get(`${chat.id} ${label}`);
    if (drawn) return { project: drawn, drawn: true };
    let folder = folders.get(chat.cwd);
    if (!folder) {
      folder = folderProject(chat.cwd);
      folders.set(chat.cwd, folder);
    }
    return { project: await folder, drawn: false };
  };
}

/** The labels these replies ask, each with its newest ❓ line. */
export function askedQuestionLines(steps: readonly QuestionChatStep[]): Map<string, string> {
  const asked = new Map<string, string>();
  for (const step of steps) {
    if (step.kind !== "reply") continue;
    for (const line of step.text.split("\n")) {
      const label = questionLineLabel(line);
      if (label) asked.set(label, line.trimEnd());
    }
  }
  return asked;
}

/** The labels these replies move to another chat ("✖️ Q5: moved to …"), with the line that says so. */
export function movedQuestionLines(steps: readonly QuestionChatStep[]): Map<string, string> {
  const moved = new Map<string, string>();
  for (const step of steps) {
    if (step.kind !== "reply") continue;
    for (const line of step.text.split("\n")) {
      const withdrawn = parseWithdrawLine(line);
      if (withdrawn && !withdrawn.replacedBy && /\bmoved\b/i.test(line)) {
        moved.set(withdrawn.label, line);
      }
    }
  }
  return moved;
}

export interface QuestionState {
  open: AgentOpenQuestion[];
  elsewhere: ElsewhereQuestion[];
}

function withoutWaiting(entry: ElsewhereQuestion): ElsewhereQuestion {
  const { waiting: _waiting, ...mark } = entry;
  return mark;
}

// A label with a new word here (opened, or asked again) has one waiting copy at most: the newest.
function retire(
  entries: readonly ElsewhereQuestion[],
  label: string,
  line: string,
): ElsewhereQuestion[] {
  return entries
    .filter((entry) => !line || entry.line !== line)
    .map((entry) => (entry.label === label ? withoutWaiting(entry) : entry));
}

/**
 * A chat's questions after a stretch of replies. `after` is what the replies leave open, and
 * `keepers` names the other chats that have asked labels open: those questions do not open here.
 * A question this chat already had open stays its own. The chat's ✖️ and ✅ lines also drop its
 * waiting copies.
 */
export function settleElsewhere(input: {
  before: readonly AgentOpenQuestion[];
  after: readonly AgentOpenQuestion[];
  elsewhere: readonly ElsewhereQuestion[];
  steps: readonly QuestionChatStep[];
  keepers: ReadonlyMap<string, { agentId: string; title: string }>;
}): QuestionState {
  const lines = askedQuestionLines(input.steps);
  let elsewhere = input.elsewhere.map((entry) => {
    if (!entry.waiting) return entry;
    let waiting: AgentOpenQuestion[] = [entry.waiting];
    for (const step of input.steps) {
      if (step.kind === "reply") waiting = applyReplyQuestions(waiting, step.text, step.at);
    }
    const left = waiting.find((question) => question.id === entry.waiting?.id);
    return left ? { ...entry, waiting: left } : withoutWaiting(entry);
  });
  const had = new Set(input.before.map((question) => question.id));
  const open: AgentOpenQuestion[] = [];
  for (const question of input.after) {
    const { label } = question;
    if (!label || had.has(question.id)) {
      open.push(question);
      continue;
    }
    const line = lines.get(label) ?? "";
    elsewhere = retire(elsewhere, label, line);
    const keeper = input.keepers.get(label);
    if (keeper) elsewhere.push({ label, line, ...keeper, waiting: question });
    else open.push(question);
  }
  return { open, elsewhere: elsewhere.slice(-MAX_ELSEWHERE) };
}

const AGENT_ID_IN_LINE = /\b[0-9a-f]{8}(?:-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})?\b/gi;

/**
 * The chat a question goes to when the chat that had it lets go of it without an answer: the one
 * the line names by id, else the one that asked it last. Null when none waits for it, or the line
 * names a chat that has not asked yet.
 */
export function pickHeir(
  chats: readonly { id: string; elsewhere: readonly ElsewhereQuestion[] }[],
  keeperId: string,
  label: string,
  moveLine?: string,
): { id: string; question: AgentOpenQuestion } | null {
  const waiting = chats.flatMap((chat) =>
    chat.elsewhere.flatMap((entry) =>
      entry.agentId === keeperId && entry.label === label && entry.waiting && chat.id !== keeperId
        ? [{ id: chat.id, question: entry.waiting }]
        : [],
    ),
  );
  const named = (moveLine?.match(AGENT_ID_IN_LINE) ?? []).map((id) => id.toLowerCase());
  const candidates = named.length
    ? waiting.filter((chat) => named.some((id) => chat.id.toLowerCase().startsWith(id)))
    : waiting;
  return candidates.reduce<(typeof candidates)[number] | null>(
    (newest, chat) => (!newest || chat.question.askedAt > newest.question.askedAt ? chat : newest),
    null,
  );
}

/** A chat's questions once `label` went to `heir`: it opens there, and every mark follows it. */
export function handOver(
  chat: QuestionState & { id: string },
  from: string,
  label: string,
  heir: { id: string; title: string; question: AgentOpenQuestion },
): QuestionState | null {
  const points = chat.elsewhere.some((entry) => entry.agentId === from && entry.label === label);
  if (chat.id === heir.id) {
    return {
      open: mergeAskedQuestions(chat.open, [heir.question]),
      // The question opens here, so its own line no longer says it was asked elsewhere.
      elsewhere: chat.elsewhere.filter((entry) => !(entry.label === label && entry.waiting)),
    };
  }
  if (!points) return null;
  return {
    open: chat.open,
    elsewhere: chat.elsewhere.map((entry) =>
      entry.agentId === from && entry.label === label
        ? Object.assign({}, entry, { agentId: heir.id, title: heir.title })
        : entry,
    ),
  };
}
