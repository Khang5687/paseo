import pino from "pino";
import { beforeEach, describe, expect, test } from "vitest";

import {
  OmpGatewayFailure,
  type OmpAuthGateway,
  type OmpGatewayResponse,
} from "./omp-auth-gateway.js";
import {
  DEFAULT_VOICE_CLEANUP_MODEL,
  MistralVoiceCleanup,
  VOICE_CLEANUP_PROMPT_CACHE_KEY,
  VOICE_CLEANUP_SYSTEM_PROMPT,
  type VoiceCleanupSettings,
} from "./voice-cleanup.js";
import { NO_VOICE_TERMS } from "../../speech/voice-terms.js";
import { VoiceTrace, type VoiceTraceRecord, type VoiceTraceStore } from "./voice-trace.js";

const AGENT = "754c01bc-1111-2222-3333-444455556666";

// Raw text and GLM's answer, from the 2026-12-23 bake-off test set.
const CORRECTION_RAW =
  "um so i want you to uh open the paseo repo and like check the the voice trace for agent john no wait for agent four two eight one and um tell me why the wake word didnt fire, actually i mean why it fired twice";
const CORRECTION_CLEAN =
  "Open the Paseo repo and check the voice trace for agent 4281 and tell me why the wake word fired twice.";
const VIETNAMESE_RAW = "ok em ơi uh check the deploy giúp anh nhé";
const VIETNAMESE_CLEAN = "Ok em ơi, check the deploy giúp anh nhé.";

class MemoryTraceStore implements VoiceTraceStore {
  readonly records: VoiceTraceRecord[] = [];
  append(record: VoiceTraceRecord): void {
    this.records.push(record);
  }
  audioEnabled(): boolean {
    return false;
  }
  saveTurnAudio(): string | null {
    return null;
  }
  only(event: string): VoiceTraceRecord {
    const matches = this.records.filter((record) => record.event === event);
    expect(matches).toHaveLength(1);
    return matches[0]!;
  }
}

interface FakeReply {
  content?: string;
  status?: number;
  /** The gateway's `error.message`, for a refused request. */
  refusal?: string;
  error?: Error;
}

class FakeGateway implements OmpAuthGateway {
  readonly requests: Array<Record<string, unknown>> = [];
  reply: (request: Record<string, unknown>) => FakeReply = () => ({ content: "" });
  closed = false;

  async request(body: Record<string, unknown>): Promise<OmpGatewayResponse> {
    this.requests.push(body);
    const reply = this.reply(body);
    if (reply.error) throw reply.error;
    return {
      status: reply.status ?? 200,
      body: reply.refusal
        ? { error: { message: reply.refusal, type: "upstream_error" } }
        : { choices: [{ message: { role: "assistant", content: reply.content } }] },
    };
  }

  async close(): Promise<void> {
    this.closed = true;
  }
}

let gateway: FakeGateway;
let store: MemoryTraceStore;
let trace: VoiceTrace;

beforeEach(() => {
  gateway = new FakeGateway();
  store = new MemoryTraceStore();
  trace = new VoiceTrace(store, () => AGENT);
});

function createCleanup(
  options: { settings?: Partial<VoiceCleanupSettings>; keyterms?: string[] } = {},
) {
  return new MistralVoiceCleanup({
    settings: () => ({
      enabled: true,
      model: "mistral-medium-2604",
      timeoutMs: 2000,
      ...options.settings,
    }),
    gateway,
    keyterms: () => options.keyterms ?? [],
    logger: pino({ level: "silent" }),
  });
}

function answer(reply: FakeReply): void {
  gateway.reply = () => reply;
}

