import {
  array,
  assert as assertProperty,
  asyncProperty,
  constantFrom,
  nat,
  tuple,
} from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentOpenQuestion, AgentQuestionAnswer } from "@getpaseo/protocol/messages";
import { holdsAnswerLine } from "@getpaseo/protocol/question-answer-line";
import { resolveChatSendActions, sendToChat, type SendPress } from "@/composer/send-to-chat";
import type { SendBehavior } from "@/hooks/use-settings/storage";
import { buildDraftStoreKey } from "@/stores/draft-keys";
import { useDraftStore } from "@/stores/draft-store";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { buildAnswerMessage, isQuestionAnswered } from "./answer-message";
import {
  answerKey,
  readAnswerOnCard,
  saveQuestionAnswer,
  useQuestionAnswerStore,
} from "./answer-store";
import { getAnswersInMessageBox } from "./in-message-box";
import { getQuestionsOnTheWay } from "./on-the-way";
import { sendQuestionAnswers } from "./send-answers";

const serverId = "queue-host";
const agentId = "queue-agent";
const chat = { serverId, agentId };
const draftKey = buildDraftStoreKey(chat);

// The connection and the saved settings only; every store is the real one.
const runtime = vi.hoisted(() => ({
  client: null as unknown,
  settings: { sendBehavior: "queue", alternateSendBehavior: "steer" },
}));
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
vi.mock("@/hooks/use-settings", async (importActual) => ({
  ...(await importActual<typeof import("@/hooks/use-settings")>()),
  getAppSettings: async () => runtime.settings,
}));

/** A host as the app sees it: one agent, its queue, and the questions it asks. */
class Host {
  questions = ["Q1", "Q2", "Q3"].map(
    (label): AgentOpenQuestion => ({
      id: label,
      label,
      title: `Title ${label}`,
      body: "",
      pick: `plan ${label}`,
      askedAt: "2026-12-30T00:00:00Z",
    }),
  );
  queue: { id: string; text: string }[] = [];
  /** What the agent got, in order. */
  received: { text: string; behavior: string | undefined }[] = [];

  constructor(
    public isWorking: boolean,
    private readonly marksQueued = true,
  ) {}

  readonly client = {
    isConnected: true,
    getLastServerInfoMessage: () => null,
    setAgentQuestionAnswer: async (input: { questionId: string; answer: AgentQuestionAnswer }) => {
      const kept = this.questions.find(({ id }) => id === input.questionId)?.answer;
      if (kept && kept.updatedAt >= input.answer.updatedAt) return;
      this.questions = this.questions.map((question) =>
        question.id === input.questionId ? { ...question, answer: input.answer } : question,
      );
      this.show();
    },
    sendAgentMessage: async (
      _agentId: string,
      text: string,
      options: { messageId: string; activeTurnBehavior?: string },
    ) => {
      if (options.activeTurnBehavior === "queue" && this.isWorking) {
        this.queue.push({ id: options.messageId, text });
        this.show();
        return { deliveryStatus: "queued" };
      }
      this.deliver(text, options.activeTurnBehavior);
      return {};
    },
  };

  deliver(text: string, behavior: string | undefined) {
    this.received.push({ text, behavior });
    this.questions = this.questions.filter((question) => !holdsAnswerLine(text, question));
    this.show();
  }

  /** The turn ends, and the queue's first message starts the next one. */
  nextTurn() {
    const next = this.queue.shift();
    if (next) this.deliver(next.text, "queue");
  }

  takeBack(index: number): string | undefined {
    const [message] = this.queue.splice(index, 1);
    this.show();
    return message?.text;
  }

  show(features: Record<string, boolean> = {}) {
    const openQuestions = this.questions.map(({ queued: _queued, ...question }) => ({
      ...question,
      ...(this.marksQueued && this.queue.some(({ text }) => holdsAnswerLine(text, question))
        ? { queued: true }
        : {}),
    }));
    const turn = this.isWorking
      ? { phase: "open", turnId: "t", startedAt: null, cancellationRequestId: null }
      : undefined;
    const agent = { id: agentId, serverId, cwd: "/repo", openQuestions, turn };
    const sessions = useSessionStore.getState();
    sessions.setAgents(serverId, new Map([[agentId, agent as unknown as Agent]]));
    if (Object.keys(features).length === 0) return;
    sessions.updateSessionServerInfo(serverId, {
      serverId,
      hostname: null,
      version: null,
      features,
    });
  }
}

