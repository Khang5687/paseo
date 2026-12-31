import AsyncStorage from "@react-native-async-storage/async-storage";
import { z } from "zod";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import {
  AgentQuestionAnswerSchema,
  type AgentOpenQuestion,
  type AgentQuestionAnswer,
  type AgentQuestionAnswerFile,
} from "@getpaseo/protocol/messages";
import { isQuestionHeld } from "@getpaseo/protocol/question-hold";
import {
  formatAnswerLine,
  holdsAnswerLine,
  toKeptAnswer,
} from "@getpaseo/protocol/question-answer-line";
import { answersThisWording, questionVersion } from "@getpaseo/protocol/question-version";
import { isAnswerOnItsWay, useOutboxStore } from "@/composer/outbox/store";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { selectHostFeature } from "@/runtime/host-features";
import { createValidatedPersistStorage } from "@/storage/validated-persist-storage";
import { buildDraftStoreKey } from "@/stores/draft-keys";
import { useDraftStore } from "@/stores/draft-store";
import { useSessionStore } from "@/stores/session-store";
import { appendTranscript } from "@/utils/append-transcript";
import {
  answerAfterChange,
  answerInWords,
  answerOnCard,
  MAX_ANSWER_FILES,
  resolveAnswer,
  type AnswerDraft,
} from "./answer-message";
import { hostReadsGoWithPick } from "./host-reads-go-with-pick";

const ANSWER_STORE_VERSION = 1;
/** An answer to a chat this device never opened again goes after this long. */
const MAX_ANSWER_AGE_MS = 30 * 24 * 60 * 60 * 1000;

type AnswersByScope = Record<string, Record<string, AgentQuestionAnswer>>;

/**
 * This device's answers to open questions, keyed by host and agent, kept on disk until the
 * question closes. The host keeps a copy on the question itself (`AgentOpenQuestion.answer`), so
 * the same picks show on every device; the newer copy wins (`answerOnCard`). An answer given
 * while the host is away goes to it when it is back (`startAnswerSync`). Hosts without
 * `features.questionAnswers` never see them, and the answers stay on this device until sent.
 */
interface QuestionAnswerState {
  answers: AnswersByScope;
  /** Cards on this device whose words are being typed right now, by `answerKey`. */
  typing: Record<string, true>;
  /** The card whose field has the cursor, by `answerKey`. */
  focusedCard: string | null;
  /** Cards All picks answered here, by `answerKey`: a new object folds the card. */
  folds: Record<string, object>;
}

const PersistedSchema = z.strictObject({
  answers: z.record(z.string(), z.record(z.string(), AgentQuestionAnswerSchema)),
});

export const useQuestionAnswerStore = create<QuestionAnswerState>()(
  persist((): QuestionAnswerState => ({ answers: {}, typing: {}, focusedCard: null, folds: {} }), {
    name: "paseo-question-answers",
    version: ANSWER_STORE_VERSION,
    storage: createValidatedPersistStorage(AsyncStorage, PersistedSchema),
    partialize: ({ answers }) => ({ answers }),
    merge: (saved, current) => ({
      ...current,
      answers: mergeAnswers(
        (saved as z.infer<typeof PersistedSchema> | undefined)?.answers ?? {},
        current.answers,
      ),
    }),
  }),
);

/** Answers read back from disk under the ones given since the app opened; the newer one wins. */
function mergeAnswers(saved: AnswersByScope, current: AnswersByScope): AnswersByScope {
  const oldest = Date.now() - MAX_ANSWER_AGE_MS;
  const merged: AnswersByScope = { ...current };
  for (const [scope, byQuestion] of Object.entries(saved)) {
    for (const [questionId, answer] of Object.entries(byQuestion)) {
      if (answer.updatedAt < oldest) continue;
      const newest = resolveAnswer(merged[scope]?.[questionId], answer) ?? answer;
      merged[scope] = { ...merged[scope], [questionId]: newest };
    }
  }
  return merged;
}

const PUSH_DELAY_MS = 400;
const pushTimers = new Map<string, ReturnType<typeof setTimeout>>();

