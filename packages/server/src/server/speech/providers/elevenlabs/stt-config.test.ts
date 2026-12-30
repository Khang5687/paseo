import pino from "pino";
import { describe, expect, test } from "vitest";

import { PersistedConfigSchema } from "../../../persisted-config.js";
import { resolveSpeechConfig } from "../../speech-config-resolver.js";
import { ElevenLabsRealtimeSTT } from "./realtime-stt.js";
import {
  buildElevenLabsKeyterms,
  ELEVENLABS_REALTIME_MAX_KEYTERM_CHARS,
  ELEVENLABS_REALTIME_MAX_KEYTERMS,
  toRealtimeBaseUrl,
} from "./stt-config.js";
import { DEFAULT_STT_KEYTERMS } from "../cloud/keyterms.js";
import { scribeBatchTimeoutMs } from "./batch-stt.js";

describe("Scribe keyterms", () => {
  test("adds the site's words after the defaults, without repeats in any case", () => {
    expect(buildElevenLabsKeyterms([" paseo ", "Throwback32", "throwback32"])).toEqual([
      ...DEFAULT_STT_KEYTERMS,
      "Throwback32",
    ]);
  });

  test("stays within the realtime limits on count and on characters", () => {
    const many = Array.from({ length: 150 }, (_, index) => `w${index}`);
    expect(buildElevenLabsKeyterms(many)).toHaveLength(ELEVENLABS_REALTIME_MAX_KEYTERMS);

    const long = Array.from({ length: 40 }, (_, index) => `${"x".repeat(45)}${index}`);
    const terms = buildElevenLabsKeyterms(long);
    expect(terms.join("").length).toBeLessThanOrEqual(ELEVENLABS_REALTIME_MAX_KEYTERM_CHARS);
    expect(terms.length).toBeLessThan(DEFAULT_STT_KEYTERMS.length + long.length);
  });
});

describe("Scribe realtime base URL", () => {
  test("turns the shared https base URL into wss, and http into ws", () => {
    expect(toRealtimeBaseUrl("https://api.elevenlabs.io")).toBe("wss://api.elevenlabs.io");
    expect(toRealtimeBaseUrl("http://127.0.0.1:9000")).toBe("ws://127.0.0.1:9000");
  });
});

describe("Scribe recording pass", () => {
  test("only dictation's provider can hear a whole recording, also when it follows voice mode", () => {
    const { speech } = resolveSpeechConfig({
      paseoHome: "/tmp/paseo-home",
      env: { ELEVENLABS_API_KEY: "xi-key" },
      persisted: PersistedConfigSchema.parse({
        features: { voiceMode: { enabled: true, stt: { provider: "elevenlabs" } } },
      }),
    });
    const logger = pino({ level: "silent" });
    const provider = (site: "voice" | "dictation") =>
      new ElevenLabsRealtimeSTT(speech.elevenlabsStt![site]!, logger);

    expect(provider("voice").recordingTranscriber).toBeUndefined();
    expect(provider("dictation").recordingTranscriber?.model).toBe("scribe_v3");
    expect(speech.elevenlabsStt!.dictation!.recordingUrl).toBe(
      "https://api.elevenlabs.io/v1/speech-to-text",
    );
  });

  test("its time limit grows with the recording and stops at 20 s", () => {
    expect(scribeBatchTimeoutMs(0)).toBe(6000);
    expect(scribeBatchTimeoutMs(30)).toBe(9000);
    expect(scribeBatchTimeoutMs(600)).toBe(20_000);
  });
});
