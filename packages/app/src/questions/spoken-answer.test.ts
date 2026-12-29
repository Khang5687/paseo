import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentOpenQuestion } from "@getpaseo/protocol/messages";
import { questionVersion } from "@getpaseo/protocol/question-version";
import { useOutboxStore } from "@/composer/outbox/store";
import { buildDraftStoreKey } from "@/stores/draft-keys";
import { useDraftStore } from "@/stores/draft-store";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { spoken } from "@/test-utils/spoken-dictation";
import { answerOnCard, buildAnswerMessage } from "./answer-message";
import {
  answerKey,
  questionAnswerScopeKey,
  saveQuestionAnswer,
  useQuestionAnswerStore,
} from "./answer-store";
import { landSpokenWords, spokenAnswerTarget, startSpokenAnswer } from "./spoken-answer";

vi.mock("@/dictation/app-store", async () => ({
  dictationStore: (await import("@/test-utils/spoken-dictation")).spoken.store,
}));
vi.mock("@/utils/navigate-to-agent", () => ({ navigateToAgent: vi.fn() }));

const serverId = "spoken-host";
const agentId = "spoken-agent";
const messageBox = buildDraftStoreKey({ serverId, agentId });

const question = (over: Partial<AgentOpenQuestion> = {}): AgentOpenQuestion => ({
  id: "Q5",
  label: "Q5",
  title: "Strip icons",
  body: "",
  pick: "square ones",
  askedAt: "2026-12-29T00:00:00Z",
  ...over,
});

function ask(...openQuestions: AgentOpenQuestion[]) {
  const agent = { id: agentId, serverId, openQuestions } as unknown as Agent;
  useSessionStore.getState().setAgents(serverId, new Map([[agentId, agent]]));
}

/** The chat's list, when his newest message in it went out at `lastUserMessageAt`. */
function askAfterMessage(lastUserMessageAt: Date, ...openQuestions: AgentOpenQuestion[]) {
  const agent = { id: agentId, serverId, openQuestions, lastUserMessageAt } as unknown as Agent;
  useSessionStore.getState().setAgents(serverId, new Map([[agentId, agent]]));
}

const target = () => spokenAnswerTarget({ serverId, agentId, questionId: "Q5" });

/** What the card of the question shows, and what Send would take. */
function onCard(asked = question()) {
  const { answers, typing } = useQuestionAnswerStore.getState();
  const local = answers[questionAnswerScopeKey(serverId, agentId)]?.[asked.id];
  return answerOnCard(asked, local, answerKey(serverId, agentId, asked.id) in typing);
}
const sent = (asked = question()) => buildAnswerMessage([asked], () => onCard(asked), true);

async function talk(asked = question()) {
  await startSpokenAnswer({ serverId, agentId, question: asked, muteOutput: false });
  spoken.talk();
}

async function finish(words: string | null, ends: "idle" | "failed" = "idle") {
  spoken.hear(words);
  await spoken.store.confirm(target().key, { autoSend: false });
  await spoken.whenStatus(target().key, ends);
}

/** A message with this question's answer is on its way to its connected host. */
function sendAnswer() {
  useOutboxStore.getState().put({
    id: "message",
    serverId,
    agentId,
    text: "Q5 (Strip icons) round",
    spoken: false,
    attachments: [],
    attachmentSubmitFormat: "forge",
    activeTurnBehavior: "steer",
    uploads: [],
    sendStarted: true,
    since: null,
    createdAt: 1,
    failure: null,
    questionIds: ["Q5"],
  });
}

beforeEach(() => {
  useOutboxStore.setState({ entries: {}, waiting: {} });
  useQuestionAnswerStore.setState({ answers: {}, typing: {}, focusedCard: null });
  useSessionStore.getState().initializeSession(serverId, null);
  ask(question());
});
afterEach(() => spoken.reset());

