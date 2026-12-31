import { EventEmitter } from "node:events";
import type pino from "pino";
import { describe, expect, test, vi } from "vitest";

import type {
  SpeechToTextProvider,
  StreamingTranscriptionEvent,
  StreamingTranscriptionSession,
} from "../../speech-provider.js";
import { CLOUD_STT_RETRY_AFTER_MS, CloudWithLocalFallbackStt } from "./fallback-stt.js";
import { ElevenLabsSttError } from "../elevenlabs/realtime-stt.js";

/** A session that records what it is given and emits only what the test tells it to. */
class FakeSession extends EventEmitter implements StreamingTranscriptionSession {
  readonly appended: Buffer[] = [];
  commits = 0;
  closed = false;
  private segment = 0;

  constructor(
    private readonly name: string,
    readonly requiredSampleRate = 16000,
  ) {
    super();
  }

  async connect(): Promise<void> {}

  appendPcm16(pcm16: Buffer): void {
    this.appended.push(pcm16);
  }

  commit(): void {
    this.commits += 1;
    this.emit("committed", { segmentId: this.segmentId(), previousSegmentId: null });
    this.segment += 1;
  }

  segmentId(): string {
    return `${this.name}-${this.segment}`;
  }

  clear(): void {}

  close(): void {
    this.closed = true;
  }

  heard(segmentId: string, transcript: string, isFinal = true): void {
    this.emit("transcript", { segmentId, transcript, isFinal });
  }
}