export function questionAnswerScopeKey(serverId: string, agentId: string): string {
  return `${serverId}\u0000${agentId}`;
}

/** One question's card on this device, across hosts and agents. */
export function answerKey(serverId: string, agentId: string, questionId: string): string {
  return `${questionAnswerScopeKey(serverId, agentId)}\u0000${questionId}`;
}

function findAgent(serverId: string, agentId: string) {
  const session = useSessionStore.getState().sessions[serverId];
  return session?.agents.get(agentId) ?? session?.agentDetails.get(agentId);
}

/** The open question with this id, as this device knows it now. */
export function findOpenQuestion(
  serverId: string,
  agentId: string,
  questionId: string,
): AgentOpenQuestion | undefined {
  return findAgent(serverId, agentId)?.openQuestions?.find(
    (question) => question.id === questionId,
  );
}

/** The chat's open questions, by id, that a message with this text answers on a line of their own. */
export function findQuestionsAnsweredIn(
  { serverId, agentId }: { serverId: string; agentId: string },
  text: string,
): string[] {
  const open = findAgent(serverId, agentId)?.openQuestions ?? [];
  return open.flatMap((question) => (holdsAnswerLine(text, question) ? question.id : []));
}

/** The answer the question's card shows now. */
export function readAnswerOnCard(input: {
  serverId: string;
  agentId: string;
  question: AgentOpenQuestion;
}): AgentQuestionAnswer | undefined {
  const { serverId, agentId, question } = input;
  const { answers, typing } = useQuestionAnswerStore.getState();
  return answerOnCard(
    question,
    answers[questionAnswerScopeKey(serverId, agentId)]?.[question.id],
    answerKey(serverId, agentId, question.id) in typing,
  );
}

export function saveQuestionAnswer(input: {
  serverId: string;
  agentId: string;
  questionId: string;
  answer: AnswerDraft;
  /** The question as the card showed it; without it, the wording this device holds now. */
  question?: AgentOpenQuestion;
  /**
   * Words still being typed: they count here while the card is up and stay a draft elsewhere. With
   * the pick taken they go with it, finished or not: the pick is an answer already.
   */
  typing?: boolean;
}): void {
  const { serverId, agentId, questionId, typing = false } = input;
  const { draft: isDraft, ...given } = input.answer;
  const scope = questionAnswerScopeKey(serverId, agentId);
  const key = answerKey(serverId, agentId, questionId);
  const current = findOpenQuestion(serverId, agentId, questionId);
  const question = input.question ?? current;
  useQuestionAnswerStore.setState((state) => {
    // Later than every copy it replaces, also when another device's clock runs ahead.
    const updatedAt = Math.max(
      Date.now(),
      (state.answers[scope]?.[questionId]?.updatedAt ?? 0) + 1,
      (current?.answer?.updatedAt ?? 0) + 1,
    );
    const answer: AgentQuestionAnswer = {
      ...given,
      ...(question ? { questionVersion: questionVersion(question) } : {}),
      ...((typing || isDraft) && !given.pick ? { draft: true } : {}),
      updatedAt,
    };
    return {
      answers: { ...state.answers, [scope]: { ...state.answers[scope], [questionId]: answer } },
      typing: typing ? { ...state.typing, [key]: true } : withoutKeys(state.typing, [key]),
    };
  });
  schedulePush(serverId, agentId, questionId);
  startAnswerSync();
}

function withoutKeys<Value>(record: Record<string, Value>, keys: readonly string[]) {
  if (!keys.some((key) => key in record)) return record;
  const next = { ...record };
  for (const key of keys) delete next[key];
  return next;
}

/** The card went away with words nobody finished: from now on they are a draft here too. */
export function stopTypingAnswer(key: string): void {
  useQuestionAnswerStore.setState((state) => ({ typing: withoutKeys(state.typing, [key]) }));
}