describe("MistralVoiceCleanup", () => {
  test("sends the cleaned words through OMP's subscription model and traces both versions", async () => {
    answer({ content: CORRECTION_CLEAN });
    const cleanup = createCleanup({ keyterms: ["Paseo", "Omen"] });

    const text = await cleanup.clean({
      text: CORRECTION_RAW,
      context: { chatTitle: "Paseo hands-free", workspaceName: "paseo" },
      trace,
    });

    expect(text).toBe(CORRECTION_CLEAN);
    expect(store.only("cleanup.done")).toMatchObject({
      model: "mistral-medium-2604",
      rawText: CORRECTION_RAW,
      cleanText: CORRECTION_CLEAN,
    });
    const [request] = gateway.requests;
    expect(request).toMatchObject({
      model: "mistral-subscription/mistral-medium-2604",
      temperature: 0,
      prompt_cache_key: VOICE_CLEANUP_PROMPT_CACHE_KEY,
      reasoning_effort: "none",
    });
    expect(request?.messages).toEqual([
      { role: "system", content: VOICE_CLEANUP_SYSTEM_PROMPT },
      {
        role: "user",
        content: expect.stringContaining("VOCABULARY: paseo, Paseo hands-free, Omen\n"),
      },
    ]);
    expect(request?.messages).toEqual([
      expect.anything(),
      {
        role: "user",
        content: expect.stringContaining(
          `<<<RAW_TRANSCRIPTION\n${CORRECTION_RAW}\nRAW_TRANSCRIPTION`,
        ),
      },
    ]);
  });

  test("uses the new GLM default without a reasoning override", async () => {
    answer({ content: "Yes." });

    await createCleanup({ settings: { model: DEFAULT_VOICE_CLEANUP_MODEL } }).clean({
      text: "yes",
      context: {},
      trace,
    });

    expect(gateway.requests[0]).toMatchObject({ model: "mistral-subscription/zai-glm-5-3" });
    expect(gateway.requests[0]).not.toHaveProperty("reasoning_effort");
  });

  test("passes a provider-qualified custom model through and qualifies a legacy one", async () => {
    answer({ content: "Yes." });

    await createCleanup({ settings: { model: "mistral-small-latest" } }).clean({
      text: "yes",
      context: {},
      trace,
    });
    await createCleanup({ settings: { model: "other-provider/custom-model" } }).clean({
      text: "yes",
      context: {},
      trace,
    });

    expect(gateway.requests[0]?.model).toBe("mistral-subscription/mistral-small-latest");
    expect(gateway.requests[0]).toHaveProperty("reasoning_effort", "none");
    expect(gateway.requests[1]?.model).toBe("other-provider/custom-model");
    expect(gateway.requests[1]).not.toHaveProperty("reasoning_effort");
  });

  test("keeps mixed Vietnamese and leaves out an empty vocabulary", async () => {
    answer({ content: VIETNAMESE_CLEAN });

    const text = await createCleanup().clean({ text: VIETNAMESE_RAW, context: {}, trace });

    expect(text).toBe(VIETNAMESE_CLEAN);
    expect(gateway.requests[0]?.messages).toEqual([
      expect.anything(),
      { role: "user", content: expect.not.stringContaining("VOCABULARY") },
    ]);
  });

  test("sends no reasoning field to a model that does not think", async () => {
    answer({ content: "Yes." });

    await createCleanup({ settings: { model: "ministral-8b-2512" } }).clean({
      text: "yes",
      context: {},
      trace,
    });

    expect(gateway.requests[0]).not.toHaveProperty("reasoning_effort");
  });

  test("filler only comes back empty", async () => {
    answer({ content: "EMPTY" });

    const text = await createCleanup().clean({ text: "um uh so yeah", context: {}, trace });

    expect(text).toBe("");
    expect(store.only("cleanup.done")).toMatchObject({ cleanText: "" });
  });

  test("a timeout sends the raw words", async () => {
    answer({ error: new OmpGatewayFailure("timeout after 100 ms") });

    const text = await createCleanup({ settings: { timeoutMs: 100 } }).clean({
      text: CORRECTION_RAW,
      context: {},
      trace,
    });

    expect(text).toBe(CORRECTION_RAW);
    expect(store.only("cleanup.failed")).toMatchObject({
      reason: "timeout after 100 ms",
      rawText: CORRECTION_RAW,
    });
  });

  test("an error reply sends the raw words", async () => {
    answer({ status: 401 });

    const text = await createCleanup().clean({ text: VIETNAMESE_RAW, context: {}, trace });

    expect(text).toBe(VIETNAMESE_RAW);
    expect(store.only("cleanup.failed")).toMatchObject({ reason: "http 401" });
  });

  test("the trace names the provider's own reason, which the gateway hides behind 502", async () => {
    answer({ status: 502, refusal: "402 Please resolve your last payment failure" });

    const text = await createCleanup().clean({ text: VIETNAMESE_RAW, context: {}, trace });

    expect(text).toBe(VIETNAMESE_RAW);
    expect(store.only("cleanup.failed")).toMatchObject({
      reason: "http 502: 402 Please resolve your last payment failure",
    });
  });

  test("an OMP route failure sends the raw words", async () => {
    answer({ error: new OmpGatewayFailure("gateway exited") });

    const text = await createCleanup().clean({ text: VIETNAMESE_RAW, context: {}, trace });

    expect(text).toBe(VIETNAMESE_RAW);
    expect(store.only("cleanup.failed")).toMatchObject({ reason: "gateway exited" });
  });

  test.each([
    {
      name: "an answer instead of a cleanup",
      raw: "what time is it",
      reply: "I can't check the time, but your system clock shows it in the corner of the screen.",
      reason: "guard: 83 chars from 15",
    },
    {
      name: "markdown",
      raw: "list the failing tests",
      reply: "- List the failing tests.",
      reason: "guard: markdown added",
    },
    {
      name: "EMPTY for a real message",
      raw: CORRECTION_RAW,
      reply: "EMPTY",
      reason: "guard: EMPTY for 46 words",
    },
  ])("a guard keeps the raw words: $name", async ({ raw, reply, reason }) => {
    answer({ content: reply });

    const text = await createCleanup().clean({ text: raw, context: {}, trace });

    expect(text).toBe(raw);
    expect(store.only("cleanup.failed")).toMatchObject({ reason, rawText: raw });
  });

  test("off: no call, raw words", async () => {
    const cleanup = createCleanup({ settings: { enabled: false } });

    const text = await cleanup.clean({ text: CORRECTION_RAW, context: {}, trace });

    expect(text).toBe(CORRECTION_RAW);
    expect(gateway.requests).toHaveLength(0);
    expect(store.only("cleanup.skipped")).toMatchObject({ reason: "off" });
    expect(cleanup.budgetMs()).toBe(0);
  });

  test("an enabled cleanup reserves its timeout even when the route later fails", async () => {
    answer({ error: new OmpGatewayFailure("gateway exited") });
    const cleanup = createCleanup();

    expect(cleanup.budgetMs()).toBe(2000);
    expect(await cleanup.clean({ text: VIETNAMESE_RAW, context: {}, trace })).toBe(VIETNAMESE_RAW);
  });
});

describe("MistralVoiceCleanup with word files", () => {
  const terms = {
    ...NO_VOICE_TERMS,
    terms: [
      { word: "Quốc", heard: ["walt"] },
      { word: "Pepetools", heard: ["peppy"] },
    ],
    blocked: new Set(["omen"]),
  };

  async function userPrompt(text: string): Promise<string> {
    answer({ content: text });
    await createCleanup({ keyterms: ["Paseo", "Omen"] }).clean({
      text,
      context: { workspaceName: "paseo", terms },
      trace,
    });
    const messages = gateway.requests.at(-1)?.messages as Array<{ content: string }>;
    return messages[1]!.content;
  }

  test("spells the chat's words and lists only the pairs heard in this transcript", async () => {
    const prompt = await userPrompt("send it to peppy");

    expect(prompt).toContain("VOCABULARY: paseo, over, Quốc, Pepetools\n");
    expect(prompt).toContain(
      "MISHEARD (replace only when the sentence clearly means the right word): peppy -> Pepetools\n",
    );
    expect(prompt).not.toContain("walt");
  });

  test("no MISHEARD block when no heard form is in the transcript", async () => {
    expect(await userPrompt("send it to the shop")).not.toContain("MISHEARD");
  });
});
