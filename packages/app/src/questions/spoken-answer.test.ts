import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentOpenQuestion } from "@getpaseo/protocol/messages";
import { buildDraftStoreKey } from "@/stores/draft-keys";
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

beforeEach(() => {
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
