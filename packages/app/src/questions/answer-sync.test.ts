import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  array,
  assert as assertProperty,
  asyncModelRun,
  asyncProperty,
  boolean,
  commands,
  constantFrom,
  integer,
  oneof,
  option,
  string,
  tuple,
  type AsyncCommand,
} from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentOpenQuestion, AgentQuestionAnswer } from "@getpaseo/protocol/messages";
import { answersThisWording } from "@getpaseo/protocol/question-version";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { answerOnCard, buildAnswerMessage } from "./answer-message";
import { questionAnswerScopeKey, saveQuestionAnswer, useQuestionAnswerStore } from "./answer-store";
import { hostReadsGoWithPick } from "./host-reads-go-with-pick";
import { sendQuestionAnswers } from "./send-answers";

const serverId = "sync-host";
const agentId = "sync-agent";
const STORAGE_KEY = "paseo-question-answers";

// The connection only: the answers, their store on disk and the session store are the real ones.
const runtime = vi.hoisted(() => ({
  snapshot: null as unknown,
  listeners: new Set<() => void>(),
}));
vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: () => ({
    getSnapshot: () => runtime.snapshot,
    getClient: () => (runtime.snapshot as { client: unknown } | null)?.client ?? null,
    subscribe: () => () => {},
    subscribeAll: (listener: () => void) => {
      runtime.listeners.add(listener);
      return () => runtime.listeners.delete(listener);
    },
  }),
}));

/** The host: it keeps the newest answer of each question and hands them to a returning app. */
class Host {
  readonly answers = new Map<string, AgentQuestionAnswer>();
  online = false;
  epoch = 0;
  /** How long an answer takes to get here. */
  delay = 0;
  /** From before versions: takes any answer, and hands it back without its version. */
  knowsVersions = true;
  /** `features.questionGoWithPick`; a host without it gets the pick after "yes:". */
  readsGoWithPick = true;
  /** The last message that arrived. */
  received = "";
  /** How often the agent asked Q1 with new words. */
  asked = 0;
  /** What the host held for Q1 when a message arrived. */
  heldAtMessage: string | undefined;

  readonly client = {
    isConnected: true,
    getLastServerInfoMessage: () => null,
    setAgentQuestionAnswer: async (input: { questionId: string; answer: AgentQuestionAnswer }) => {
      if (!this.online) throw new Error("Transport not connected");
      if (this.delay > 0) await new Promise((resolve) => setTimeout(resolve, this.delay));
      const { questionVersion: _version, ...unversioned } = input.answer;
      if (!this.knowsVersions) this.keep(input.questionId, unversioned);
      else if (this.asks(input.questionId, input.answer)) this.keep(input.questionId, input.answer);
    },
    // The message asks back, so Q1 stays open; like the host, drop the answer it carried.
    sendAgentMessage: async (_agentId: string, message: string) => {
      await new Promise((resolve) => setTimeout(resolve, 200));
      this.received = message;
      const held = this.answers.get("Q1");
      this.heldAtMessage = held?.text;
      if (!held?.text || !message.endsWith(held.text)) return;
      this.keep("Q1", { pick: false, text: "", updatedAt: held.updatedAt + 1 });
    },
  };

  asks(questionId: string, answer: AgentQuestionAnswer) {
    const question = this.questions().find(({ id }) => id === questionId);
    return question !== undefined && answersThisWording(question, answer);
  }

  /** The agent asks Q1 with a new pick: the host drops the answer to the old one. */
  askAgain() {
    this.asked += 1;
    this.answers.delete("Q1");
    if (this.online) this.sendAgent();
  }

  keep(questionId: string, answer: AgentQuestionAnswer) {
    const kept = this.answers.get(questionId);
    if (kept && kept.updatedAt >= answer.updatedAt) return;
    this.answers.set(questionId, answer);
    if (this.online) this.sendAgent();
  }

