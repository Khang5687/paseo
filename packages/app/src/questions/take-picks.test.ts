import {
  array,
  assert as assertProperty,
  constantFrom,
  integer,
  property,
  record,
  type Arbitrary,
} from "fast-check";
import { beforeEach, expect, it } from "vitest";
import type { AgentOpenQuestion } from "@getpaseo/protocol/messages";
import type { NeedsYouChat } from "@/needs-you/model";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { answerOnCard, type AnswerDraft } from "./answer-message";
import {
  answerKey,
  questionAnswerScopeKey,
  saveQuestionAnswer,
  useQuestionAnswerStore,
} from "./answer-store";
import { listPicksToTake, takePicks } from "./take-picks";

const FILE = {
  id: "file",
  fileName: "order.png",
  mimeType: "image/png",
  size: 1,
  path: "/uploads/order.png",
};
const WORDS = { pick: false, text: "the other one", files: [] };

/** What he did on a card before he taps All picks. */
const DID = {
  nothing: null,
  "attached a file": { ...WORDS, text: "", files: [FILE] },
  "took the pick": { ...WORDS, pick: true, text: "" },
  "answered in his words": WORDS,
  "is typing": WORDS,
  "left words unfinished": { ...WORDS, draft: true },
} satisfies Record<string, AnswerDraft | null>;

interface Card {
  /** Which chat, host and agent asks it. */
  agent: number;
  pick: string | null;
  did: keyof typeof DID;
  /** He sent words back, and the agent has not answered them. */
  pushedBack: boolean;
}

const cards: Arbitrary<Card[]> = array(
  record({
    agent: integer({ min: 0, max: 3 }),
    pick: constantFrom("the first one", null),
    did: constantFrom(...(Object.keys(DID) as (keyof typeof DID)[])),
    pushedBack: constantFrom(false, false, true),
  }),
  { maxLength: 8 },
);

const hostOf = (agent: number) => `host-${agent % 2}`;
const agentOf = (agent: number) => `agent-${agent}`;

/** Puts the cards in the stores; the chats as Needs you lists them, one agent in each. */
function ask(asked: readonly Card[]): NeedsYouChat[] {
  useQuestionAnswerStore.setState({ answers: {}, typing: {}, focusedCard: null, folds: {} });
  const questions = asked.map(
    ({ agent, pick, pushedBack }, index): AgentOpenQuestion & { agent: number } => ({
      agent,
      id: `Q${index}`,
      label: `Q${index}`,
      title: "Which one",
      body: "",
      pick,
      askedAt: "2026-12-26T00:00:00Z",
      ...(pushedBack ? { reply: { text: "research this", sentAt: "2026-12-26T00:01:00Z" } } : {}),
    }),
  );
  const chats = [0, 1, 2, 3].map((agent) => ({
    serverId: hostOf(agent),
    questionGroups: [
      {
        agentId: agentOf(agent),
        questions: questions.filter((question) => question.agent === agent),
      },
    ],
  })) as unknown as NeedsYouChat[];
  for (const serverId of ["host-0", "host-1"]) {
    const groups = chats
      .filter((chat) => chat.serverId === serverId)
      .flatMap((chat) => chat.questionGroups);
    useSessionStore
      .getState()
      .setAgents(
        serverId,
        new Map(
          groups.map((group) => [
            group.agentId,
            { id: group.agentId, serverId, openQuestions: group.questions } as unknown as Agent,
          ]),
        ),
      );
  }
  for (const [index, { agent, did }] of asked.entries()) {
    const answer = DID[did];
    if (!answer) continue;
    saveQuestionAnswer({
      serverId: hostOf(agent),
      agentId: agentOf(agent),
      questionId: `Q${index}`,
      answer,
      typing: did === "is typing",
    });
  }
  return chats;
}

function shownAnswer(serverId: string, agentId: string, question: AgentOpenQuestion) {
  const { answers, typing } = useQuestionAnswerStore.getState();
  return answerOnCard(
    question,
    answers[questionAnswerScopeKey(serverId, agentId)]?.[question.id],
    answerKey(serverId, agentId, question.id) in typing,
  );
}

const readAnswers = (chats: readonly NeedsYouChat[]) =>
  chats.flatMap((chat) =>
    chat.questionGroups.flatMap((group) =>
      group.questions.map((question) => ({
        id: question.id,
        answer: shownAnswer(chat.serverId, group.agentId, question),
      })),
    ),
  );

beforeEach(() => {
  for (const serverId of ["host-0", "host-1"]) {
    useSessionStore.getState().initializeSession(serverId, null);
  }
});

it("rule: All picks takes each pick he did nothing with, and changes no other card", () => {
  assertProperty(
    property(cards, integer({ min: 0, max: 3 }), (asked, only) => {
      const chats = ask(asked);
      const tapped = only === 0 ? chats : chats.slice(only, only + 1);
      const before = readAnswers(chats);
      takePicks(listPicksToTake(tapped, shownAnswer));

      const inTapped = new Set(readAnswers(tapped).map(({ id }) => id));
      for (const [index, { id, answer }] of readAnswers(chats).entries()) {
        const card = asked[Number(id.slice(1))]!;
        const untouched = card.did === "nothing" || card.did === "attached a file";
        if (inTapped.has(id) && card.pick && untouched && !card.pushedBack) {
          expect(answer).toMatchObject({
            pick: true,
            text: "",
            files: card.did === "nothing" ? [] : [FILE],
          });
        } else {
          expect(answer).toEqual(before[index]?.answer);
        }
      }
      // Nothing is left to take.
      expect(listPicksToTake(tapped, shownAnswer)).toEqual([]);
    }),
    { numRuns: 300 },
  );
});

it("leaves words alone that reached the card after the picks were counted", () => {
  const card = { agent: 0, pick: "the first one", did: "nothing", pushedBack: false } as const;
  const chats = ask([card, card]);
  const picks = listPicksToTake(chats, shownAnswer);
  saveQuestionAnswer({ serverId: "host-0", agentId: "agent-0", questionId: "Q0", answer: WORDS });
  takePicks(picks);
  expect(readAnswers(chats).map(({ answer }) => answer)).toMatchObject([WORDS, { pick: true }]);
});
