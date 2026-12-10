import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { render } from "../../output/render.js";
import { parseSince, runVoiceTraceCommand } from "./index.js";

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
