import { describe, expect, test } from "vitest";

import {
  buildElevenLabsKeyterms,
  ELEVENLABS_REALTIME_MAX_KEYTERM_CHARS,
  ELEVENLABS_REALTIME_MAX_KEYTERMS,
  toRealtimeBaseUrl,
} from "./stt-config.js";
import { DEFAULT_STT_KEYTERMS } from "../cloud/keyterms.js";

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
