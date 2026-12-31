import type { AgentOpenQuestion, AgentQuestionAnswer } from "@getpaseo/protocol/messages";
import { isQuestionHeld, parseHoldLine } from "@getpaseo/protocol/question-hold";
import { holdsAnswerLine } from "@getpaseo/protocol/question-answer-line";
import { parseAnsweredLine } from "@getpaseo/protocol/question-answered";
import { parseWithdrawLine } from "@getpaseo/protocol/question-withdraw";
import { answersThisWording, questionVersion } from "@getpaseo/protocol/question-version";
import { wordsByLabel } from "./question-words.js";

/**
 * Questions agents write in plain reply text, in the grilling format:
 *
 *   ❓ **Q12** - **Strip icons**: round or square?
 *
 *   ➡️ square icons with the project letter
 *
 * The ❓ must start the line, the same contract as `replyAwaitsAnswer`. The label (Q12), the bold
 * title and the ➡️ pick are each optional, so looser variants still become questions.
 */

const QUESTION_MARKER = "❓";
const PICK_MARKER = /^➡\uFE0F?\s*/u;
const RULE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const LABEL = /^[*_\s]*(Q\d+)\b[*_]*\s*(?:[-–—:.]\s*)?/i;
// "My pick:", bold or not, is dropped: each app writes it in its own language. "Pick-up" is a word.
// One bold around the label and the first words keeps its opening marks for the words.
const PICK_NAME = String.raw`(?:my\s+)?(?:pick|recommendation)`;
const PICK_LABEL = new RegExp(
  String.raw`^(?:\*\*${PICK_NAME}\s*[:：]\*\*|(\*\*)${PICK_NAME}\s*[:：]\s*(?=[^\s*])|(?:\*\*${PICK_NAME}\*\*|${PICK_NAME})\s*(?:[:：]|-(?=\s)))\s*`,
  "i",
);
// A reply never keeps more open questions than this; the oldest go first.
const MAX_OPEN_QUESTIONS = 50;
// Short replies like "gwr" or "yes" answer the questions just asked, as the owner's glossary says.
const BLANKET_ANSWER = /^(?:gwr|yes|yep|yeah|y|ok|okay|sure|go|approved|agreed|lgtm)\b/i;
const BLANKET_ANSWER_MAX_CHARS = 120;
const FOR_ALL = /\bfor all\b/i;
const MAX_REPLY_CHARS = 500;

interface ParsedHead {
  label: string | null;
  title: string;
  rest: string;
}

function stripEmphasis(text: string): string {
  return text.replace(/^[*_\s]+|[*_\s]+$/g, "");
}

function parseHead(head: string): ParsedHead {
  let rest = head.trim();
  let label: string | null = null;
  const labelMatch = LABEL.exec(rest);
  if (labelMatch) {
    label = labelMatch[1].toUpperCase();
    rest = rest.slice(labelMatch[0].length);
  }
  if (rest.startsWith("**")) {
    const close = rest.indexOf("**", 2);
    if (close > 2) {
      const title = stripEmphasis(rest.slice(2, close));
      const after = rest.slice(close + 2).replace(/^\s*[:：\-–—]?\s*/, "");
      return { label, title, rest: after };
    }
  }
  const colon = rest.indexOf(":");
  if (colon > 0) {
    return {
      label,
      title: stripEmphasis(rest.slice(0, colon)),
      rest: rest.slice(colon + 1).trim(),
    };
  }
  return { label, title: stripEmphasis(rest), rest: "" };
}

/** The label of a ❓ line that asks a numbered question, "Q12"; null for any other line. */
export function questionLineLabel(line: string): string | null {
  return line.startsWith(QUESTION_MARKER)
    ? parseHead(line.slice(QUESTION_MARKER.length)).label
    : null;
}

// Where a question's text ends: the next question or a horizontal rule.
function isBoundary(line: string): boolean {
  return line.startsWith(QUESTION_MARKER) || RULE.test(line);
}