describe("words spoken to a question whose card is not there", () => {
  it("wait in its answer as a draft, behind what he had, and Send leaves them out", async () => {
    saveQuestionAnswer({
      serverId,
      agentId,
      questionId: "Q5",
      answer: { pick: false, text: "round," },
    });
    await talk();
    await finish("like the avatars");
    expect(onCard()).toMatchObject({ text: "round, like the avatars", draft: true, spoken: true });
    expect(sent()).toBeNull();
    expect(spoken.drafts.size).toBe(0);
  });

  it("take the place of a pick he made meanwhile, and leave the files", async () => {
    await talk();
    const file = { id: "a", fileName: "a.png", mimeType: "image/png", size: 1, path: "/a" };
    saveQuestionAnswer({
      serverId,
      agentId,
      questionId: "Q5",
      answer: { pick: true, text: "", files: [file] },
    });
    await finish("no, round");
    expect(onCard()).toMatchObject({ pick: false, text: "no, round", files: [file] });
  });

  it("are a draft on the new wording when the agent asked again while he spoke", async () => {
    await talk();
    const again = question({ body: "Round or square, and which size?" });
    ask(again);
    await finish("round");
    expect(onCard(again)).toMatchObject({ text: "round", draft: true });
    expect(sent(again)).toBeNull();
  });

  it("show on the new wording also when the host already has an answer to it", async () => {
    await talk();
    const again = question({ body: "Round or square, and which size?" });
    const answer = {
      pick: true,
      text: "",
      questionVersion: questionVersion(again),
      updatedAt: Date.now() - 1000,
    };
    ask({ ...again, answer });
    await finish("round");
    expect(onCard({ ...again, answer })).toMatchObject({ text: "round", draft: true });
    expect(sent({ ...again, answer })).toBeNull();
  });
});

describe("words nobody sent when their question closes", () => {
  const IN_THE_BOX = "Q5 (Strip icons) round";

  it("go to the message box when they land while his answer goes out", async () => {
    saveQuestionAnswer({
      serverId,
      agentId,
      questionId: "Q5",
      answer: { pick: true, text: "" },
    });
    await talk();
    sendAnswer();
    await finish("round");
    ask();
    expect(spoken.drafts.get(messageBox)).toBe(IN_THE_BOX);
    expect(spoken.notices).toEqual(["question_closed"]);
  });

  it("go to the message box from an answer the closed question would take along", async () => {
    await talk();
    await finish("round");
    expect(spoken.drafts.size).toBe(0);
    ask();
    expect(spoken.drafts.get(messageBox)).toBe(IN_THE_BOX);
    expect(spoken.notices).toEqual(["question_closed"]);
    expect(onCard()).toBeUndefined();
    ask(question());
    ask();
    expect(spoken.notices).toHaveLength(1);
  });

  it("go there too when he finished the answer and the host never had it", async () => {
    await talk();
    await finish("round");
    saveQuestionAnswer({
      serverId,
      agentId,
      questionId: "Q5",
      answer: { pick: false, text: "round", spoken: true },
    });
    ask();
    expect(spoken.drafts.get(messageBox)).toBe(IN_THE_BOX);
  });

  it.each([
    ["this device sends them", () => sendAnswer()],
    [
      "another device finished the answer",
      () => {
        const updatedAt = (onCard()?.updatedAt ?? 0) + 1;
        ask(question({ answer: { pick: false, text: "round", spoken: true, updatedAt } }));
      },
    ],
  ])("do not come back when %s", async (_what, take) => {
    await talk();
    await finish("round");
    take();
    ask();
    expect(spoken.drafts.size).toBe(0);
    expect(onCard()).toBeUndefined();
  });

  describe("when he finished the answer and the host has it", () => {
    const BEFORE = new Date("2026-12-29T10:00:00Z");
    const LATER = new Date("2026-12-29T10:05:00Z");

    beforeEach(async () => {
      await talk();
      await finish("round");
      saveQuestionAnswer({
        serverId,
        agentId,
        questionId: "Q5",
        answer: { pick: false, text: "round", spoken: true },
      });
      askAfterMessage(BEFORE, question({ answer: onCard() }));
    });

    it("do not come back when a message closed the question: any device could send them", () => {
      askAfterMessage(LATER);
      expect(spoken.drafts.size).toBe(0);
      expect(onCard()).toBeUndefined();
    });

    it("go to the message box when the agent withdrew the question", () => {
      askAfterMessage(BEFORE);
      expect(spoken.drafts.get(messageBox)).toBe(IN_THE_BOX);
    });

    it("go there also when he wrote about something else before that", () => {
      askAfterMessage(LATER, question({ answer: onCard() }));
      askAfterMessage(LATER);
      expect(spoken.drafts.get(messageBox)).toBe(IN_THE_BOX);
    });
  });

  it("go to the message box when another device answered only the question's new words", async () => {
    await talk();
    await finish("round");
    const again = question({ body: "Round or square, and which size?" });
    const updatedAt = (onCard()?.updatedAt ?? 0) + 1;
    const answer = { pick: true, text: "", questionVersion: questionVersion(again), updatedAt };
    ask({ ...again, answer });
    ask();
    expect(spoken.drafts.get(messageBox)).toBe(IN_THE_BOX);
  });

  it("take the files of their answer along", async () => {
    await talk();
    await finish("round");
    const file = {
      id: "f1",
      fileName: "icons.png",
      mimeType: "image/png",
      size: 3,
      path: "/tmp/icons.png",
    };
    saveQuestionAnswer({
      serverId,
      agentId,
      questionId: "Q5",
      answer: { pick: false, text: "round", spoken: true, files: [file] },
    });
    ask();
    expect(spoken.drafts.get(messageBox)).toBe(IN_THE_BOX);
    expect(useDraftStore.getState().getDraftInput(messageBox)?.attachments).toEqual([
      { kind: "file", attachment: { type: "uploaded_file", ...file } },
    ]);
  });

  it("leave typed answers as they were: those go with their question", async () => {
    await talk();
    await spoken.store.cancel(target().key);
    saveQuestionAnswer({
      serverId,
      agentId,
      questionId: "Q5",
      answer: { pick: false, text: "round", draft: true },
    });
    ask();
    expect(spoken.drafts.size).toBe(0);
    expect(onCard()).toBeUndefined();
  });
});

