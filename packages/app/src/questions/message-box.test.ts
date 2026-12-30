import {
  array,
  assert as assertProperty,
  asyncProperty,
  constantFrom,
  record,
  tuple,
} from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentOpenQuestion, AgentQuestionAnswer } from "@getpaseo/protocol/messages";
import { dispatchComposerAgentMessage } from "@/composer/actions";
import { agentComposer } from "@/composer/agent-composer";
import { spoken } from "@/test-utils/spoken-dictation";
import { createComposerOutbox } from "@/composer/outbox";
import { useOutboxStore } from "@/composer/outbox/store";
import { createMessageSubmissionWriter } from "@/composer/submission/writer";
import { buildDraftStoreKey } from "@/stores/draft-keys";
import { useDraftStore } from "@/stores/draft-store";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { answerFilesAsAttachments, hasUnsentAnswer, isQuestionAnswered } from "./answer-message";
import {
  answerKey,
  readAnswerOnCard,
  saveQuestionAnswer,
  takeSpokenAnswersLeftOver,
  useQuestionAnswerStore,
} from "./answer-store";
import { getAnswersInMessageBox } from "./in-message-box";
import { moveAnswersToMessageBox } from "./message-box";
import { getQuestionsOnTheWay } from "./on-the-way";
import { spokenAnswerTarget, startSpokenAnswer } from "./spoken-answer";
import { listAgentPicks } from "./take-picks";

const serverId = "box-host";
const agentId = "box-agent";
const chat = { serverId, agentId };
const draftKey = buildDraftStoreKey(chat);

// The connection only; every store is the real one.
const runtime = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    getSnapshot: () => ({
      connectionStatus: "online",
      connectionEpoch: 1,
      client: runtime.client,
      hasEverLoadedAgentDirectory: true,
    }),
    getClient: () => runtime.client,
    subscribe: () => () => {},
    subscribeAll: () => () => {},
  }),
}));

vi.mock("@/dictation/app-store", async () => ({
  dictationStore: (await import("@/test-utils/spoken-dictation")).spoken.store,
}));

const FILE = { id: "u1", fileName: "a.png", mimeType: "image/png", size: 1, path: "/u1" };

const questions = ["Q1", "Q2", "Q3"].map(
  (label): AgentOpenQuestion => ({
    id: label,
    label,
    title: `Title ${label}`,
    body: "",
    pick: `plan ${label}`,
    askedAt: "2026-12-30T00:00:00Z",
  }),
);
const [first] = questions;

function ask(open: readonly AgentOpenQuestion[]) {
  const agent = { id: agentId, serverId, cwd: "/repo", openQuestions: open } as unknown as Agent;
  useSessionStore.getState().setAgents(serverId, new Map([[agentId, agent]]));
}

const answer = (question: AgentOpenQuestion, given: Omit<AgentQuestionAnswer, "updatedAt">) =>
  saveQuestionAnswer({ ...chat, questionId: question.id, question, answer: given });

const move = (open = questions) =>
  moveAnswersToMessageBox({
    ...chat,
    questions: open,
    answerFor: (question) =>
      getAnswersInMessageBox().has(answerKey(serverId, agentId, question.id))
        ? undefined
        : readAnswerOnCard({ ...chat, question }),
  });

const box = () => useDraftStore.getState().getDraftInput(draftKey);
const write = (text: string) => useDraftStore.getState().replaceDraftText({ draftKey, text });
const inBox = () =>
  questions.filter(({ id }) => getAnswersInMessageBox().has(answerKey(serverId, agentId, id)));

/** What the message box's Send does with the words in it. */
function sendBox() {
  const { text = "", attachments = [] } = box() ?? {};
  useDraftStore.getState().clearDraftInput({ draftKey, lifecycle: "sent" });
  return dispatchComposerAgentMessage({
    client: runtime.client as never,
    agentId,
    text,
    attachments,
    submission: createMessageSubmissionWriter(serverId),
    outbox: createComposerOutbox(serverId, agentId, { onListed: () => {}, onReturned: () => {} }),
    activeTurnBehavior: "steer",
  });
}

beforeEach(() => {
  runtime.client = null;
  const sessions = useSessionStore.getState();
  sessions.initializeSession(serverId, null);
  sessions.updateSessionServerInfo(serverId, {
    serverId,
    hostname: null,
    version: null,
    features: { questionAnswers: true, questionGoWithPick: true },
  });
  useQuestionAnswerStore.setState({ answers: {}, typing: {}, focusedCard: null });
  useOutboxStore.setState({ entries: {}, waiting: {} });
  useDraftStore.setState({ drafts: {} });
  ask(questions);
});