const isBlank = (line: string) => line.trim() === "";
// "- a", "1. a", "a) …", "(a) …", "**A.** …", each with its text on the line.
const OPTION = /^\s*(?:[-*+]|\*{0,2}\(?(?:\d{1,2}|[a-z])[.)]\*{0,2})\s+\S/i;

/**
 * The question text of a question without a pick. Nothing marks where it ends, so its first
 * paragraph counts, plus the list right after it: the options he chooses from. The rest of the
 * reply (Goal, Left to do) is not part of it.
 */
function bodyWithoutPick(lines: readonly string[]): string {
  const start = lines.findIndex((line) => !isBlank(line));
  if (start === -1) return "";
  let end = start;
  while (end < lines.length && !isBlank(lines[end])) end += 1;
  let inList = false;
  for (let index = end; index < lines.length; index += 1) {
    if (isBlank(lines[index])) continue;
    const continuesOption = inList && (!isBlank(lines[index - 1]) || /^\s{2,}/.test(lines[index]));
    if (!OPTION.test(lines[index]) && !continuesOption) break;
    inList = true;
    end = index + 1;
  }
  return lines.slice(start, end).join("\n").trim();
}

/** Every ❓ question in a reply, in order. */
export function parseTextQuestions(
  reply: string | null | undefined,
  askedAt: string,
): AgentOpenQuestion[] {
  if (!reply) return [];
  const lines = reply.split("\n");
  const questions: AgentOpenQuestion[] = [];
  let index = 0;
  while (index < lines.length) {
    const line = lines[index];
    if (!line.startsWith(QUESTION_MARKER)) {
      index += 1;
      continue;
    }
    const head = parseHead(line.slice(QUESTION_MARKER.length));
    index += 1;
    const bodyLines = head.rest ? [head.rest] : [];
    while (
      index < lines.length &&
      !isBoundary(lines[index]) &&
      !PICK_MARKER.test(lines[index].trim())
    ) {
      bodyLines.push(lines[index]);
      index += 1;
    }
    let pick: string | null = null;
    let body: string;
    if (index < lines.length && PICK_MARKER.test(lines[index].trim())) {
      body = bodyLines.join("\n").trim();
      const pickLines = [lines[index].trim().replace(PICK_MARKER, "").replace(PICK_LABEL, "$1")];
      index += 1;
      while (index < lines.length && lines[index].trim() !== "" && !isBoundary(lines[index])) {
        pickLines.push(lines[index]);
        index += 1;
      }
      pick = pickLines.join("\n").trim() || null;
    } else {
      body = bodyWithoutPick(bodyLines);
    }
    if (!head.title && !body) continue;
    const title = head.title || body.split("\n")[0];
    const id = head.label ?? `t:${title.toLowerCase().replace(/\s+/g, " ").slice(0, 80)}`;
    questions.push({ id, label: head.label, title, body, pick, askedAt });
  }
  return questions;
}

/**
 * Adds a reply's questions to the open ones. A question asked again replaces its earlier copy;
 * asked again word for word it keeps the half-written answer, which still fits it.
 */
export function mergeAskedQuestions(
  open: readonly AgentOpenQuestion[],
  asked: readonly AgentOpenQuestion[],
): AgentOpenQuestion[] {
  if (asked.length === 0) return [...open];
  const askedIds = new Set(asked.map((question) => question.id));
  const earlier = new Map(open.map((question) => [question.id, question]));
  const merged = [
    ...open.filter((question) => !askedIds.has(question.id)),
    ...asked.map((question) => {
      const before = earlier.get(question.id);
      return before?.answer && questionVersion(before) === questionVersion(question)
        ? { ...question, answer: before.answer }
        : question;
    }),
  ];
  return merged.slice(-MAX_OPEN_QUESTIONS);
}

