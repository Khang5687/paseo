import {
  assert as assertProperty,
  boolean,
  commands,
  constant,
  constantFrom,
  modelRun,
  oneof,
  option,
  property,
  record,
  string,
  tuple,
  type Command,
} from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import type { AgentOpenQuestion } from "@getpaseo/protocol/messages";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { answerInWords, answerOnCard, buildAnswerMessage, togglePick } from "./answer-message";
import {
  answerKey,
  changeAnswerFiles,
  questionAnswerScopeKey,
  saveQuestionAnswer,
  stopTypingAnswer,
  useQuestionAnswerStore,
} from "./answer-store";

const serverId = "answer-store-host";
const agentId = "answer-store-agent";

function question(label: string): AgentOpenQuestion {
  return { id: label, label, title: label, body: "", pick: null, askedAt: "2026-11-28T00:00:00Z" };
}

function agent(openQuestions: AgentOpenQuestion[]): Agent {
  return {
    serverId,
    id: agentId,
    provider: "claude",
    status: "idle",
    turn: { phase: "idle", cancellationRequestId: null },
    createdAt: new Date("2026-11-28T00:00:00.000Z"),
    updatedAt: new Date("2026-11-28T00:00:00.000Z"),
    lastUserMessageAt: null,
    lastActivityAt: new Date("2026-11-28T00:00:00.000Z"),
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: "default",
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: null,
    cwd: "/repo",
    workspaceId: "workspace-1",
    model: null,
    parentAgentId: null,
    labels: {},
    openQuestions,
  };
}

const localAnswers = () =>
  useQuestionAnswerStore.getState().answers[questionAnswerScopeKey(serverId, agentId)] ?? {};

function ask(questions: AgentOpenQuestion[]) {
  useSessionStore.getState().setAgents(serverId, new Map([[agentId, agent(questions)]]));
}

function startWith(questions: AgentOpenQuestion[]) {
  useQuestionAnswerStore.setState({ answers: {}, typing: {}, focusedCard: null });
  useSessionStore.getState().initializeSession(serverId, null);
  ask(questions);
}

/** The answer the question's card shows on this device. */
const onCard = (asked: AgentOpenQuestion) =>
  answerOnCard(
    asked,
    localAnswers()[asked.id],
    answerKey(serverId, agentId, asked.id) in useQuestionAnswerStore.getState().typing,
  );

const words = oneof(
  constantFrom("dark blue", "wait", "Đổi màu nhé", "🙂", "Q2 no", "two\nlines", "x".repeat(300)),
  // Something he can read; blank words are not an answer.
  string().map((text) => `o${text}`),
);

afterEach(() => {
  useSessionStore.getState().clearSession(serverId);
  useQuestionAnswerStore.setState({ answers: {}, typing: {}, focusedCard: null });
});