describe("answers in the chat's message box", () => {
  it("stand on their own lines behind his words, with his files, and room under them", async () => {
    write("Before you start:  ");
    answer(first, { pick: true, text: "bigger on the phone", files: [FILE] });
    answer(questions[2], { pick: false, text: "later" });
    await move();
    expect(box()?.text).toBe(
      [
        "Before you start:",
        'Q1 (Title Q1) go with the agent\'s pick "plan Q1", and in my own words: bigger on the phone [files: a.png]',
        "Q3 (Title Q3) later",
        "",
        "",
      ].join("\n"),
    );
    expect(box()?.attachments).toEqual(answerFilesAsAttachments([FILE]));
  });

  it("a second tap adds nothing", async () => {
    answer(first, { pick: true, text: "", files: [FILE] });
    const stale = readAnswerOnCard({ ...chat, question: first });
    await move();
    const once = box();
    await moveAnswersToMessageBox({ ...chat, questions, answerFor: () => stale });
    expect(box()?.text.match(/Q1 \(/g)).toHaveLength(1);
    expect(box()?.attachments).toEqual(once?.attachments);
  });

  it("rule: each answer is on its card or in the box, never both, whatever he does to the text", async () => {
    const given = record({
      question: constantFrom(...questions),
      pick: constantFrom(true, false),
      text: constantFrom("", "blue", "why Q2?"),
    });
    const edit = constantFrom<"move" | "clear" | "drop first line" | "add">(
      "move",
      "clear",
      "drop first line",
      "add",
    );
    await assertProperty(
      asyncProperty(array(tuple(given, edit), { maxLength: 8 }), async (steps) => {
        useQuestionAnswerStore.setState({ answers: {}, typing: {} });
        useDraftStore.setState({ drafts: {} });
        const answers = new Map<string, string>();
        for (const [{ question, pick, text }, did] of steps) {
          if (!inBox().includes(question)) {
            answer(question, { pick, text });
            answers.set(question.id, pick || text ? "answered" : "");
          }
          if (did === "move") await move();
          if (did === "clear") write("");
          if (did === "drop first line") write((box()?.text ?? "").split("\n").slice(1).join("\n"));
          if (did === "add") write(`${box()?.text ?? ""}\nAlso, why is Q3 slow?`);
          for (const entry of questions) {
            const stands = (box()?.text ?? "").includes(`${entry.id} (Title`);
            expect(inBox().includes(entry)).toBe(stands);
            // The card keeps the answer, for when the line goes.
            expect(isQuestionAnswered(readAnswerOnCard({ ...chat, question: entry }))).toBe(
              Boolean(answers.get(entry.id)),
            );
          }
        }
      }),
    );
  });

  it("All picks leaves a question that stands there alone", async () => {
    write("Q1 (Title Q1) no, square");
    const picks = listAgentPicks(chat, questions, () => undefined);
    expect(picks.map(({ question }) => question.id)).toEqual(["Q2", "Q3"]);
  });

  it.each([
    ["as he moved it", (text: string) => text],
    ["with its answer turned into a question", () => "Q1 (Title Q1) why? research it\n\n"],
  ])("stay away while the message goes, and leave with it: %s", async (_case, change) => {
    const arrived = Promise.withResolvers<void>();
    const sent: string[] = [];
    const saved = vi.fn(async () => {});
    runtime.client = {
      isConnected: true,
      getLastServerInfoMessage: () => null,
      sendAgentMessage: (_agentId: string, message: string) => {
        sent.push(message);
        return arrived.promise;
      },
      setAgentQuestionAnswer: saved,
    };
    // The host has its own copy, which stays while the question is open.
    const asked = [{ ...first, answer: { pick: false, text: "blue", updatedAt: Date.now() } }];
    ask(asked);
    await move(asked);
    write(`${change(box()?.text ?? "")}And make it fast.`);
    const sending = sendBox();
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(inBox()).toEqual([]);
    expect([...getQuestionsOnTheWay()]).toEqual([answerKey(serverId, agentId, "Q1")]);

    arrived.resolve();
    await sending;
    // The agent can keep the question open; the answer it got is not offered again.
    expect(getQuestionsOnTheWay().size).toBe(0);
    expect(hasUnsentAnswer(readAnswerOnCard({ ...chat, question: asked[0] }))).toBe(false);
    await vi.waitFor(() =>
      expect(saved).toHaveBeenLastCalledWith(
        expect.objectContaining({
          questionId: "Q1",
          answer: expect.objectContaining({ pick: false, text: "" }),
        }),
      ),
    );
    expect(sent[0]).toContain("\n\nAnd make it fast.");
  });

  it("words he spoke are not put there again when their question closes", async () => {
    const leftOver = vi.fn();
    takeSpokenAnswersLeftOver(leftOver);
    answer(first, { pick: false, text: "the blue one", spoken: true });
    await move();
    ask(questions.slice(1));
    expect(leftOver).not.toHaveBeenCalled();
    expect(box()?.text).toContain("the blue one");
  });

  it("leaves the question he is speaking to on its card, where his words land", async () => {
    answer(first, { pick: true, text: "" });
    answer(questions[1], { pick: false, text: "blue" });
    const { key } = spokenAnswerTarget({ ...chat, questionId: "Q1" });
    await startSpokenAnswer({ ...chat, question: first, muteOutput: false });
    await spoken.whenStatus(key, "recording");
    await move();
    expect(inBox().map(({ id }) => id)).toEqual(["Q2"]);
    await spoken.reset();
  });

  it("marks the message as spoken only when he spoke one of them", async () => {
    const markSpoken = vi.fn();
    const detach = agentComposer(serverId, agentId).attachInput({
      isLive: () => false,
      isRevealed: () => false,
      setText: () => {},
      insertText: () => {},
      focus: async () => {},
      markSpoken,
    });
    answer(first, { pick: true, text: "" });
    await move();
    expect(markSpoken).not.toHaveBeenCalled();
    answer(questions[1], { pick: false, text: "blue", spoken: true });
    await move();
    expect(markSpoken).toHaveBeenCalledOnce();
    detach();
  });
});