/**
 * The open questions after one turn-ending reply: its ✖️ lines withdraw the agent's own open
 * questions, its ✅ lines close the ones the owner answered in plain words (held ones too), its
 * ⏸️ lines put them on hold, then its ❓ questions are added. A label the same reply asks again
 * stays open and unheld, since the ❓ is the newer word and replaces the earlier copy; an unknown
 * label withdraws, closes or holds nothing.
 */
export function applyReplyQuestions(
  open: readonly AgentOpenQuestion[],
  reply: string | null | undefined,
  askedAt: string,
): AgentOpenQuestion[] {
  const lines = (reply ?? "").split("\n");
  const closed = new Set(lines.flatMap((line) => parseWithdrawLine(line)?.label ?? []));
  for (const line of lines) {
    for (const label of parseAnsweredLine(line)?.labels ?? []) closed.add(label);
  }
  const holds = new Map<string, string>();
  for (const line of lines) {
    const hold = parseHoldLine(line);
    for (const label of hold?.labels ?? []) holds.set(label, hold?.reason ?? "");
  }
  const kept = closed.size
    ? open.filter((question) => !question.label || !closed.has(question.label))
    : open;
  const held = holds.size
    ? kept.map((question) => {
        const reason = question.label ? holds.get(question.label) : undefined;
        return reason === undefined ? question : { ...question, hold: { reason, heldAt: askedAt } };
      })
    : kept;
  return mergeAskedQuestions(held, parseTextQuestions(reply, askedAt));
}

/**
 * The open questions a user message leaves open.
 *
 * - A message that names labels answers each one its words answer ("Q12 yes", "Q1 a Q2 b",
 *   "Q3 round chips first"), held or not; pushback ("Q12 why? research it") and a bare label keep
 *   it open. See `wordsByLabel`.
 * - A short blanket answer that names none ("gwr", "yes", "ok go") answers the unheld questions
 *   from the latest reply that asked any; "gwr for all" answers every unheld question. A held
 *   question is not waiting on the user, so only its label answers it.
 * - A question without a label cannot be named, so any message answers it.
 * - Anything else leaves labelled questions open: the user wrote about something else.
 *
 * A question the message names but leaves open keeps the user's words as its `reply`, and the
 * typed answer those words came from is cleared: it was sent, so no card counts it again.
 */
export function answerTextQuestions(
  open: readonly AgentOpenQuestion[],
  message: string,
  now: Date = new Date(),
): AgentOpenQuestion[] {
  if (open.length === 0) return [];
  const labelled = open.filter((question) => question.label !== null);
  const named = wordsByLabel(message, open);
  if (named.size > 0) {
    return labelled.flatMap((question) => {
      const said = named.get(question.label ?? "");
      if (said === undefined) return [question];
      return said.answers ? [] : [withReply(withoutQueuedMark(question), said.text, now)];
    });
  }
  const text = message.trim();
  if (text.length > BLANKET_ANSWER_MAX_CHARS || !BLANKET_ANSWER.test(text)) {
    return labelled;
  }
  if (FOR_ALL.test(text)) return labelled.filter(isQuestionHeld);
  const latest = labelled.reduce(
    (newest, question) =>
      !isQuestionHeld(question) && question.askedAt > newest ? question.askedAt : newest,
    "",
  );
  return labelled.filter((question) => isQuestionHeld(question) || question.askedAt !== latest);
}

// Two copies of the same words, whatever the line breaks, quotes and punctuation around them.
const sameWords = (a: string, b: string) => {
  const plain = (text: string) =>
    text
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, "")
      .replace(/\s+/g, " ");
  return plain(a) === plain(b);
};

function withReply(question: AgentOpenQuestion, text: string, now: Date): AgentOpenQuestion {
  const { answer } = question;
  const sentAnswer = Boolean(answer?.text) && sameWords(answer?.text ?? "", text);
  if (!text && !sentAnswer) return question;
  const reply = {
    text: (text || (answer?.text ?? "")).slice(0, MAX_REPLY_CHARS),
    sentAt: now.toISOString(),
  };
  if (!answer || !sentAnswer) return { ...question, reply };
  // Empty rather than absent, and just newer than what was sent: every device drops its own copy
  // of it, and words typed since stay.
  return { ...question, reply, answer: { pick: false, text: "", updatedAt: answer.updatedAt + 1 } };
}