  questions(): AgentOpenQuestion[] {
    return ["Q1", "Q2"].map((label) => ({
      id: label,
      label,
      title: `Title ${label}`,
      body: "",
      pick: label === "Q1" ? `plan ${this.asked}` : null,
      askedAt: "2026-11-28T00:00:00Z",
      answer: this.answers.get(label),
    }));
  }

  sendAgent() {
    const agent = { id: agentId, serverId, openQuestions: this.questions() } as unknown as Agent;
    useSessionStore.getState().setAgents(serverId, new Map([[agentId, agent]]));
  }

  /** The app sees the connection change; its chats arrive after it is back. */
  setConnection(online: boolean) {
    this.online = online;
    if (online) this.epoch += 1;
    runtime.snapshot = {
      connectionStatus: online ? "online" : "offline",
      connectionEpoch: this.epoch,
      client: online ? this.client : null,
      hasEverLoadedAgentDirectory: online || this.epoch > 0,
    };
    if (online) {
      const sessions = useSessionStore.getState();
      if (!sessions.sessions[serverId]) sessions.initializeSession(serverId, null);
      sessions.updateSessionServerInfo(serverId, {
        serverId,
        hostname: null,
        version: null,
        features: { questionAnswers: true, questionGoWithPick: this.readsGoWithPick },
      });
      this.sendAgent();
    }
    for (const listener of runtime.listeners) listener();
  }
}

async function openApp(host: Host, saved: string | null) {
  runtime.snapshot = null;
  host.online = false;
  // A send that waited dies with the closed app: here it runs out with no host to reach.
  await vi.advanceTimersByTimeAsync(1_000);
  useSessionStore.getState().clearSession(serverId);
  useQuestionAnswerStore.setState({ answers: {}, typing: {}, focusedCard: null });
  await AsyncStorage.clear();
  if (saved) await AsyncStorage.setItem(STORAGE_KEY, saved);
  await useQuestionAnswerStore.persist.rehydrate();
}

const typed = (questionId: string, text: string) =>
  saveQuestionAnswer({ serverId, agentId, questionId, answer: { pick: false, text } });

const shownHere = (question: AgentOpenQuestion) =>
  answerOnCard(
    question,
    useQuestionAnswerStore.getState().answers[questionAnswerScopeKey(serverId, agentId)]?.[
      question.id
    ],
    false,
  )?.text;

const takePick = () =>
  saveQuestionAnswer({ serverId, agentId, questionId: "Q1", answer: { pick: true, text: "" } });

/** What Send would write for Q1 now, on the card as this device shows it. */
function messageForQ1(host: Host) {
  const local =
    useQuestionAnswerStore.getState().answers[questionAnswerScopeKey(serverId, agentId)]?.Q1;
  return (
    buildAnswerMessage(
      [host.questions()[0]],
      (question) => answerOnCard(question, local, false),
      hostReadsGoWithPick(serverId),
    )?.text ?? null
  );
}

/** Types each text, pausing after it, taps Send, and maybe types again while the message goes. */
async function typeAndSend(input: {
  typed: readonly (readonly [text: string, pause: number])[];
  delay: number;
  during: readonly [text: string, after: number] | null;
}) {
  const host = new Host();
  await openApp(host, null);
  host.setConnection(true);
  host.delay = input.delay;
  for (const [text, pause] of input.typed) {
    typed("Q1", text);
    await vi.advanceTimersByTimeAsync(pause);
  }
  const sending = sendQuestionAnswers({
    serverId,
    agentId,
    questions: host.questions(),
    answerFor: (question) =>
      useQuestionAnswerStore.getState().answers[questionAnswerScopeKey(serverId, agentId)]?.[
        question.id
      ],
    activeTurnBehavior: "steer",
  });
  if (input.during) {
    await vi.advanceTimersByTimeAsync(input.during[1]);
    typed("Q1", input.during[0]);
  }
  await vi.advanceTimersByTimeAsync(5_000);
  expect(await sending).toBe("sent");
  return host;
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-12-20T00:00:00Z") });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("answers given while the host is away", () => {
  it("reach the host once it is back, also after the app was closed in between", async () => {
    const host = new Host();
    await openApp(host, null);
    host.setConnection(true);
    typed("Q1", "first");
    await vi.advanceTimersByTimeAsync(1_000);
    host.setConnection(false);
    await vi.advanceTimersByTimeAsync(1_000);
    typed("Q1", "written on the train");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(host.answers.get("Q1")?.text).toBe("first");

    await openApp(host, await AsyncStorage.getItem(STORAGE_KEY));
    host.setConnection(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(host.answers.get("Q1")?.text).toBe("written on the train");
  });
});

