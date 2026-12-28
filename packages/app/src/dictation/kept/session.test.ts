import { DictationStreamError } from "@getpaseo/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createDictationStoreHarness,
  dictationStatusOf,
  dictationTarget,
  openComposer,
  whenDictationStatus,
} from "@/test-utils/dictation-store-harness";
import {
  createFakeDictationDaemon,
  type FakeDictationDaemon,
} from "@/test-utils/fake-dictation-daemon";
import { selectDictation, type DictationTarget } from "../store";
import {
  __setKeptDictationBackendForTests,
  deleteKeptDictation,
  keepDictation,
  keptDictationKey,
  loadKeptDictation,
} from "./store";
import { MemoryKeptDictationBackend } from "./test-backend";

const FIRST = new Uint8Array([1, 2, 3, 4]);
const SECOND = new Uint8Array([5, 6, 7, 8]);
const SEGMENTS = ["AQIDBA==", "BQYHCA=="];
const KEEP_KEY = keptDictationKey("host", "agent-1");
const CHAT: DictationTarget = dictationTarget("A", {
  agentId: "agent-1",
  keep: { key: KEEP_KEY, serverId: "host" },
});

let backend: MemoryKeptDictationBackend;

beforeEach(() => {
  backend = new MemoryKeptDictationBackend();
  __setKeptDictationBackendForTests(backend);
});

afterEach(() => __setKeptDictationBackendForTests(null));

/** One run of the app: a fresh store over the audio the device kept. */
function openApp(daemon: FakeDictationDaemon) {
  const harness = createDictationStoreHarness(daemon, {
    keptDictations: { load: loadKeptDictation, save: keepDictation, remove: deleteKeptDictation },
  });
  const composer = openComposer(harness.store, CHAT);
  const start = () => harness.store.start(harness.input("A", { target: CHAT }));
  return { ...harness, composer, start };
}

function failingDaemon(reason: string): FakeDictationDaemon {
  return createFakeDictationDaemon({
    finishDictationStream: async () => {
      throw new DictationStreamError(reason, { retryable: false });
    },
  });
}

function transcribingDaemon(text: string): FakeDictationDaemon {
  return createFakeDictationDaemon({
    finishDictationStream: async (dictationId) => ({ dictationId, text }),
  });
}

async function keepFailedDictation(): Promise<void> {
  await keepDictation({
    key: KEEP_KEY,
    agentId: "agent-1",
    format: "audio/pcm;rate=16000;bits=16",
    error: "speech-to-text failed",
    segments: SEGMENTS,
  });
}

describe("a dictation kept on the device", () => {
  it("keeps every segment, its chat and its reason when the transcription fails", async () => {
    const { store, microphone, start } = openApp(failingDaemon("speech-to-text failed"));
    await start();
    microphone.emitPcm(FIRST);
    microphone.emitPcm(SECOND);
    await store.confirm("A", { autoSend: false });
    await whenDictationStatus(store, "A", "failed");

    expect(selectDictation(store.getState(), "A").failureReason).toBe("speech-to-text failed");
    await vi.waitFor(() =>
      expect(backend.records.get(KEEP_KEY)).toMatchObject({
        agentId: "agent-1",
        error: "speech-to-text failed",
        segments: SEGMENTS,
      }),
    );
  });

  it("keeps finished audio while its host is away, and deletes it once the text is in", async () => {
    const daemon = transcribingDaemon("back online");
    daemon.setConnected(false);
    const { store, microphone, composer, start } = openApp(daemon);
    await start();
    microphone.emitPcm(FIRST);
    await store.confirm("A", { autoSend: false });
    await vi.waitFor(() => expect(backend.records.has(KEEP_KEY)).toBe(true));

    daemon.setConnected(true);
    await whenDictationStatus(store, "A", "idle");
    expect(composer.received).toEqual([{ text: "back online", autoSend: false }]);
    await vi.waitFor(() => expect(backend.records.size).toBe(0));
  });

  it("shows as failed with its reason after a restart, and Retry replays it", async () => {
    await keepFailedDictation();
    const agentIds: Array<string | undefined> = [];
    const daemon = createFakeDictationDaemon({
      startDictationStream: async (_dictationId, _format, options) => {
        agentIds.push(options?.agentId);
      },
      finishDictationStream: async (dictationId) => ({ dictationId, text: "hello there" }),
    });
    const { store, composer } = openApp(daemon);
    await whenDictationStatus(store, "A", "failed");
    expect(selectDictation(store.getState(), "A")).toMatchObject({
      failureReason: "speech-to-text failed",
      canSaveRecording: true,
    });

    store.retry("A");
    await whenDictationStatus(store, "A", "idle");

    expect(composer.received).toEqual([{ text: "hello there", autoSend: false }]);
    expect(agentIds).toEqual(["agent-1"]);
    expect(daemon.chunkPayloads.map((chunk) => chunk.audio)).toEqual(SEGMENTS);
    await vi.waitFor(() => expect(backend.records.size).toBe(0));
  });

  it("stores the new reason when a Retry fails again", async () => {
    await keepFailedDictation();
    const { store } = openApp(failingDaemon("The mic sent only silence for 10 s."));
    await whenDictationStatus(store, "A", "failed");

    store.retry("A");
    await vi.waitFor(() =>
      expect(backend.records.get(KEEP_KEY)).toMatchObject({
        error: "The mic sent only silence for 10 s.",
        segments: SEGMENTS,
      }),
    );
    expect(dictationStatusOf(store, "A")).toBe("failed");
  });

  it("goes back to failed when a Retry is cancelled, and only then X deletes it", async () => {
    await keepFailedDictation();
    const { store } = openApp(createFakeDictationDaemon());
    await whenDictationStatus(store, "A", "failed");

    store.retry("A");
    expect(dictationStatusOf(store, "A")).toBe("uploading");
    await store.cancel("A");
    expect(selectDictation(store.getState(), "A")).toMatchObject({
      status: { kind: "failed" },
      failureReason: "speech-to-text failed",
    });
    expect(backend.records.has(KEEP_KEY)).toBe(true);

    await store.cancel("A");
    expect(dictationStatusOf(store, "A")).toBe("idle");
    await vi.waitFor(() => expect(backend.records.size).toBe(0));
  });

  it("is not replaced by a new recording, even one started while it still loads", async () => {
    await keepFailedDictation();
    const { store, microphone, start } = openApp(createFakeDictationDaemon());
    const openMicrophone = vi.fn(async () => {});
    microphone.setNextStart(openMicrophone);
    await start();

    expect(openMicrophone).not.toHaveBeenCalled();
    expect(dictationStatusOf(store, "A")).toBe("failed");
    expect(backend.records.get(KEEP_KEY)?.segments).toEqual(SEGMENTS);
  });

  it("writes nothing for a dictation that succeeds", async () => {
    const { store, microphone, composer, start } = openApp(transcribingDaemon("all good"));
    await start();
    microphone.emitPcm(FIRST);
    await store.confirm("A", { autoSend: false });
    await whenDictationStatus(store, "A", "idle");

    expect(composer.received).toEqual([{ text: "all good", autoSend: false }]);
    expect(backend.writes).toBe(0);
  });
});