/** All picks answered these cards from outside: each folds, as after its own pick key. */
export function foldAnsweredCards(
  cards: readonly { serverId: string; agentId: string; question: Pick<AgentOpenQuestion, "id"> }[],
): void {
  const folds = Object.fromEntries(
    cards.map((card) => [answerKey(card.serverId, card.agentId, card.question.id), {}]),
  );
  useQuestionAnswerStore.setState((state) => ({ folds: { ...state.folds, ...folds } }));
}

/** The cursor entered (`focused`) or left a card's field. */
export function setCardFocus(key: string, focused: boolean): void {
  useQuestionAnswerStore.setState((state) => {
    if (focused) return { focusedCard: key };
    return state.focusedCard === key ? { focusedCard: null } : state;
  });
}

/**
 * Changes the files of the answer the card shows now. An upload can take minutes: words typed, a
 * pick made or files added meanwhile all stay. A question answered or withdrawn during the upload
 * takes no files.
 */
export function changeAnswerFiles(input: {
  serverId: string;
  agentId: string;
  questionId: string;
  change: (files: readonly AgentQuestionAnswerFile[]) => AgentQuestionAnswerFile[];
}): void {
  const { serverId, agentId, questionId } = input;
  const question = findOpenQuestion(serverId, agentId, questionId);
  if (!question) return;
  const answer = readAnswerOnCard({ serverId, agentId, question });
  saveQuestionAnswer({
    serverId,
    agentId,
    questionId,
    question,
    typing: answerKey(serverId, agentId, questionId) in useQuestionAnswerStore.getState().typing,
    answer: {
      pick: answer?.pick ?? false,
      text: answer?.text ?? "",
      ...(answer?.draft ? { draft: true } : {}),
      ...(answer?.spoken ? { spoken: true } : {}),
      files: input.change(answer?.files ?? []).slice(0, MAX_ANSWER_FILES),
    },
  });
}

/** "Change" on an answered question: what he writes next is his whole answer, without the pick. */
export function takePickBack(input: {
  serverId: string;
  agentId: string;
  question: AgentOpenQuestion;
}): void {
  const answer = answerAfterChange(readAnswerOnCard(input));
  if (answer) saveQuestionAnswer({ ...input, questionId: input.question.id, answer });
}

/**
 * Puts words he spoke behind the ones the answer holds now. On a card he is looking at (`typing`)
 * they count like words he types, beside a pick he took. Anywhere else, and on a question asked
 * again with new words since, they are a draft in place of a pick, because he has not read them
 * there.
 */
export function addSpokenWords(input: {
  serverId: string;
  agentId: string;
  questionId: string;
  text: string;
  typing: boolean;
  /** The question he heard himself answer; without it, the wording this device holds now. */
  question?: AgentOpenQuestion;
}): void {
  const { serverId, agentId, questionId } = input;
  const current = findOpenQuestion(serverId, agentId, questionId);
  const isAskedAgain =
    current !== undefined &&
    input.question !== undefined &&
    questionVersion(current) !== questionVersion(input.question);
  const state = useQuestionAnswerStore.getState();
  const local = state.answers[questionAnswerScopeKey(serverId, agentId)]?.[questionId];
  const isTyping = answerKey(serverId, agentId, questionId) in state.typing;
  const answer = current ? readAnswerOnCard({ serverId, agentId, question: current }) : local;
  const text = appendTranscript(answer?.text ?? "", input.text);
  const typing = !isAskedAgain && (input.typing || isTyping);
  saveQuestionAnswer({
    serverId,
    agentId,
    questionId,
    // Under the old wording, an answer the host has for the new one would hide these words.
    question: isAskedAgain ? current : input.question,
    typing,
    answer: {
      ...answerInWords(answer, text),
      spoken: true,
      ...(typing ? {} : { pick: false, draft: true }),
    },
  });
}

/**
 * Whether he can answer the question on a card now. Null while this device does not know: the
 * agent is not loaded, or its host's list came from this device's cache only.
 */
export function isQuestionAnswerable(
  serverId: string,
  agentId: string,
  questionId: string,
): boolean | null {
  if (!hasLoadedAgents(serverId) || !findAgent(serverId, agentId)) return null;
  const question = findOpenQuestion(serverId, agentId, questionId);
  return question !== undefined && !isQuestionHeld(question);
}

