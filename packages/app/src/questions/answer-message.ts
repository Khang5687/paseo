import type {
  AgentOpenQuestion,
  AgentQuestionAnswer,
  AgentQuestionAnswerFile,
} from "@getpaseo/protocol/messages";
import type { TFunction } from "i18next";
import { stripMarkdownToText } from "@getpaseo/protocol/agent-attention-notification";
import { formatAnswerLine, fromKeptAnswer } from "@getpaseo/protocol/question-answer-line";
import { answersThisWording } from "@getpaseo/protocol/question-version";
import { wrapPartlySpokenAnswers, wrapSpokenInput } from "@getpaseo/protocol/voice/spoken-input";

/** Files one answer may carry (owner decision Q105). */
export const MAX_ANSWER_FILES = 100;

/** A finished answer: the pick, or words that are not a draft. Send sends these and no others. */
export function isQuestionAnswered(answer: AgentQuestionAnswer | undefined): boolean {
  return Boolean(answer && (answer.pick || (!answer.draft && answer.text.trim().length > 0)));
}

/** An answer, or words he still has to finish: something on the card that is not sent yet. */
export function hasUnsentAnswer(answer: AgentQuestionAnswer | undefined): boolean {
  return Boolean(answer && (answer.pick || answer.text.trim().length > 0));
}

export type AnswerDraft = Omit<AgentQuestionAnswer, "updatedAt">;

/**
 * "Go with pick" toggles: tapping it while the pick is lit takes the pick back. His words and
 * files stay either way: with the pick lit they go to the agent beside it, and left alone they
 * are a draft, since he wrote them as an addition.
 */
export function togglePick(answer: AgentQuestionAnswer | undefined): AnswerDraft {
  const words = answerInWords(answer, answer?.text ?? "");
  if (!answer?.pick) return { ...words, pick: true };
  return { ...words, pick: false, ...(words.text.trim() ? { draft: true } : {}) };
}

/**
 * What "Change" on a folded card saves: the pick is taken back, so what he types next is his whole
 * answer. Null: there is no pick, so nothing to save.
 */
export function answerAfterChange(answer: AgentQuestionAnswer | undefined): AnswerDraft | null {
  return answer?.pick ? togglePick(answer) : null;
}

/**
 * His own words as the answer, or added to the pick he took. Words he spoke stay marked as such
 * until he deletes them all.
 */
export function answerInWords(answer: AgentQuestionAnswer | undefined, text: string): AnswerDraft {
  return {
    pick: answer?.pick ?? false,
    text,
    files: answer?.files ?? [],
    ...(answer?.spoken && text !== "" ? { spoken: true } : {}),
  };
}

/** What he answered, for a line on the screen; `added` is what he put beside the pick. */
export function answerParts(
  question: Pick<AgentOpenQuestion, "pick">,
  answer: Pick<AgentQuestionAnswer, "pick" | "text"> | undefined,
  t: TFunction,
): { answer: string; added: string | null } {
  const words = answer?.text.trim() ?? "";
  if (!answer?.pick) return { answer: words, added: null };
  const pick = question.pick ? stripMarkdownToText(question.pick).trim() : null;
  return {
    answer: pick ? t("questions.agentPick", { pick }) : t("questions.yes"),
    added: words ? t("questions.addedToPick", { words }) : null,
  };
}

/** An answer's files as attachments of a message; they are on the host already. */
export function answerFilesAsAttachments(files: readonly AgentQuestionAnswerFile[]) {
  return files.map((file) => ({
    kind: "file" as const,
    attachment: { type: "uploaded_file" as const, ...file },
  }));
}

export interface AnswerMessage {
  /** The answers as he reads and copies them. */
  text: string;
  /** What the agent gets: `text`, and which of the answers were spoken, so may be misheard. */
  agentText: string;
  files: AgentQuestionAnswerFile[];
  /** Questions this message answers; the rest stay open. */
  questionIds: string[];
  /** Some of the words came from the microphone. */
  isSpoken: boolean;
}