describe("words spoken to a question that is gone", () => {
  it.each([
    ["was answered or withdrawn", () => ask(question({ id: "Q6", label: "Q6" }))],
    [
      "was put on hold",
      () => ask(question({ hold: { reason: "a demo", heldAt: "2026-12-29T01:00:00Z" } })),
    ],
  ])("go to the message box with its name when it %s, and he is told", async (_how, close) => {
    await talk();
    close();
    await finish("round, like the avatars");
    expect(spoken.drafts.get(messageBox)).toBe("Q5 (Strip icons) round, like the avatars");
    expect(spoken.notices).toEqual(["question_closed"]);
    expect(onCard()).toBeUndefined();
  });

  it("go through the open message box, which knows they were spoken", async () => {
    const received: string[] = [];
    const detach = spoken.store.attachComposer(
      { key: messageBox, sendsTo: messageBox, open: null },
      { isOnScreen: true, receiveTranscript: (text) => received.push(text) },
    );
    await talk();
    ask();
    await finish("round");
    detach();
    expect(received).toEqual(["Q5 (Strip icons) round"]);
    expect(spoken.drafts.size).toBe(0);
  });

  it("stay with the question while this device does not know whether it is open", async () => {
    await talk();
    useSessionStore.getState().setAgents(serverId, new Map());
    await finish("round");
    ask(question());
    expect(onCard()?.text).toBe("round");
    expect(spoken.drafts.size).toBe(0);
  });
});

describe("a recording that failed", () => {
  it("comes back on Retry with its words, and a second tap on the mic does not replace it", async () => {
    await talk();
    await finish(null, "failed");
    expect(await spoken.listKept()).toHaveLength(1);
    await talk();
    expect(spoken.status(target().key)).toBe("failed");
    spoken.hear("round");
    spoken.store.retry(target().key);
    await spoken.whenStatus(target().key, "idle");
    expect(onCard()?.text).toBe("round");
    expect(await spoken.listKept()).toEqual([]);
  });

  it("is back after the app closed, on the question it was for", async () => {
    await talk();
    await finish(null, "failed");
    const kept = [...spoken.backend.records.values()];

    vi.resetModules();
    // The reset keeps mocked modules, and with it the store of the closed app.
    vi.doMock("@/dictation/app-store", async () => ({
      dictationStore: (await import("@/test-utils/spoken-dictation")).spoken.store,
    }));
    const next = await import("@/test-utils/spoken-dictation");
    const { restoreSpokenAnswers } = await import("./spoken-answer");
    for (const recording of kept) next.spoken.backend.records.set(recording.key, recording);
    await restoreSpokenAnswers();
    await next.spoken.whenStatus(target().key, "failed");
    // It loads the app's modules a second time.
  }, 30_000);

  it("is only kept in memory when the question's name is too long for a file name", () => {
    const id = `t:${"một câu hỏi rất dài ".repeat(5)}`.slice(0, 82);
    expect(spokenAnswerTarget({ serverId, agentId, questionId: id }).keep).toBeUndefined();
    expect(target().keep).toBeDefined();
  });
});

it("silence changes nothing", () => {
  expect(landSpokenWords(target(), "  ", { isCardShown: true })).toBe(false);
  expect(onCard()).toBeUndefined();
});