// The cache may be older than the question.
function hasLoadedAgents(serverId: string): boolean {
  const snapshot = getHostRuntimeStore().getSnapshot(serverId);
  return !snapshot || snapshot.hasEverLoadedAgentDirectory;
}

/** Drops this device's copies once a message answered them; the host drops the questions. */
export function clearQuestionAnswers(input: {
  serverId: string;
  agentId: string;
  questionIds: readonly string[];
}): void {
  const { serverId, agentId, questionIds } = input;
  const scope = questionAnswerScopeKey(serverId, agentId);
  const keys = questionIds.map((questionId) => answerKey(serverId, agentId, questionId));
  for (const key of keys) {
    clearTimeout(pushTimers.get(key));
    pushTimers.delete(key);
  }
  useQuestionAnswerStore.setState((state) => {
    const current = state.answers[scope];
    if (!current) return state;
    const next = withoutKeys(current, questionIds);
    return {
      answers:
        Object.keys(next).length > 0
          ? { ...state.answers, [scope]: next }
          : withoutKeys(state.answers, [scope]),
      typing: withoutKeys(state.typing, keys),
    };
  });
}

/**
 * The host took a message with these answers. The agent has it: this device's copies go. It waits
 * in the agent's queue: they stay behind the cards, which are away until he takes the message back
 * or the agent gets it.
 */
export function settleSentAnswers(input: {
  serverId: string;
  agentId: string;
  questionIds: readonly string[];
  isQueued: boolean;
}): void {
  const { serverId, agentId, isQueued } = input;
  // COMPAT(questionQueued): an older host leaves the cards standing, so their answers go now.
  const marksQueued = selectHostFeature(useSessionStore.getState(), serverId, "questionQueued");
  if (isQueued && marksQueued) return;
  const questionIds = input.questionIds.filter(
    (questionId) => !findOpenQuestion(serverId, agentId, questionId)?.queued,
  );
  clearQuestionAnswers({ serverId, agentId, questionIds });
}

/**
 * A message from the box used up these answers, whatever he made of their lines there. Emptied and
 * not only dropped: the host and his other devices have copies, and a question that stays open, or
 * waits for a message in the agent's queue, would offer them again.
 */
export function emptyQuestionAnswers(input: {
  serverId: string;
  agentId: string;
  questionIds: readonly string[];
}): void {
  const { serverId, agentId } = input;
  for (const questionId of input.questionIds) {
    const question = findOpenQuestion(serverId, agentId, questionId);
    if (!question || !readAnswerOnCard({ serverId, agentId, question })) continue;
    const answer = { pick: false, text: "", files: [] };
    saveQuestionAnswer({ serverId, agentId, questionId, question, answer });
  }
}

/** As `settleSentAnswers`, for a message he sent from the message box. */
export function settleMessageBoxAnswers(input: {
  serverId: string;
  agentId: string;
  text: string;
  isQueued: boolean;
}): void {
  const { serverId, agentId, text, isQueued } = input;
  const state = useSessionStore.getState();
  const marksQueued = selectHostFeature(state, serverId, "questionQueued");
  const usedUp = findQuestionsAnsweredIn({ serverId, agentId }, text).filter((questionId) => {
    const question = findOpenQuestion(serverId, agentId, questionId);
    if (!question || !isQueued || !marksQueued) return !question?.queued;
    // He may take the message back. An answer that went as its card had it is then there again;
    // one he changed in the box is not his answer any more.
    const answer = readAnswerOnCard({ serverId, agentId, question });
    return (
      !answer || !text.includes(formatAnswerLine(question, answer, hostReadsGoWithPick(serverId)))
    );
  });
  emptyQuestionAnswers({ serverId, agentId, questionIds: usedUp });
}

// Typing writes on every key; the host gets the answer once the typing pauses.
function schedulePush(serverId: string, agentId: string, questionId: string): void {
  const key = answerKey(serverId, agentId, questionId);
  clearTimeout(pushTimers.get(key));
  pushTimers.set(
    key,
    setTimeout(() => {
      pushTimers.delete(key);
      void pushAnswer(serverId, agentId, questionId);
    }, PUSH_DELAY_MS),
  );
}

