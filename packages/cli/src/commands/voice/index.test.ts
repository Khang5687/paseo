import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { render } from "../../output/render.js";
import { parseSince, runVoiceTraceCommand } from "./index.js";
import { runVoiceRecoverCommand } from "./recover.js";

const AGENT = "754c01bc-1111-2222-3333-444455556666";

function localDay(at: Date): string {
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}`;
}

describe("paseo voice trace", () => {
  let dir: string;
  const previousDir = process.env.PASEO_VOICE_TRACE_DIR;

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), "voice-trace-cli-"));
    process.env.PASEO_VOICE_TRACE_DIR = dir;
  });

  afterEach(async () => {
    if (previousDir === undefined) delete process.env.PASEO_VOICE_TRACE_DIR;
    else process.env.PASEO_VOICE_TRACE_DIR = previousDir;
    await rm(dir, { recursive: true, force: true });
  });

  it("prints one row per turn with its timing, beep and outcome", async () => {
    const at = new Date(Date.now() - 60_000);
    const iso = (offsetMs: number) => new Date(at.getTime() + offsetMs).toISOString();
    const lines = [
      { event: "vad.speech_start", turn: "aaaa1111", pauseMs: 4200, at: iso(0) },
      { event: "vad.speech_stop", turn: "aaaa1111", speechMs: 2500, at: iso(2500) },
      { event: "stt.final", turn: "aaaa1111", text: "run the tests", waitMs: 800, at: iso(3300) },
      { event: "turn.route", turn: "aaaa1111", to: "chat", at: iso(3300) },
      { event: "gate.hold", turn: "aaaa1111", at: iso(3300) },
      { event: "beep.sent", turn: "aaaa1111", audioId: "b1", at: iso(3300) },
      { event: "gate.send", turn: "aaaa1111", why: "hold ended", at: iso(5000) },
      { event: "agent.send", turn: "aaaa1111", at: iso(5000) },
    ].map((line) => JSON.stringify({ agentId: AGENT, ...line }));
    await mkdir(join(dir, localDay(at)), { recursive: true });
    await writeFile(join(dir, localDay(at), `${AGENT}.jsonl`), `${lines.join("\n")}\n`);

    const result = await runVoiceTraceCommand("754c01bc", { since: "10m" });
    const text = render(result, { noColor: true });

    expect(text).toContain("aaaa1111");
    expect(text).toContain("2.5s");
    expect(text).toContain("4.2s");
    expect(text).toContain("0.8s");
    expect(text).toContain("sent, no ack");
    expect(text).toContain("chat → beep+hold → send: hold ended → sent");
    expect(text).toContain("run the tests");
  });

  it("shows a lost turn and a dictation with their reason and length", async () => {
    const at = new Date(Date.now() - 300_000);
    const iso = (offsetMs: number) => new Date(at.getTime() + offsetMs).toISOString();
    const lines = [
      { event: "vad.speech_start", turn: "cccc3333", at: iso(0) },
      { event: "vad.speech_stop", turn: "cccc3333", speechMs: 180_000, at: iso(180_000) },
      {
        event: "turn.lost",
        turn: "cccc3333",
        reason: "speech-to-text timed out",
        at: iso(181_000),
      },
      { event: "dictation.start", turn: "dddd4444", at: iso(200_000) },
      { event: "stt.final", turn: "dddd4444", text: "hello", audioMs: 4000, at: iso(204_000) },
    ].map((line) => JSON.stringify({ agentId: AGENT, ...line }));
    await mkdir(join(dir, localDay(at)), { recursive: true });
    await writeFile(join(dir, localDay(at), `${AGENT}.jsonl`), `${lines.join("\n")}\n`);

    const text = render(await runVoiceTraceCommand("754c01bc", { since: "10m" }), {
      noColor: true,
    });

    expect(text).toContain("lost: speech-to-text timed out");
    expect(text).toContain("180.0s");
    expect(text).toContain("dictation");
    expect(text).toContain("4.0s");
  });

  it("says plainly when there is no trace for the agent", async () => {
    await expect(runVoiceTraceCommand("ffff", {})).rejects.toMatchObject({ code: "NO_TRACE" });
  });

  it("takes --since as a duration ago or as a time", () => {
    const now = Date.UTC(2026, 11, 10, 15, 0, 0);
    expect(parseSince("30m", now).getTime()).toBe(now - 30 * 60_000);
    expect(parseSince(undefined, now).getTime()).toBe(now - 24 * 60 * 60_000);
    expect(parseSince("2026-12-10T14:00:00Z", now).toISOString()).toBe("2026-12-10T14:00:00.000Z");
    expect(() => parseSince("yesterday", now)).toThrow();
  });
});

describe("paseo voice recover", () => {
  function wav(pcm16: Buffer, sampleRate: number): Buffer {
    const header = Buffer.alloc(44);
    header.write("RIFF", 0, "ascii");
    header.writeUInt32LE(36 + pcm16.length, 4);
    header.write("WAVE", 8, "ascii");
    header.write("fmt ", 12, "ascii");
    header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20);
    header.writeUInt16LE(1, 22);
    header.writeUInt32LE(sampleRate, 24);
    header.writeUInt32LE(sampleRate * 2, 28);
    header.writeUInt16LE(2, 32);
    header.writeUInt16LE(16, 34);
    header.write("data", 36, "ascii");
    header.writeUInt32LE(pcm16.length, 40);
    return Buffer.concat([header, pcm16]);
  }

  function fakeClient(text: string) {
    const chunks: Array<{ seq: number; audio: string; format: string }> = [];
    const sent: Array<{ agentId: string; text: string }> = [];
    let finalSeq: number | null = null;
    const client = {
      startDictationStream: async () => undefined,
      sendDictationStreamChunk: (_id: string, seq: number, audio: string, format: string) => {
        chunks.push({ seq, audio, format });
      },
      finishDictationStream: async (dictationId: string, seq: number) => {
        finalSeq = seq;
        return { dictationId, text };
      },
      sendAgentMessage: async (agentId: string, message: string) => {
        sent.push({ agentId, text: message });
        return {} as never;
      },
      close: async () => undefined,
    };
    return { client, chunks, sent, finalSeq: () => finalSeq };
  }

  const at = "2026-12-10T14:00:00.000Z";
  const lostRecord = (turn: string, audio: string) => ({
    at,
    agentId: AGENT,
    turn,
    event: "turn.lost",
    reason: "speech-to-text timed out",
    text: "",
    audio,
  });

  it("runs the newest lost turn's audio through dictation again and sends the text", async () => {
    const dir = await mkdtemp(join(tmpdir(), "voice-recover-"));
    try {
      // 2.5 s at 16 kHz: three chunks, the last one short.
      const pcm16 = Buffer.alloc(16000 * 2 * 2.5, 7);
      await writeFile(join(dir, "old.wav"), wav(Buffer.alloc(2, 1), 16000));
      await writeFile(join(dir, "new.wav"), wav(pcm16, 16000));
      const fake = fakeClient("run the tests");

      const result = await runVoiceRecoverCommand(
        {
          dir,
          agentId: AGENT,
          records: [lostRecord("aaaa1111", "old.wav"), lostRecord("bbbb2222", "new.wav")],
          options: { send: true },
        },
        async () => fake.client,
      );

      expect(fake.chunks.map((chunk) => chunk.seq)).toEqual([0, 1, 2]);
      expect(fake.chunks[0].format).toBe("audio/pcm;rate=16000;bits=16");
      expect(Buffer.concat(fake.chunks.map((chunk) => Buffer.from(chunk.audio, "base64")))).toEqual(
        pcm16,
      );
      expect(fake.finalSeq()).toBe(2);
      expect(fake.sent).toEqual([{ agentId: AGENT, text: "run the tests" }]);
      expect(result.data).toEqual(
        expect.objectContaining({ turn: "bbbb2222", text: "run the tests", sent: true }),
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("picks the turn --turn names and sends nothing without --send", async () => {
    const dir = await mkdtemp(join(tmpdir(), "voice-recover-"));
    try {
      await writeFile(join(dir, "old.wav"), wav(Buffer.alloc(32000, 1), 16000));
      await writeFile(join(dir, "new.wav"), wav(Buffer.alloc(64000, 1), 16000));
      const fake = fakeClient("the first one");

      const result = await runVoiceRecoverCommand(
        {
          dir,
          agentId: AGENT,
          records: [lostRecord("aaaa1111", "old.wav"), lostRecord("bbbb2222", "new.wav")],
          options: { turn: "aaaa" },
        },
        async () => fake.client,
      );

      expect(fake.chunks).toHaveLength(1);
      expect(fake.sent).toEqual([]);
      expect(result.data).toEqual(expect.objectContaining({ turn: "aaaa1111", sent: false }));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("says plainly when no lost turn kept its audio", async () => {
    const fake = fakeClient("");
    await expect(
      runVoiceRecoverCommand(
        {
          dir: "/nowhere",
          agentId: AGENT,
          records: [{ at, agentId: AGENT, turn: "aaaa1111", event: "turn.lost", reason: "x" }],
          options: {},
        },
        async () => fake.client,
      ),
    ).rejects.toMatchObject({ code: "NO_LOST_TURN" });
  });

  it("says plainly when the kept clip fails again", async () => {
    const dir = await mkdtemp(join(tmpdir(), "voice-recover-"));
    try {
      await writeFile(join(dir, "quiet.wav"), wav(Buffer.alloc(32000), 16000));
      const fake = fakeClient("");
      fake.client.finishDictationStream = async () => {
        throw new Error("The mic sent only silence for 1 s. Check the mic or headset.");
      };

      await expect(
        runVoiceRecoverCommand(
          { dir, agentId: AGENT, records: [lostRecord("aaaa1111", "quiet.wav")], options: {} },
          async () => fake.client,
        ),
      ).rejects.toEqual({
        code: "RECOVER_FAILED",
        message:
          "Speech-to-text failed on the kept clip: The mic sent only silence for 1 s. Check the mic or headset.",
        details: `Play the clip to hear what it holds: ${join(dir, "quiet.wav")}`,
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