describe("question answers on this device", () => {
  it("does not send a pick for the same label asked again with another pick", () => {
    const first = { ...question("Q5"), pick: "delete the backups" };
    const again = { ...question("Q5"), pick: "keep the backups" };
    startWith([first]);
    saveQuestionAnswer({ serverId, agentId, questionId: "Q5", answer: { pick: true, text: "" } });
    expect(buildAnswerMessage([first], onCard, true)?.text).toBe(
      'Q5 (Q5) go with the agent\'s pick "delete the backups"',
    );

    ask([again]);
    expect(buildAnswerMessage([again], onCard, true)).toBeNull();
  });

  it("rule: an answer counts only for the question he read, and asking anew keeps his words", () => {
    const text = oneof(
      constantFrom("Theme", "", "Đổi màu?", "🙂", "Q7 no", "a\nb", "x".repeat(300)),
      string(),
    );
    const wording = { title: text, body: text, pick: option(text) };
    assertProperty(
      property(
        record(wording),
        record(wording, { requiredKeys: [] }),
        oneof(
          constant({ pick: true, text: "" }),
          words.map((typed) => ({ pick: false, text: typed })),
        ),
        boolean(),
        (first, change, answer, typing) => {
          const read = { ...question("Q5"), ...first };
          const again = { ...read, ...change, askedAt: "2026-11-29T00:00:00Z" };
          const sameQuestion =
            again.title === read.title && again.body === read.body && again.pick === read.pick;
          startWith([read]);
          saveQuestionAnswer({ serverId, agentId, questionId: "Q5", answer, typing });
          expect(buildAnswerMessage([read], onCard, true)?.questionIds).toEqual(["Q5"]);

          ask([again]);
          const sent = buildAnswerMessage([again], onCard, true)?.questionIds ?? [];
          expect(sent).toEqual(sameQuestion ? ["Q5"] : []);
          expect(onCard(again)?.text).toBe(answer.text);
        },
      ),
    );
  });

  it("does not send words he left without finishing", () => {
    startWith([question("Q1")]);
    const typed = { pick: false, text: "wait, let me ch" };
    saveQuestionAnswer({ serverId, agentId, questionId: "Q1", answer: typed, typing: true });
    expect(buildAnswerMessage([question("Q1")], onCard, true)?.questionIds).toEqual(["Q1"]);

    stopTypingAnswer(answerKey(serverId, agentId, "Q1"));
    expect(buildAnswerMessage([question("Q1")], onCard, true)).toBeNull();
    expect(onCard(question("Q1"))?.text).toBe("wait, let me ch");
  });

  it("rule: Send takes the answers he gave and the words he is typing, never words he left", () => {
    interface Card {
      state: "empty" | "pick" | "typing" | "finished" | "left";
      text: string;
    }
    type Cards = Record<string, Card>;
    const asked = ["Q1", "Q2", "Q3"].map((label) =>
      Object.assign(question(label), { pick: `pick ${label}` }),
    );
    const byId = Object.fromEntries(asked.map((entry) => [entry.id, entry]));

    class CardAction implements Command<Cards, null> {
      constructor(
        readonly id: string,
        readonly kind: "type" | "enter" | "leave" | "pick" | "attach",
        readonly text: string,
      ) {}
      check() {
        return true;
      }
      run(cards: Cards) {
        const { id, kind } = this;
        const card = cards[id];
        const target = { serverId, agentId, questionId: id, question: byId[id] };
        const shown = onCard(byId[id]);
        if (kind === "type") {
          saveQuestionAnswer({ ...target, answer: answerInWords(shown, this.text), typing: true });
          cards[id] = { state: card.state === "pick" ? "pick" : "typing", text: this.text };
        } else if (kind === "enter" && shown?.text) {
          saveQuestionAnswer({ ...target, answer: answerInWords(shown, shown.text) });
          if (card.state !== "pick") cards[id] = { ...card, state: "finished" };
        } else if (kind === "leave") {
          stopTypingAnswer(answerKey(serverId, agentId, id));
          if (card.state === "typing") cards[id] = { ...card, state: "left" };
        } else if (kind === "pick") {
          const next = togglePick(shown);
          saveQuestionAnswer({ ...target, answer: next, typing: next.draft });
          // Without the pick, the words he added count as words he is typing.
          const withoutPick = card.text ? "typing" : "empty";
          cards[id] = { ...card, state: card.state === "pick" ? withoutPick : "pick" };
        } else if (kind === "attach") {
          const file = { id: "f", fileName: "a.png", mimeType: "image/png", size: 1, path: "/f" };
          changeAnswerFiles({ ...target, change: (files) => [...files, file] });
        }
        const ready = Object.entries(cards).filter(
          ([, { state }]) => state !== "empty" && state !== "left",
        );
        const message = buildAnswerMessage(asked, onCard, true);
        expect(message?.questionIds ?? []).toEqual(ready.map(([entry]) => entry));
        const picked = ready.filter(([, { state }]) => state === "pick").map(([entry]) => entry);
        expect(asked.filter((entry) => onCard(entry)?.pick).map(({ id: at }) => at)).toEqual(
          picked,
        );
        // Words he left are still on the card.
        for (const [entry, { text }] of Object.entries(cards)) {
          expect(onCard(byId[entry])?.text ?? "").toBe(text);
        }
      }
      toString() {
        return `${this.kind} ${this.id} ${JSON.stringify(this.text)}`;
      }
    }

    const actions = tuple(
      constantFrom("Q1", "Q2", "Q3"),
      constantFrom("type", "enter", "leave", "pick", "attach"),
      words,
    ).map(([id, kind, text]) => new CardAction(id, kind, text));
    const emptyCards = () => {
      startWith(asked);
      const model: Cards = {};
      for (const { id } of asked) model[id] = { state: "empty", text: "" };
      return { model, real: null };
    };
    assertProperty(
      property(commands([actions], { maxCommands: 20 }), (steps) => modelRun(emptyCards, steps)),
    );
  });

  it("drops the half answer of a question the agent withdrew, so asking it again starts empty", () => {
    const store = useSessionStore.getState();
    store.initializeSession(serverId, null);
    store.setAgents(serverId, new Map([[agentId, agent([question("Q630"), question("Q653")])]]));
    saveQuestionAnswer({
      serverId,
      agentId,
      questionId: "Q630",
      answer: { pick: false, text: "ten minutes" },
    });
    saveQuestionAnswer({ serverId, agentId, questionId: "Q653", answer: { pick: true, text: "" } });
    expect(Object.keys(localAnswers())).toEqual(["Q630", "Q653"]);

    // The agent's ✖️ Q630 reached this device: only Q653 stays open.
    store.setAgents(serverId, new Map([[agentId, agent([question("Q653")])]]));
    expect(Object.keys(localAnswers())).toEqual(["Q653"]);

    store.setAgents(serverId, new Map([[agentId, agent([question("Q653"), question("Q630")])]]));
    expect(localAnswers().Q630).toBeUndefined();
  });
});
