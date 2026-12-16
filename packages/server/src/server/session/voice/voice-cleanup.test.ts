import pino from "pino";
import { afterEach, beforeEach, describe, expect, test } from "vitest";

import {
  startFakeMistralServer,
  type FakeMistralReply,
  type FakeMistralServer,
} from "../../../test-utils/fake-mistral-server.js";
import {
  MistralVoiceCleanup,
  VOICE_CLEANUP_PROMPT_CACHE_KEY,
  VOICE_CLEANUP_SYSTEM_PROMPT,
  type VoiceCleanupSettings,
} from "./voice-cleanup.js";
import { VoiceTrace, type VoiceTraceRecord, type VoiceTraceStore } from "./voice-trace.js";

const AGENT = "754c01bc-1111-2222-3333-444455556666";

// Raw text and mistral-medium-2604's answer, from the 2026-12-16 bake-off test set.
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

let server: FakeMistralServer;
let store: MemoryTraceStore;
let trace: VoiceTrace;

beforeEach(async () => {
  server = await startFakeMistralServer();
  store = new MemoryTraceStore();
  trace = new VoiceTrace(store, () => AGENT);
});

afterEach(async () => {
  await server.close();
});

function createCleanup(
  options: { settings?: Partial<VoiceCleanupSettings>; apiKey?: string; keyterms?: string[] } = {},
) {
  return new MistralVoiceCleanup({
    settings: () => ({
      enabled: true,
      model: "mistral-medium-2604",
      timeoutMs: 2000,
      ...options.settings,
    }),
    apiKey: () => ("apiKey" in options ? options.apiKey : "test-key"),
    keyterms: () => options.keyterms ?? [],
    baseUrl: server.baseUrl,
    logger: pino({ level: "silent" }),
  });
}

function answer(reply: FakeMistralReply): void {
  server.reply = () => reply;
}

describe("MistralVoiceCleanup", () => {
  test("sends the cleaned words and traces both versions", async () => {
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
    const [request] = server.requests;
    expect(request?.authorization).toBe("Bearer test-key");
    expect(request?.body).toMatchObject({
      model: "mistral-medium-2604",
      temperature: 0,
      prompt_cache_key: VOICE_CLEANUP_PROMPT_CACHE_KEY,
      reasoning_effort: "none",
    });
    expect(request?.body.messages[0]).toEqual({
      role: "system",
      content: VOICE_CLEANUP_SYSTEM_PROMPT,
    });
    // The chat's names go as a spelling list; the workspace name "paseo" repeats "Paseo".
    expect(request?.body.messages[1]?.content).toContain(
      "VOCABULARY: paseo, Paseo hands-free, Omen\n",
    );
    expect(request?.body.messages[1]?.content).toContain(
      `<<<RAW_TRANSCRIPTION\n${CORRECTION_RAW}\nRAW_TRANSCRIPTION`,
    );
  });

  test("keeps mixed Vietnamese and leaves out an empty vocabulary", async () => {
    answer({ content: VIETNAMESE_CLEAN });

    const text = await createCleanup().clean({ text: VIETNAMESE_RAW, context: {}, trace });

    expect(text).toBe(VIETNAMESE_CLEAN);
    expect(server.requests[0]?.body.messages[1]?.content).not.toContain("VOCABULARY");
  });

  test("sends no reasoning field to a model that does not think", async () => {
    answer({ content: "Yes." });

    await createCleanup({ settings: { model: "ministral-8b-2512" } }).clean({
      text: "yes",
      context: {},
      trace,
    });

    expect(server.requests[0]?.body).not.toHaveProperty("reasoning_effort");
  });

  test("filler only comes back empty", async () => {
    answer({ content: "EMPTY" });

    const text = await createCleanup().clean({ text: "um uh so yeah", context: {}, trace });

    expect(text).toBe("");
    expect(store.only("cleanup.done")).toMatchObject({ cleanText: "" });
  });

  test("a timeout sends the raw words", async () => {
    answer({ content: CORRECTION_CLEAN, delayMs: 1000 });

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
    expect(server.requests).toHaveLength(0);
    expect(store.only("cleanup.skipped")).toMatchObject({ reason: "off" });
    expect(cleanup.budgetMs()).toBe(0);
  });

  test("no key: no call, raw words", async () => {
    const cleanup = createCleanup({ apiKey: undefined });

    const text = await cleanup.clean({ text: CORRECTION_RAW, context: {}, trace });

    expect(text).toBe(CORRECTION_RAW);
    expect(server.requests).toHaveLength(0);
    expect(store.only("cleanup.skipped")).toMatchObject({ reason: "no key" });
    expect(cleanup.budgetMs()).toBe(0);
  });
});
