import AsyncStorage from "@react-native-async-storage/async-storage";
import {
  assert as assertProperty,
  asyncModelRun,
  asyncProperty,
  commands,
  constantFrom,
  integer,
  oneof,
  string,
  tuple,
  type AsyncCommand,
} from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentOpenQuestion, AgentQuestionAnswer } from "@getpaseo/protocol/messages";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { answerOnCard } from "./answer-message";
import { questionAnswerScopeKey, saveQuestionAnswer, useQuestionAnswerStore } from "./answer-store";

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

  readonly client = {
    setAgentQuestionAnswer: async (input: { questionId: string; answer: AgentQuestionAnswer }) => {
      if (!this.online) throw new Error("Transport not connected");
      this.keep(input.questionId, input.answer);
    },
  };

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
      pick: null,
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
        features: { questionAnswers: true },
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