/** The host's connection an answer can go over; null while it is away or cannot keep answers. */
function answerConnection(serverId: string) {
  const snapshot = getHostRuntimeStore().getSnapshot(serverId);
  if (snapshot?.connectionStatus !== "online" || !snapshot.client) return null;
  if (!selectHostFeature(useSessionStore.getState(), serverId, "questionAnswers")) return null;
  return { client: snapshot.client, epoch: snapshot.connectionEpoch };
}

// Away: `syncAnswers` sends it when the host is back.
async function pushAnswer(serverId: string, agentId: string, questionId: string): Promise<void> {
  const connection = answerConnection(serverId);
  const scope = questionAnswerScopeKey(serverId, agentId);
  const answer = useQuestionAnswerStore.getState().answers[scope]?.[questionId];
  if (!connection || !answer) return;
  // The host refuses an answer to a wording it no longer asks; one too old for versions takes it.
  const question = findOpenQuestion(serverId, agentId, questionId);
  if (question && !answersThisWording(question, answer)) return;
  const kept = question ? toKeptAnswer(question, answer, hostReadsGoWithPick(serverId)) : answer;
  try {
    await connection.client.setAgentQuestionAnswer({ agentId, questionId, answer: kept });
  } catch (error) {
    console.warn("[questions] Failed to save answer", error);
  }
}

/**
 * Before a message with these answers goes: the host takes the newest words first. It drops the
 * answer whose words it was sent; holding older words, it would keep those and offer them again.
 */
export async function pushAnswersBeforeSend(input: {
  serverId: string;
  agentId: string;
  questionIds: readonly string[];
}): Promise<void> {
  const { serverId, agentId, questionIds } = input;
  const local =
    useQuestionAnswerStore.getState().answers[questionAnswerScopeKey(serverId, agentId)] ?? {};
  const waiting = questionIds.filter((questionId) => {
    const kept = findOpenQuestion(serverId, agentId, questionId)?.answer;
    return local[questionId] && local[questionId].updatedAt > (kept?.updatedAt ?? 0);
  });
  await Promise.all(waiting.map((questionId) => pushAnswer(serverId, agentId, questionId)));
}

/** The connection each host last got every waiting answer over. */
const syncedEpochs = new Map<string, number>();

/**
 * Once per connection, sends the host every answer it does not have yet: the ones given while it
 * was away or before the app closed. The host keeps the newest and refuses one for a wording it
 * no longer asks, so sending an old answer again changes nothing there.
 */
function syncAnswers(): void {
  const scopes = Object.entries(useQuestionAnswerStore.getState().answers);
  const returned = new Map<string, number>();
  for (const [scope, byQuestion] of scopes) {
    const [serverId, agentId] = scope.split("\u0000");
    const connection = answerConnection(serverId);
    if (!connection || syncedEpochs.get(serverId) === connection.epoch) continue;
    returned.set(serverId, connection.epoch);
    for (const questionId of Object.keys(byQuestion)) {
      void pushAnswer(serverId, agentId, questionId);
    }
  }
  for (const [serverId, epoch] of returned) syncedEpochs.set(serverId, epoch);
}

interface SpokenAnswerLeftOver {
  serverId: string;
  agentId: string;
  questionId: string;
  text: string;
  files: readonly AgentQuestionAnswerFile[];
}

let takeLeftOver: ((answer: SpokenAnswerLeftOver) => void) | null = null;

/** Who gets the words of `isLeftOver` answers. Until there is one, the answers stay here. */
export function takeSpokenAnswersLeftOver(take: (answer: SpokenAnswerLeftOver) => void): void {
  takeLeftOver = take;
  startAnswerSync();
  pruneClosedAnswers();
}

interface HostCopy {
  updatedAt: number;
  /** The chat's newest message from him while the question was open. */
  lastMessageAt: number | undefined;
}