function openHost(isWorking: boolean, features: Record<string, boolean> = {}): Host {
  useSessionStore.getState().clearSession(serverId);
  useSessionStore.getState().initializeSession(serverId, null);
  useQuestionAnswerStore.setState({ answers: {}, typing: {}, focusedCard: null });
  useDraftStore.setState({ drafts: {} });
  const host = new Host(isWorking, features.questionQueued);
  runtime.client = host.client;
  host.show({
    agentMessageQueue: true,
    questionAnswers: true,
    questionGoWithPick: true,
    questionQueued: true,
    ...features,
  });
  return host;
}

const keyOf = ({ id }: AgentOpenQuestion) => answerKey(serverId, agentId, id);
const cards = (host: Host) =>
  host.questions.filter((question) => !getQuestionsOnTheWay().has(keyOf(question)));
const answerOn = (question: AgentOpenQuestion) =>
  getAnswersInMessageBox().has(keyOf(question))
    ? undefined
    : readAnswerOnCard({ ...chat, question });
const say = (question: AgentOpenQuestion, text: string) =>
  saveQuestionAnswer({
    ...chat,
    questionId: question.id,
    question,
    answer: { pick: true, text, files: [] },
  });
const send = (host: Host, press: SendPress) =>
  sendQuestionAnswers({ ...chat, questions: cards(host), answerFor: answerOn, press });
const box = () => useDraftStore.getState().getDraftInput(draftKey)?.text ?? "";
const write = (text: string) => useDraftStore.getState().replaceDraftText({ draftKey, text });

function resolveActions(sendBehavior: SendBehavior, alternateSendBehavior: SendBehavior) {
  return resolveChatSendActions(
    useSessionStore.getState(),
    chat,
    { sendBehavior, alternateSendBehavior },
    { carriesAnswers: true },
  );
}

beforeEach(() => {
  runtime.settings = { sendBehavior: "queue", alternateSendBehavior: "steer" };
});

describe("a tap and a hold on Send under the questions", () => {
  const SETTINGS = [
    ["queue", "steer"],
    ["steer", "queue"],
    ["interrupt", "queue"],
    ["queue", "interrupt"],
  ] as const;

  it.each(SETTINGS)("do what he set while the agent works: %s, hold %s", (tap, hold) => {
    openHost(true);
    expect(resolveActions(tap, hold)).toEqual({ tap, hold });
  });

  it.each(SETTINGS)("both send at once while it is idle: %s, hold %s", (tap, hold) => {
    openHost(false);
    const now = tap === "queue" ? hold : tap;
    expect(resolveActions(tap, hold)).toEqual({ tap: now, hold: null });
  });

  it("never queue on a host that does not know which questions the queue answers", () => {
    openHost(true, { questionQueued: false });
    expect(resolveActions("queue", "interrupt")).toEqual({ tap: "steer", hold: "interrupt" });
    expect(resolveActions("interrupt", "queue")).toEqual({ tap: "interrupt", hold: "steer" });
  });
});

const STEPS = [
  "answer",
  "tap",
  "hold",
  "to box",
  "send box",
  "cancel",
  "edit",
  "next turn",
] as const;

const addToBox = (text: string | undefined) => {
  if (text) write([box(), text].filter(Boolean).join("\n"));
};

function answerCard(host: Host, said: Map<string, string>, index: number): void {
  const question = cards(host)[index];
  if (!question || getAnswersInMessageBox().has(keyOf(question))) return;
  const words = `words ${said.size}-${index}-${host.received.length}`;
  said.set(question.id, words);
  say(question, words);
}

async function sendBox(press: SendPress): Promise<void> {
  const text = box();
  if (!text) return;
  useDraftStore.getState().clearDraftInput({ draftKey, lifecycle: "sent" });
  await sendToChat({ ...chat, text, attachments: [], press });
}