describe("Go with pick", () => {
  it.each([
    [true, `Q1 (Title Q1) go with the agent's pick "plan 0"`],
    [false, `Q1 (Title Q1) yes: the agent's pick "plan 0"`],
  ])("sends a host the line it takes (reads go with: %s)", async (readsGoWithPick, line) => {
    const host = new Host();
    host.readsGoWithPick = readsGoWithPick;
    await openApp(host, null);
    host.setConnection(true);
    takePick();
    const sending = sendQuestionAnswers({
      serverId,
      agentId,
      questions: host.questions(),
      answerFor: (question) =>
        useQuestionAnswerStore.getState().answers[questionAnswerScopeKey(serverId, agentId)]?.[
          question.id
        ],
      activeTurnBehavior: "steer",
    });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await sending).toBe("sent");
    expect(host.received).toBe(line);
  });
});

describe("Send right after typing", () => {
  it("does not bring back the words he replaced", async () => {
    const host = await typeAndSend({
      typed: [
        ["round chips first", 1_000],
        ["why not the chips?", 50],
      ],
      delay: 30,
      during: null,
    });
    expect(host.heldAtMessage).toBe("why not the chips?");
    expect(shownHere(host.questions()[0])).toBe("");
  });

  it("rule: a card shows only words he typed after Send, never the sent or replaced ones", async () => {
    const words = oneof(
      constantFrom("why not the chips?", "Đổi màu nhé?", "🙂?"),
      integer({ min: 0, max: 99 }).map((n) => `why ${n}?`),
    );
    const pause = integer({ min: 1, max: 900 });
    await assertProperty(
      asyncProperty(
        array(tuple(words, pause), { minLength: 1, maxLength: 4 }),
        integer({ min: 0, max: 600 }),
        // Other words than the sent ones: the same again is what he already said.
        option(tuple(words, pause).map(([text, after]) => [`and ${text}`, after] as const)),
        async (steps, delay, during) => {
          const host = await typeAndSend({ typed: steps, delay, during });
          // Words typed before the message got there can have replaced the sent ones on the host.
          if (!during) expect(host.heldAtMessage).toBe(steps.at(-1)?.[0]);
          expect(shownHere(host.questions()[0]) ?? "").toBe(during ? during[0] : "");
          expect(host.answers.get("Q1")?.text).toBe(during ? during[0] : "");
        },
      ),
    );
  });
});