function withoutQueuedMark(question: AgentOpenQuestion): AgentOpenQuestion {
  if (!question.queued) return question;
  const { queued: _queued, ...unmarked } = question;
  return unmarked;
}

/**
 * The open questions with a mark on each one that a message waiting in the agent's queue answers on
 * a line of its own. `keepsMarks`: a marked message can have left the queue a moment before the
 * agent has it, so only new marks are set. Null when nothing changes.
 */
export function markQueuedQuestions(
  open: readonly AgentOpenQuestion[],
  queuedTexts: readonly string[],
  { keepsMarks }: { keepsMarks: boolean },
): AgentOpenQuestion[] | null {
  const marked = open.map((question): AgentOpenQuestion => {
    if (queuedTexts.some((text) => holdsAnswerLine(text, question))) {
      return question.queued ? question : { ...question, queued: true };
    }
    return keepsMarks ? question : withoutQueuedMark(question);
  });
  return marked.some((question, index) => question !== open[index]) ? marked : null;
}

/** One step of a stretch of chat: an agent reply, or a message in the owner's own words. */
export type QuestionChatStep =
  | { kind: "reply"; text: string; at: string }
  | { kind: "owner"; text: string };

/**
 * The open questions after a stretch of chat, every reply in it, not only the last: the owner can
 * write while the agent works, and the replies before that message still close, withdraw, hold
 * and ask. Each reply applies as `applyReplyQuestions`. An owner message answers, as
 * `answerTextQuestions`, only the questions the stretch asked before it: it answered the older
 * ones when it arrived, and a reply before it must not reopen what it answered.
 */
export function applyChatQuestions(
  open: readonly AgentOpenQuestion[],
  steps: readonly QuestionChatStep[],
): AgentOpenQuestion[] {
  let current = [...open];
  const askedHere = new Set<string>();
  for (const step of steps) {
    if (step.kind === "reply") {
      current = applyReplyQuestions(current, step.text, step.at);
      for (const question of parseTextQuestions(step.text, step.at)) askedHere.add(question.id);
      continue;
    }
    const asked = current.filter((question) => askedHere.has(question.id));
    if (asked.length === 0) continue;
    const left = new Set(answerTextQuestions(asked, step.text).map((question) => question.id));
    current = current.filter((question) => !askedHere.has(question.id) || left.has(question.id));
  }
  return current;
}

/**
 * Closes the open questions with these labels, for a tool outside the chat. Returns the labels it
 * closed; a label that is not open closes nothing.
 */
export function closeLabelledQuestions(
  open: readonly AgentOpenQuestion[],
  labels: readonly string[],
): { open: AgentOpenQuestion[]; closed: string[] } {
  const wanted = new Set(labels.map((label) => label.toUpperCase()));
  const closed: string[] = [];
  const kept = open.filter((question) => {
    if (!question.label || !wanted.has(question.label)) return true;
    closed.push(question.label);
    return false;
  });
  return { open: kept, closed };
}

/**
 * Saves a half-written answer on one open question. Returns null when the question is not open,
 * the answer was given to an older wording of it, or a newer answer from another device already
 * won (last write wins on `updatedAt`).
 */
export function setQuestionAnswer(
  open: readonly AgentOpenQuestion[],
  questionId: string,
  answer: AgentQuestionAnswer,
): AgentOpenQuestion[] | null {
  const question = open.find((candidate) => candidate.id === questionId);
  if (!question || !answersThisWording(question, answer)) return null;
  if (question.answer && question.answer.updatedAt > answer.updatedAt) return null;
  return open.map((candidate) => (candidate === question ? { ...candidate, answer } : candidate));
}
