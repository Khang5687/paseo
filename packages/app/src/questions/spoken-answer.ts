import { create } from "zustand";
import type { AgentOpenQuestion } from "@getpaseo/protocol/messages";
import { formatAnswerLine } from "@getpaseo/protocol/question-answer-line";
import type { AudioCaptureStartFailure } from "@/audio";
import { isAnswerOnItsWay, useOutboxStore } from "@/composer/outbox/store";
import {
  dictationStore,
  keptDictationKey,
  listKeptDictationKeys,
  type DictationTarget,
} from "@/dictation";
import { buildDraftStoreKey } from "@/stores/draft-keys";
import { useDraftStore } from "@/stores/draft-store";
import { useSessionStore } from "@/stores/session-store";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import { answerFilesAsAttachments } from "./answer-message";
import {
  addSpokenWords,
  answerKey,
  findOpenQuestion,
  isQuestionAnswerable,
  questionAnswerScopeKey,
  takeSpokenAnswersLeftOver,
} from "./answer-store";
import { getQuestionsOnTheWay } from "./on-the-way";

/**
 * Answers spoken with the message box's dictation. A recording belongs to its question, not to
 * the card he started it on: the card can fold, move or leave while he talks, and the words still
 * land in that question's answer. When the question itself is gone, they land in the message box
 * of its chat, behind the question's name.
 */
interface QuestionRef {
  serverId: string;
  agentId: string;
  questionId: string;
}

interface SpokenAnswer extends QuestionRef {
  target: DictationTarget;
  /** The question as he saw it when he began to talk. None for a recording kept from before. */
  asked?: AgentOpenQuestion;
}

const spokenAnswers = new Map<string, SpokenAnswer>();

const KEPT_KEY = /^(.+?):question:([^:]+):(.+)$/s;
/** A phone keeps each recording in a file named after its key, and file names end at 255 bytes. */
const MAX_KEPT_KEY_LENGTH = 240;

/** The dictation target of a question, `DictationTarget.key`. */
export function spokenAnswerKey({ serverId, agentId, questionId }: QuestionRef): string {
  return `question:${serverId}:${agentId}:${questionId}`;
}

function spokenAnswerOf(ref: QuestionRef): SpokenAnswer {
  const key = spokenAnswerKey(ref);
  const known = spokenAnswers.get(key);
  if (known) return known;
  const { serverId, agentId, questionId } = ref;
  const keptKey = keptDictationKey(serverId, `question:${agentId}:${questionId}`);
  const target: DictationTarget = {
    key,
    sendsTo: key,
    open: () => void navigateToAgent({ serverId, agentId }),
    agentId,
    // Only a question without a label can be longer: its failed recording ends with the app.
    ...(encodeURIComponent(keptKey).length <= MAX_KEPT_KEY_LENGTH
      ? { keep: { key: keptKey, serverId } }
      : {}),
  };
  const spoken: SpokenAnswer = { serverId, agentId, questionId, target };
  spokenAnswers.set(key, spoken);
  // Takes the words when no card is there to take them, for as long as the app runs.
  dictationStore.attachComposer(target, {
    isOnScreen: false,
    receiveTranscript: (text) => void landSpokenWords(target, text, { isCardShown: false }),
  });
  watchQuestions();
  return spoken;
}

export function spokenAnswerTarget(ref: QuestionRef): DictationTarget {
  return spokenAnswerOf(ref).target;
}

/** Records an answer to this question. Resolves with why the microphone stayed closed, or null. */
export async function startSpokenAnswer(input: {
  serverId: string;
  agentId: string;
  question: AgentOpenQuestion;
  muteOutput: boolean;
}): Promise<AudioCaptureStartFailure | null> {
  const { serverId, agentId, question, muteOutput } = input;
  // A recording kept from before waits on Retry or discard first: a new one would replace it.
  await restoreSpokenAnswers();
  const spoken = spokenAnswerOf({ serverId, agentId, questionId: question.id });
  if (spoken.target.key in dictationStore.getState().sessionsByTargetKey) return null;
  spoken.asked = question;
  return dictationStore.start({ target: spoken.target, serverId, muteOutput });
}

let restoring: Promise<void> | null = null;

/**
 * Once per run of the app: brings back the recordings that failed before it closed, and puts the
 * words of a question that closed before he sent them in the message box, now and from now on.
 */
