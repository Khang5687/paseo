import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  __setKeptDictationBackendForTests,
  deleteKeptDictation,
  keepDictation,
  keptDictationKey,
  loadKeptDictation,
  MAX_KEPT_DICTATIONS,
} from "./store";
import { MemoryKeptDictationBackend } from "./test-backend";

const FORMAT = "audio/pcm;rate=16000;bits=16";

describe("kept dictation store", () => {
  let backend: MemoryKeptDictationBackend;

  beforeEach(() => {
    backend = new MemoryKeptDictationBackend();
    __setKeptDictationBackendForTests(backend);
  });

  afterEach(() => {
    __setKeptDictationBackendForTests(null);
  });

  it("keeps only the newest five dictations across all chats", async () => {
    const keys = Array.from({ length: MAX_KEPT_DICTATIONS + 2 }, (_, index) =>
      keptDictationKey("host", `agent-${index}`),
    );
    for (const key of keys) {
      await keepDictation({ key, agentId: null, format: FORMAT, segments: [key] });
    }

    expect(await backend.listKeysOldestFirst()).toEqual(keys.slice(2));
    expect(await loadKeptDictation(keys[0])).toBeNull();
    expect(await loadKeptDictation(keys[6])).toMatchObject({ key: keys[6], segments: [keys[6]] });
  });

  it("counts a rewritten dictation as the newest, so the cap drops an older one", async () => {
    const keys = Array.from({ length: MAX_KEPT_DICTATIONS }, (_, index) => `host:agent-${index}`);
    for (const key of keys) {
      await keepDictation({ key, agentId: null, format: FORMAT, segments: ["a"] });
    }

    await keepDictation({ key: keys[0], agentId: null, format: FORMAT, segments: ["b"] });
    await keepDictation({ key: "host:agent-new", agentId: null, format: FORMAT, segments: ["c"] });

    expect(await backend.listKeysOldestFirst()).toEqual([
      "host:agent-2",
      "host:agent-3",
      "host:agent-4",
      "host:agent-0",
      "host:agent-new",
    ]);
  });

  it("a delete issued right after a save wins", async () => {
    const save = keepDictation({ key: "host:a", agentId: "a", format: FORMAT, segments: ["x"] });
    const remove = deleteKeptDictation("host:a");
    await Promise.all([save, remove]);

    expect(await loadKeptDictation("host:a")).toBeNull();
  });
});