/** One thing he does, or the host. */
async function take(
  host: Host,
  said: Map<string, string>,
  name: (typeof STEPS)[number],
  index: number,
): Promise<void> {
  if (name === "answer") answerCard(host, said, index);
  if (name === "tap" || name === "hold") await send(host, name);
  if (name === "to box") addToBox(buildAnswerMessage(cards(host), answerOn, true)?.text);
  if (name === "send box") await sendBox(index === 0 ? "hold" : "tap");
  if (name === "cancel") host.takeBack(index);
  if (name === "edit") addToBox(host.takeBack(index));
  if (name === "next turn") host.nextTurn();
}

/** Every answer to this question the agent got. */
function linesReceived(host: Host, id: string): string[] {
  const text = host.received.map((message) => message.text).join("\n");
  return text.split("\n").filter((line) => line.startsWith(`${id} (`));
}

/** A card that holds an answer has none waiting in the queue or in the box. */
function expectNoSecondAnswer(host: Host): void {
  const elsewhere = [box(), ...host.queue.map(({ text }) => text)].join("\n");
  for (const question of cards(host)) {
    if (isQuestionAnswered(answerOn(question))) {
      expect(holdsAnswerLine(elsewhere, question), question.id).toBe(false);
    }
  }
}

describe("answers in the agent's queue", () => {
  it("are away from the cards while they wait, and back when he takes the message back", async () => {
    const host = openHost(true);
    say(host.questions[0]!, "bigger on the phone");
    expect(await send(host, "tap")).toBe("queued");
    expect(host.received).toEqual([]);
    expect(cards(host).map(({ id }) => id)).toEqual(["Q2", "Q3"]);

    host.takeBack(0);
    expect(cards(host).map(({ id }) => id)).toEqual(["Q1", "Q2", "Q3"]);
    expect(answerOn(host.questions[0]!)).toMatchObject({ pick: true, text: "bigger on the phone" });
  });

  it.each([
    ["are gone from a card whose line he changed in the message box", true, "blue?", false],
    ["come back to a card whose line he left alone", true, null, true],
    ["are gone from the card on a host that marks no questions", false, null, false],
  ])("%s", async (_case, questionQueued, changed, isBack) => {
    const host = openHost(true, { questionQueued });
    const [first] = host.questions;
    say(first!, "");
    // The host keeps a copy, as his other devices show it.
    host.questions[0] = { ...first!, answer: answerOn(first!)! };
    host.show();
    addToBox(
      changed ? `Q1 (Title Q1) ${changed}` : buildAnswerMessage([first!], answerOn, true)?.text,
    );
    await sendBox("tap");
    expect(host.queue).toHaveLength(1);
    await vi.waitFor(() => expect(isQuestionAnswered(host.questions[0]?.answer)).toBe(isBack));
    host.takeBack(0);
    expect(isQuestionAnswered(answerOn(host.questions[0]!))).toBe(isBack);
  });

  it("go out at once on a hold", async () => {
    const host = openHost(true);
    say(host.questions[0]!, "");
    expect(await send(host, "hold")).toBe("sent");
    expect(host.received).toEqual([
      { text: `Q1 (Title Q1) go with the agent's pick "plan Q1"`, behavior: "steer" },
    ]);
    expect(host.questions.map(({ id }) => id)).toEqual(["Q2", "Q3"]);
  });

  it("rule: whatever he does with cards, box and queue, the agent gets each answer once", async () => {
    const step = tuple(constantFrom(...STEPS), nat(2));
    await assertProperty(
      asyncProperty(array(step, { maxLength: 14 }), async (steps) => {
        const host = openHost(true);
        const said = new Map<string, string>();
        for (const [name, index] of steps) {
          await take(host, said, name, index);
          expectNoSecondAnswer(host);
        }
        // He sends all that is left, and the agent works through its queue.
        await take(host, said, "send box", 1);
        await take(host, said, "tap", 0);
        while (host.queue.length > 0) host.nextTurn();
        for (const [id, words] of said) {
          expect(linesReceived(host, id), id).toEqual([expect.stringContaining(words)]);
        }
      }),
      { numRuns: 200 },
    );
  });
});