/** One message for every answered question, in the order the agent asked them. */
export function buildAnswerMessage(
  questions: readonly AgentOpenQuestion[],
  answerFor: (question: AgentOpenQuestion) => AgentQuestionAnswer | undefined,
  /** `features.questionGoWithPick` of the host that takes the message. */
  goWithPick: boolean,
): AnswerMessage | null {
  const lines: string[] = [];
  const files: AgentQuestionAnswerFile[] = [];
  const questionIds: string[] = [];
  const spoken: string[] = [];
  for (const question of questions) {
    const answer = answerFor(question);
    if (!answer || !isQuestionAnswered(answer)) continue;
    lines.push(formatAnswerLine(question, answer, goWithPick));
    files.push(...(answer.files ?? []));
    questionIds.push(question.id);
    // By place without a label: a title can name another question.
    if (answer.spoken) spoken.push(question.label ?? `answer ${lines.length}`);
  }
  if (lines.length === 0) return null;
  const text = lines.join("\n");
  return {
    text,
    agentText: taggedAsSpoken(text, spoken, lines.length),
    files,
    questionIds,
    isSpoken: spoken.length > 0,
  };
}

function taggedAsSpoken(text: string, spoken: readonly string[], answers: number): string {
  if (spoken.length === 0) return text;
  return spoken.length === answers
    ? wrapSpokenInput(text, "dictation")
    : wrapPartlySpokenAnswers(text, spoken);
}

/**
 * The text Copy answers puts on the clipboard for several chats: each chat's own lines under its
 * title, in the order given, a blank line between chats. A chat with nothing answered is left
 * out; null when no chat has an answer. Each chat's lines are the ones Send would send it.
 */
export function buildCopyAnswersText(
  chats: readonly { title: string; messages: readonly (AnswerMessage | null)[] }[],
): string | null {
  const blocks: string[] = [];
  for (const chat of chats) {
    const lines = chat.messages.flatMap((message) => (message ? [message.text] : []));
    if (lines.length > 0) blocks.push([chat.title, ...lines].join("\n"));
  }
  return blocks.length > 0 ? blocks.join("\n\n") : null;
}

/** Labels the pill names before it stops listing them. */
const PILL_LABEL_LIMIT = 3;

/**
 * What the pill above the composer says: how many questions wait, and which. Once cards hold
 * answers or words that nobody sent, it leads with how many: a folded card looks done, but the
 * chat still waits. `withLabels: false` leaves out which, for a row with other pills in it.
 */
export function openQuestionsPillText(
  questions: readonly AgentOpenQuestion[],
  answerFor: (question: AgentOpenQuestion) => AgentQuestionAnswer | undefined,
  t: (
    key: "questions.pill" | "questions.pillShort" | "questions.pillNotSent",
    options: { count: number },
  ) => string,
  { isShort = false }: { isShort?: boolean } = {},
): string {
  const open = t(isShort ? "questions.pillShort" : "questions.pill", { count: questions.length });
  const unsent = questions.filter((question) => hasUnsentAnswer(answerFor(question))).length;
  if (unsent > 0) return `${t("questions.pillNotSent", { count: unsent })} · ${open}`;
  const labels = isShort ? [] : questions.flatMap((question) => question.label ?? []);
  const tail = labels.length > PILL_LABEL_LIMIT ? " · …" : "";
  return [open, ...labels.slice(0, PILL_LABEL_LIMIT)].join(" · ") + tail;
}

/** The newer of this device's answer and the one the host keeps; last write wins. */
export function resolveAnswer(
  local: AgentQuestionAnswer | undefined,
  remote: AgentQuestionAnswer | undefined,
): AgentQuestionAnswer | undefined {
  if (!local) return remote;
  if (!remote) return local;
  return remote.updatedAt > local.updatedAt ? remote : local;
}

/**
 * The answer a card shows. Labels are asked again with new words, so this device's answer to an
 * older wording never answers the new one: its pick goes, and its words stay as a draft to look
 * at again. Words he is typing here right now (`typing`) count, so Send takes them without Enter;
 * a draft left anywhere else waits until he finishes it.
 */
export function answerOnCard(
  question: AgentOpenQuestion,
  local: AgentQuestionAnswer | undefined,
  typing: boolean,
): AgentQuestionAnswer | undefined {
  const hosts = question.answer && fromKeptAnswer(question, question.answer);
  const answer = resolveAnswer(local, hosts);
  if (!answer || answer !== local) return answer;
  if (!answersThisWording(question, local)) {
    // A host too old for versions takes this very answer and hands it back without one.
    const kept = hosts?.updatedAt === local.updatedAt ? undefined : hosts;
    return kept ?? { ...local, pick: false, draft: true };
  }
  if (!typing || !local.draft) return local;
  const { draft: _draft, ...finished } = local;
  return finished;
}