export function restoreSpokenAnswers(): Promise<void> {
  if (!restoring) {
    takeSpokenAnswersLeftOver(({ text, files, ...ref }) => {
      if (files.length > 0) {
        useDraftStore.getState().updateDraftInput({
          draftKey: buildDraftStoreKey(ref),
          update: (draft) => ({
            ...draft,
            attachments: [...draft.attachments, ...answerFilesAsAttachments(files)],
          }),
        });
      }
      insertInMessageBox(spokenAnswers.get(spokenAnswerKey(ref)) ?? ref, text);
    });
  }
  restoring ??= listKeptDictationKeys()
    .then((keys) => {
      for (const key of keys) {
        const [, serverId, agentId, questionId] = KEPT_KEY.exec(key) ?? [];
        if (!serverId || !agentId || !questionId) continue;
        dictationStore.restore(spokenAnswerTarget({ serverId, agentId, questionId }));
      }
      return undefined;
    })
    .catch((error: unknown) => {
      console.error("[questions] Failed to look for kept recordings", error);
    });
  return restoring;
}

/**
 * Puts the words where he can use them: in the question's answer, and then returns true; or in the
 * chat's message box when the question is gone.
 */
export function landSpokenWords(
  target: DictationTarget,
  text: string,
  { isCardShown }: { isCardShown: boolean },
): boolean {
  const spoken = spokenAnswers.get(target.key);
  const words = text.trim();
  if (!spoken || !words) return false;
  const { serverId, agentId, questionId, asked } = spoken;
  // An answer that goes out right now closes its question without these words.
  if (isGone(spoken) || isAnswerOnItsWay(useOutboxStore.getState(), spoken)) {
    insertInMessageBox(spoken, words);
    return false;
  }
  addSpokenWords({
    serverId,
    agentId,
    questionId,
    text: words,
    typing: isCardShown,
    question: asked,
  });
  return true;
}

function insertInMessageBox(ref: QuestionRef & Pick<SpokenAnswer, "asked">, words: string): void {
  const line = formatAnswerLine(questionOf(ref), { pick: false, text: words }, true);
  dictationStore.insert(buildDraftStoreKey(ref), line, { kind: "question_closed" });
}

/** Answered, withdrawn or put on hold since, or its answer waits for its host: no card is there. */
function isGone({ serverId, agentId, questionId }: SpokenAnswer): boolean {
  return (
    isQuestionAnswerable(serverId, agentId, questionId) === false ||
    getQuestionsOnTheWay().has(answerKey(serverId, agentId, questionId))
  );
}

function questionOf({
  serverId,
  agentId,
  questionId,
  asked,
}: QuestionRef & Pick<SpokenAnswer, "asked">): AgentOpenQuestion {
  return (
    asked ??
    findOpenQuestion(serverId, agentId, questionId) ?? {
      id: questionId,
      label: null,
      title: questionId,
      body: "",
      pick: null,
      askedAt: "",
    }
  );
}

const NO_QUESTIONS: readonly AgentOpenQuestion[] = [];

/** By `questionAnswerScopeKey`: the questions that went away under a recording. */
const useGoneQuestions = create<Record<string, readonly AgentOpenQuestion[]>>(() => ({}));

/**
 * The questions of a chat that are gone while a recording for them is not: he still talks, or the
 * recording waits on Retry. The chat keeps a card for each, so nothing he said is out of reach.
 */
export function useQuestionsGoneWhileSpeaking(
  serverId: string,
  agentId: string,
): readonly AgentOpenQuestion[] {
  return useGoneQuestions(
    (state) => state[questionAnswerScopeKey(serverId, agentId)] ?? NO_QUESTIONS,
  );
}

let shownGone = "";

function refreshGone(): void {
  const { sessionsByTargetKey } = dictationStore.getState();
  const gone = [...spokenAnswers.values()].filter(
    (spoken) => spoken.target.key in sessionsByTargetKey && isGone(spoken),
  );
  const keys = gone.map(({ target }) => target.key).join("\n");
  if (keys === shownGone) return;
  shownGone = keys;
  const byScope: Record<string, AgentOpenQuestion[]> = {};
  for (const spoken of gone) {
    const scope = questionAnswerScopeKey(spoken.serverId, spoken.agentId);
    (byScope[scope] ??= []).push(questionOf(spoken));
  }
  useGoneQuestions.setState(byScope, true);
}

let watching = false;

// From the first spoken answer on: until then no store change costs anything here.
function watchQuestions(): void {
  if (watching) return;
  watching = true;
  dictationStore.subscribe(refreshGone);
  useSessionStore.subscribe(refreshGone);
  useOutboxStore.subscribe(refreshGone);
}
