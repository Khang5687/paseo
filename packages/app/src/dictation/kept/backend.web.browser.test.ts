import { describe, expect, it } from "vitest";
import { createKeptDictationBackend } from "./backend.web";

const FORMAT = "audio/pcm;rate=16000;bits=16";
const ERROR = "speech-to-text failed";

describe("kept dictation IndexedDB backend", () => {
  it("holds a 3-minute dictation and lists keys oldest first", async () => {
    const backend = createKeptDictationBackend();
    // About 7.7 MB of base64: 3 minutes of 16 kHz 16-bit audio in 100 ms segments.
    const segment = "A".repeat(4_268);
    const segments = Array.from({ length: 1_800 }, () => segment);
    const long = {
      key: "host:long",
      agentId: "agent-1",
      format: FORMAT,
      error: ERROR,
      savedAt: 2,
      segments,
    };
    const older = {
      key: "host:older",
      agentId: null,
      format: FORMAT,
      error: ERROR,
      savedAt: 1,
      segments: ["x"],
    };

    await backend.write(long);
    await backend.write(older);

    expect(await backend.read("host:long")).toEqual(long);
    expect(await backend.listKeysOldestFirst()).toEqual(["host:older", "host:long"]);

    await backend.remove("host:long");
    await backend.remove("host:older");
    expect(await backend.read("host:long")).toBeNull();
    expect(await backend.listKeysOldestFirst()).toEqual([]);
  });
});