describe("a pick taken while the host was away, on a question asked anew meanwhile", () => {
  it.each([true, false])("is not sent (host knows versions: %s)", async (knowsVersions) => {
    const host = new Host();
    host.knowsVersions = knowsVersions;
    await openApp(host, null);
    host.setConnection(true);
    host.setConnection(false);
    takePick();
    await vi.advanceTimersByTimeAsync(1_000);
    host.askAgain();
    host.setConnection(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(messageForQ1(host)).toBeNull();
  });

  it("does not reach an old host, which would show it on every other device", async () => {
    const host = new Host();
    host.knowsVersions = false;
    await openApp(host, null);
    host.setConnection(true);
    takePick();
    host.askAgain();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(host.answers.get("Q1")).toBeUndefined();
  });
});

it("rule: a pick goes only to the question he read, also when its host is old or was away", async () => {
  const step = tuple(
    constantFrom("pick", "pick", "askAgain", "lose", "return", "closeApp"),
    integer({ min: 1, max: 900 }),
  );
  await assertProperty(
    asyncProperty(array(step, { maxLength: 12 }), boolean(), async (steps, knowsVersions) => {
      const host = new Host();
      host.knowsVersions = knowsVersions;
      await openApp(host, null);
      host.setConnection(true);
      // The wording his screen shows, null before the app has its chats; and the one he answered.
      let onScreen: number | null = host.asked;
      let answered: number | null = null;
      for (const [kind, wait] of steps) {
        if (kind === "pick" && onScreen !== null) {
          takePick();
          answered = onScreen;
        } else if (kind === "askAgain") {
          host.askAgain();
        } else if (kind === "lose" && host.online) {
          host.setConnection(false);
        } else if (kind === "return" && !host.online) {
          host.setConnection(true);
        } else if (kind === "closeApp") {
          await openApp(host, await AsyncStorage.getItem(STORAGE_KEY));
          onScreen = null;
        }
        if (host.online) onScreen = host.asked;
        await vi.advanceTimersByTimeAsync(wait);
      }
      if (!host.online) host.setConnection(true);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(messageForQ1(host)).toBe(
        answered === host.asked
          ? `Q1 (Title Q1) go with the agent's pick "plan ${answered}"`
          : null,
      );
    }),
  );
});

it("rule: the last answer he gave, on any device, ends up on the host and on this device", async () => {
  interface Given {
    /** This device showed the questions since the app opened. */
    loaded: boolean;
    last: Record<string, string>;
  }
  class Step implements AsyncCommand<Given, Host> {
    constructor(
      readonly kind: "answer" | "answerElsewhere" | "lose" | "return" | "closeApp",
      readonly questionId: string,
      readonly text: string,
      readonly wait: number,
    ) {}
    check(given: Given) {
      return this.kind !== "answer" || given.loaded;
    }
    async run(given: Given, host: Host) {
      const { kind, questionId, text } = this;
      if (kind === "answer") {
        typed(questionId, text);
        given.last[questionId] = text;
      } else if (kind === "answerElsewhere") {
        host.keep(questionId, { pick: false, text, updatedAt: Date.now() });
        given.last[questionId] = text;
      } else if (kind === "lose" && host.online) {
        host.setConnection(false);
      } else if (kind === "return" && !host.online) {
        host.setConnection(true);
        given.loaded = true;
      } else if (kind === "closeApp") {
        await openApp(host, await AsyncStorage.getItem(STORAGE_KEY));
        given.loaded = false;
      }
      await vi.advanceTimersByTimeAsync(this.wait);
    }
    toString() {
      return `${this.kind} ${this.questionId} ${JSON.stringify(this.text)}, then ${this.wait} ms`;
    }
  }
  const step = tuple(
    constantFrom("answer", "answer", "answerElsewhere", "lose", "return", "closeApp"),
    constantFrom("Q1", "Q2"),
    oneof(
      constantFrom("dark blue", "Đổi màu nhé", "🙂", "Q2 no", "two\nlines"),
      string().map((text) => `o${text}`),
    ),
    // Around the pause after typing, and long enough for it.
    integer({ min: 1, max: 900 }),
  ).map((parts) => new Step(...parts));

  await assertProperty(
    asyncProperty(commands([step], { maxCommands: 16 }), async (steps) => {
      const host = new Host();
      const given: Given = { loaded: true, last: {} };
      await openApp(host, null);
      host.setConnection(true);
      await asyncModelRun(() => ({ model: given, real: host }), steps);
      // However it went, the host is there in the end.
      if (!host.online) host.setConnection(true);
      await vi.advanceTimersByTimeAsync(1_000);
      for (const question of host.questions()) {
        expect(question.answer?.text).toBe(given.last[question.id]);
        expect(shownHere(question)).toBe(given.last[question.id]);
      }
    }),
  );
});
