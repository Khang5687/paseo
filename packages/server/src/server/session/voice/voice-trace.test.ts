import { mkdir, readFile, readdir, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { createTempDir, removeTempDir } from "../../../test-utils/temp-dir.js";

import {
  FileVoiceTraceStore,
  resolveVoiceTraceDir,
  voiceTraceDay,
  type VoiceTraceRecord,
} from "./voice-trace.js";
import { readVoiceTrace, summarizeVoiceTurns, VoiceTraceReadError } from "./voice-trace-read.js";

const AGENT = "754c01bc-1111-2222-3333-444455556666";
const DAY_MS = 24 * 60 * 60 * 1000;

let dir: string;

beforeEach(async () => {
  dir = await createTempDir("voice-trace-test-", { cleanup: "manual" });
});

afterEach(async () => {
  await removeTempDir(dir);
});

function createStore(options: { audio?: boolean; now?: number; audioCapBytes?: number } = {}) {
  return new FileVoiceTraceStore({
    dir,
    audioEnabled: () => options.audio !== false,
    logger: pino({ level: "silent" }),
    now: () => options.now ?? Date.now(),
    audioCapBytes: options.audioCapBytes,
  });
}

function record(at: Date, event: string, fields: Partial<VoiceTraceRecord> = {}): VoiceTraceRecord {
  return { at: at.toISOString(), agentId: AGENT, event, ...fields };
}

describe("voice trace folder", () => {
  test("PASEO_VOICE_TRACE_DIR wins, then XDG_STATE_HOME", () => {
    expect(resolveVoiceTraceDir({ PASEO_VOICE_TRACE_DIR: "/tmp/trace" })).toBe("/tmp/trace");
    expect(resolveVoiceTraceDir({ XDG_STATE_HOME: "/state" })).toBe("/state/paseo/voice-trace");
  });
});

describe("FileVoiceTraceStore", () => {
  test("writes one JSON line per event in the agent's file for the day", async () => {
    const store = createStore();
    const at = new Date();
    store.append(record(at, "vad.speech_start", { turn: "aaaa1111", pauseMs: 300 }));
    store.append(record(at, "stt.final", { turn: "aaaa1111", text: "hello" }));
    await store.flush();

    const lines = (await readFile(join(dir, voiceTraceDay(at), `${AGENT}.jsonl`), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(lines).toEqual([
      expect.objectContaining({ event: "vad.speech_start", turn: "aaaa1111", pauseMs: 300 }),
      expect.objectContaining({ event: "stt.final", text: "hello" }),
    ]);
  });

  test("saves a turn's audio as a playable 16-bit mono WAV and returns its path", async () => {
    const store = createStore();
    const pcm16 = [Buffer.alloc(320, 1), Buffer.alloc(160, 2)];
    const path = store.saveTurnAudio({
      agentId: AGENT,
      turn: "aaaa1111",
      at: new Date(),
      pcm16,
      sampleRate: 16000,
    });
    await store.flush();

    expect(path).toMatch(
      new RegExp(`^${voiceTraceDay(new Date())}/${AGENT}-audio/.*-aaaa1111\\.wav$`),
    );
    const wav = await readFile(join(dir, path ?? ""));
    expect(wav.toString("ascii", 0, 4)).toBe("RIFF");
    expect(wav.toString("ascii", 8, 12)).toBe("WAVE");
    expect(wav.readUInt16LE(22)).toBe(1); // mono
    expect(wav.readUInt32LE(24)).toBe(16000);
    expect(wav.readUInt16LE(34)).toBe(16);
    expect(wav.readUInt32LE(40)).toBe(480);
    expect(wav.subarray(44)).toEqual(Buffer.concat(pcm16));
  });

  test("keeps no audio when turn audio is off", async () => {
    const store = createStore({ audio: false });
    const path = store.saveTurnAudio({
      agentId: AGENT,
      turn: "aaaa1111",
      at: new Date(),
      pcm16: [Buffer.alloc(320)],
      sampleRate: 16000,
    });
    await store.flush();
    expect(path).toBeNull();
    expect(await readdir(dir)).toEqual([]);
  });

  test("deletes days past 14 and, over the audio cap, the oldest clips first", async () => {
    const now = Date.now();
    const oldDay = voiceTraceDay(new Date(now - 15 * DAY_MS));
    const keptDay = voiceTraceDay(new Date(now - 13 * DAY_MS));
    await mkdir(join(dir, oldDay), { recursive: true });
    await writeFile(join(dir, oldDay, `${AGENT}.jsonl`), "{}\n");
    const audioDir = join(dir, keptDay, `${AGENT}-audio`);
    await mkdir(audioDir, { recursive: true });
    for (const [index, name] of ["a.wav", "b.wav", "c.wav"].entries()) {
      await writeFile(join(audioDir, name), Buffer.alloc(100));
      const mtime = new Date(now - (10 - index) * 60_000);
      await utimes(join(audioDir, name), mtime, mtime);
    }

    await createStore({ now, audioCapBytes: 250 }).prune();

    expect(await readdir(dir)).toEqual([keptDay]);
    expect((await readdir(audioDir)).sort()).toEqual(["b.wav", "c.wav"]);
  });
});

describe("reading the trace", () => {
  test("finds the agent by the start of its id and keeps events since the given time", async () => {
    const store = createStore();
    const now = Date.now();
    store.append(record(new Date(now - 2 * 60 * 60 * 1000), "voice.on"));
    store.append(record(new Date(now - 60_000), "vad.speech_start", { turn: "aaaa1111" }));
    await store.flush();

    const trace = await readVoiceTrace({
      dir,
      agentId: "754c01bc",
      since: new Date(now - 60 * 60 * 1000),
    });
    expect(trace.agentId).toBe(AGENT);
    expect(trace.records.map((entry) => entry.event)).toEqual(["vad.speech_start"]);
  });

  test("an id start that matches two agents is refused", async () => {
    const store = createStore();
    store.append(record(new Date(), "voice.on"));
    store.append({ ...record(new Date(), "voice.on"), agentId: "754c01bc-other" });
    await store.flush();

    await expect(
      readVoiceTrace({ dir, agentId: "754c", since: new Date(Date.now() - DAY_MS) }),
    ).rejects.toMatchObject({ code: "AMBIGUOUS_AGENT" } satisfies Partial<VoiceTraceReadError>);
  });

  test("sums each turn: timing, words, the beep and where the words went", () => {
    const t = (seconds: number) => new Date(Date.UTC(2026, 11, 10, 14, 0, seconds));
    const turns = summarizeVoiceTurns([
      record(t(0), "voice.on"),
      record(t(1), "vad.speech_start", { turn: "aaaa1111", pauseMs: null }),
      record(t(4), "vad.speech_stop", { turn: "aaaa1111", speechMs: 3000 }),
      record(t(5), "stt.final", {
        turn: "aaaa1111",
        text: "So the thing is",
        waitMs: 1200,
        audio: "x.wav",
      }),
      record(t(5), "turn.route", { turn: "aaaa1111", to: "chat" }),
      record(t(5), "gate.hold", { turn: "aaaa1111" }),
      record(t(5), "beep.sent", { turn: "aaaa1111", audioId: "b1" }),
      record(t(6), "vad.speech_start", { turn: "bbbb2222", pauseMs: 600 }),
      record(t(6), "beep.unplayed", { turn: "aaaa1111", reason: "speech detected" }),
      record(t(8), "vad.speech_stop", { turn: "bbbb2222", speechMs: 2000 }),
      record(t(9), "stt.final", { turn: "bbbb2222", text: "we ship it", waitMs: 900 }),
      record(t(9), "turn.route", { turn: "bbbb2222", to: "chat" }),
      record(t(9), "gate.join", { turn: "bbbb2222" }),
      record(t(9), "gate.hold", { turn: "bbbb2222" }),
      record(t(9), "beep.sent", { turn: "bbbb2222", audioId: "b2" }),
      record(t(9), "beep.played", { turn: "bbbb2222", audioId: "b2" }),
      record(t(10), "gate.send", { turn: "bbbb2222", why: "hold ended" }),
      record(t(10), "agent.send", { turn: "bbbb2222", text: "So the thing is we ship it" }),
    ]);

    expect(turns).toEqual([
      {
        turn: "aaaa1111",
        at: t(1).toISOString(),
        speechMs: 3000,
        pauseMs: null,
        sttWaitMs: 1200,
        text: "So the thing is",
        beep: "sent, no ack",
        outcome: "chat → beep+hold",
        audio: "x.wav",
      },
      {
        turn: "bbbb2222",
        at: t(6).toISOString(),
        speechMs: 2000,
        pauseMs: 600,
        sttWaitMs: 900,
        text: "we ship it",
        beep: "played",
        outcome: "chat → joined held → beep+hold → send: hold ended → sent",
        audio: null,
      },
    ]);
  });
});