function setup() {
  const cloud = new FakeSession("cloud");
  const locals: FakeSession[] = [];
  const cloudProvider: SpeechToTextProvider = { id: "elevenlabs", createSession: () => cloud };
  const localProvider: SpeechToTextProvider = {
    id: "local",
    createSession: () => {
      const local = new FakeSession("local");
      locals.push(local);
      return local;
    },
  };
  const logger = { warn: vi.fn(), info: vi.fn() };
  let clock = 1_000;
  const stt = new CloudWithLocalFallbackStt(
    cloudProvider,
    localProvider,
    logger as unknown as pino.Logger,
    () => clock,
  );
  const session = stt.createSession({ logger: logger as unknown as pino.Logger });
  const transcripts: StreamingTranscriptionEvent[] = [];
  const committed: string[] = [];
  const errors: unknown[] = [];
  session.on("transcript", (event) => transcripts.push(event));
  session.on("committed", ({ segmentId }) => committed.push(segmentId));
  session.on("error", (error) => errors.push(error));
  return {
    cloud,
    locals,
    logger,
    session,
    transcripts,
    committed,
    errors,
    finals: () => transcripts.filter((event) => event.isFinal),
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

// `hearLocally` waits for the local session's async connect.
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const chunk = (byte: number) => Buffer.alloc(320, byte);

describe("ElevenLabs speech-to-text with the local model behind it", () => {
  test("the cloud hears a turn: its text arrives under the session's own segment id", async () => {
    const t = setup();
    await t.session.connect();
    t.session.appendPcm16(chunk(1));
    t.cloud.heard("cloud-0", "hel", false);
    t.session.commit();
    t.cloud.heard("cloud-0", "hello Paseo");

    expect(t.cloud.appended).toEqual([chunk(1)]);
    expect(t.locals).toEqual([]);
    expect(t.errors).toEqual([]);
    expect(t.transcripts).toEqual([
      { segmentId: t.committed[0], transcript: "hel", isFinal: false },
      {
        segmentId: t.committed[0],
        transcript: "hello Paseo",
        isFinal: true,
        provider: "elevenlabs",
      },
    ]);
  });

  test.each([
    ["an error mid-turn", "quota_exceeded", false],
    ["no answer after the commit", "timeout: no committed_transcript", true],
  ])("%s hands the whole turn to the local model", async (_name, reason, afterCommit) => {
    const t = setup();
    await t.session.connect();
    t.session.appendPcm16(chunk(1));
    t.session.appendPcm16(chunk(2));
    if (afterCommit) t.session.commit();
    t.cloud.emit("error", new ElevenLabsSttError("Scribe failed", reason));
    await settle();
    if (!afterCommit) {
      t.session.appendPcm16(chunk(3));
      t.session.commit();
    }

    const local = t.locals[0]!;
    expect(local.appended).toEqual(
      afterCommit ? [chunk(1), chunk(2)] : [chunk(1), chunk(2), chunk(3)],
    );
    expect(local.commits).toBe(1);
    local.heard("local-0", "hello from Parakeet");
    // The cloud's late answer for the same turn is dropped.
    t.cloud.heard("cloud-0", "late cloud text");

    expect(t.errors).toEqual([]);
    expect(t.finals()).toEqual([
      {
        segmentId: t.committed[0],
        transcript: "hello from Parakeet",
        isFinal: true,
        provider: "local",
        fallbackReason: reason,
      },
    ]);
    expect(local.closed).toBe(true);
    expect(t.logger.warn).toHaveBeenCalledTimes(1);
  });

  test("after a failure the cloud rests 30 s: turns go straight to the local model, then back", async () => {
    const t = setup();
    await t.session.connect();
    t.session.appendPcm16(chunk(1));
    t.cloud.emit("error", new ElevenLabsSttError("Scribe failed", "401"));
    await settle();
    t.session.commit();
    t.locals[0]!.heard("local-0", "first");

    t.advance(CLOUD_STT_RETRY_AFTER_MS - 1);
    t.session.appendPcm16(chunk(2));
    await settle();
    t.session.commit();
    t.locals[1]!.heard("local-0", "second");
    expect(t.cloud.appended).toEqual([chunk(1)]);

    t.advance(1);
    t.session.appendPcm16(chunk(3));
    t.session.commit();
    t.cloud.heard("cloud-0", "third");

    expect(t.cloud.appended).toEqual([chunk(1), chunk(3)]);
    expect(t.locals).toHaveLength(2);
    expect(
      t.finals().map(({ transcript, provider, fallbackReason }) => ({
        transcript,
        provider,
        fallbackReason,
      })),
    ).toEqual([
      { transcript: "first", provider: "local", fallbackReason: "401" },
      { transcript: "second", provider: "local", fallbackReason: "cloud resting after 401" },
      { transcript: "third", provider: "elevenlabs", fallbackReason: undefined },
    ]);
    expect(t.logger.info).toHaveBeenCalledTimes(1);
  });

  test("audio is resampled when the local model needs another rate", async () => {
    const cloud = new FakeSession("cloud", 16000);
    const local = new FakeSession("local", 8000);
    const logger = { warn: vi.fn(), info: vi.fn() } as unknown as pino.Logger;
    const stt = new CloudWithLocalFallbackStt(
      { id: "elevenlabs", createSession: () => cloud },
      { id: "local", createSession: () => local },
      logger,
    );
    const session = stt.createSession({ logger });
    session.on("error", () => {});
    await session.connect();
    session.appendPcm16(chunk(1));
    cloud.emit("error", new ElevenLabsSttError("Scribe failed", "network"));
    await settle();

    const bytes = local.appended.reduce((sum, buffer) => sum + buffer.length, 0);
    // 320 bytes at 16 kHz are about 160 at 8 kHz; the resampler may hold back one sample.
    expect(bytes).toBeCloseTo(160, -1);
  });

  test("a commit with no audio is a final with no text", async () => {
    const t = setup();
    await t.session.connect();
    t.session.commit();

    expect(t.cloud.commits).toBe(0);
    expect(t.finals()).toEqual([
      { segmentId: t.committed[0], transcript: "", isLowConfidence: true, isFinal: true },
    ]);
  });

  test("the local model failing too is the session's error", async () => {
    const t = setup();
    await t.session.connect();
    t.session.appendPcm16(chunk(1));
    t.cloud.emit("error", new ElevenLabsSttError("Scribe failed", "network"));
    await settle();
    t.locals[0]!.emit("error", new Error("worker died"));

    expect(t.errors).toEqual([new Error("worker died")]);
  });
});