/** By `answerKey`: the copy of a spoken answer its host showed last. */
const hostCopies = new Map<string, HostCopy>();

/** The chat's message box, or a message on its way from there, has the words already. */
function isInMessageOfHis(chat: { serverId: string; agentId: string }, words: string): boolean {
  return (
    useDraftStore.getState().getDraftInput(buildDraftStoreKey(chat))?.text.includes(words) ||
    Object.values(useOutboxStore.getState().entries).some(
      (entry) =>
        entry.serverId === chat.serverId &&
        entry.agentId === chat.agentId &&
        entry.text.includes(words),
    )
  );
}

/**
 * Whether these are words he spoke that nobody sent, now that their question is closed. The answer
 * is dropped like any other when it is in a message of his, when another device wrote a newer one,
 * or when it was finished, the host had it and a message closed the question: any device could
 * send it. In doubt it is left over.
 */
function isLeftOver(
  ref: Pick<SpokenAnswerLeftOver, "serverId" | "agentId" | "questionId">,
  answer: AgentQuestionAnswer,
  lastMessageAt: number | undefined,
): boolean {
  if (!answer.spoken || !answer.text.trim()) return false;
  if (isAnswerOnItsWay(useOutboxStore.getState(), ref)) return false;
  if (isInMessageOfHis(ref, answer.text.trim())) return false;
  const copy = hostCopies.get(answerKey(ref.serverId, ref.agentId, ref.questionId));
  if (!copy || copy.updatedAt < answer.updatedAt) return true;
  if (copy.updatedAt > answer.updatedAt) return false;
  return answer.draft === true || copy.lastMessageAt === lastMessageAt;
}

// A question that left the agent's open questions (a message answered it, or the agent withdrew it
// with ✖️) takes this device's answer with it: the answer is never sent or pushed to the host, and
// the same label asked again starts empty. An agent this device has not loaded keeps its answers,
// and so does every agent of a host whose list came from this device's cache only.
function pruneClosedAnswers(): void {
  const leftOver: SpokenAnswerLeftOver[] = [];
  for (const [scope, byQuestion] of Object.entries(useQuestionAnswerStore.getState().answers)) {
    const [serverId, agentId] = scope.split("\u0000");
    const agent = findAgent(serverId, agentId);
    if (!agent) continue;
    const open = new Map((agent.openQuestions ?? []).map((question) => [question.id, question]));
    const lastMessageAt = agent.lastUserMessageAt?.getTime();
    const canPrune = hasLoadedAgents(serverId);
    const closed: string[] = [];
    for (const [questionId, answer] of Object.entries(byQuestion)) {
      const key = answerKey(serverId, agentId, questionId);
      const question = open.get(questionId);
      if (question) {
        // A copy for other words than these were given for says nothing about these.
        if (answer.spoken && question.answer && answersThisWording(question, answer)) {
          hostCopies.set(key, { updatedAt: question.answer.updatedAt, lastMessageAt });
        } else {
          hostCopies.delete(key);
        }
        continue;
      }
      if (!canPrune) continue;
      if (isLeftOver({ serverId, agentId, questionId }, answer, lastMessageAt)) {
        if (!takeLeftOver) continue;
        const { text, files = [] } = answer;
        leftOver.push({ serverId, agentId, questionId, text, files });
      }
      hostCopies.delete(key);
      closed.push(questionId);
    }
    if (closed.length > 0) clearQuestionAnswers({ serverId, agentId, questionIds: closed });
  }
  // After the loop: what takes them may change these stores.
  for (const answer of leftOver) takeLeftOver?.(answer);
}

let started = false;

/** Keeps answers in step with the hosts: sent when a host is back, dropped with their question. */
export function startAnswerSync(): void {
  if (started) return;
  started = true;
  const update = () => {
    pruneClosedAnswers();
    syncAnswers();
  };
  useSessionStore.subscribe(update);
  getHostRuntimeStore().subscribeAll(update);
  useQuestionAnswerStore.persist.onFinishHydration(() => {
    syncedEpochs.clear();
    update();
  });
}
