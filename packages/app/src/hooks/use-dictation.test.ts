// @vitest-environment jsdom
import { act, cleanup, renderHook, type RenderHookResult, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { SessionOutboundMessage } from "@getpaseo/protocol/messages";
import type { DictationAudioSourceConfig } from "@/hooks/use-dictation-audio-source.types";
import { __setKeptDictationBackendForTests, keptDictationKey } from "@/dictation/kept/store";
import { MemoryKeptDictationBackend } from "@/dictation/kept/test-backend";
import { useDictation } from "./use-dictation";
import {
  PCM_DICTATION_FORMAT,
  type UseDictationOptions,
  type UseDictationResult,
} from "./use-dictation.shared";

// The microphone is the boundary: a test speaks by handing segments to the hook's audio callback.
const microphone = vi.hoisted(() => ({
  config: null as DictationAudioSourceConfig | null,
  start: vi.fn(async () => undefined),
  stop: vi.fn(async () => undefined),
}));

vi.mock("@/hooks/use-dictation-audio-source", () => ({
  useDictationAudioSource: (config: DictationAudioSourceConfig) => {
    microphone.config = config;
    return { start: microphone.start, stop: microphone.stop, volume: 0, isPaused: false };
  },
}));

interface StreamStart {
  dictationId: string;
  agentId: string | undefined;
}

interface StreamChunk {
  dictationId: string;
  seq: number;
  audio: string;
}

class FakeDictationClient {
  isConnected = true;
  /** Null makes speech-to-text fail with `failure`. */
  transcript: string | null = null;
  failure = "speech-to-text failed";
  starts: StreamStart[] = [];
  chunks: StreamChunk[] = [];
  private readonly rawListeners = new Set<(message: SessionOutboundMessage) => void>();

  subscribeConnectionStatus(): () => void {
    return () => undefined;
  }

  on(): () => void {
    return () => undefined;
  }

  subscribeRawMessages(handler: (message: SessionOutboundMessage) => void): () => void {
    this.rawListeners.add(handler);
    return () => this.rawListeners.delete(handler);
  }

  async startDictationStream(
    dictationId: string,
    _format: string,
    options?: { agentId?: string },
  ): Promise<void> {
    this.starts.push({ dictationId, agentId: options?.agentId });
  }

  sendDictationStreamChunk(dictationId: string, seq: number, audio: string): void {
    this.chunks.push({ dictationId, seq, audio });
    const ack: SessionOutboundMessage = {
      type: "dictation_stream_ack",
      payload: { dictationId, ackSeq: seq },
    };
    for (const listener of this.rawListeners) {
      listener(ack);
    }
  }

  async finishDictationStream(dictationId: string): Promise<{ dictationId: string; text: string }> {
    if (this.transcript === null) {
      throw new Error(this.failure);
    }
    return { dictationId, text: this.transcript };
  }

  cancelDictationStream(): void {}
}

const KEEP_KEY = keptDictationKey("host-1", "agent-1");

type DictationHook = RenderHookResult<UseDictationResult, unknown>;

function renderDictation(client: FakeDictationClient, onTranscript = vi.fn()): DictationHook {
  const options: UseDictationOptions = {
    targetKey: KEEP_KEY,
    client: client as unknown as DaemonClient,
    agentId: "agent-1",
    keepKey: KEEP_KEY,
    onTranscript,
  };
  return renderHook(() => useDictation(options));
}

async function dictate(hook: DictationHook, segments: string[]): Promise<void> {
  await act(async () => {
    await hook.result.current.startDictation();
  });
  act(() => {
    for (const segment of segments) {
      microphone.config?.onPcmSegment(segment);
    }
  });
  await act(async () => {
    await hook.result.current.confirmDictation();
  });
}

async function keepAFailedDictation(backend: MemoryKeptDictationBackend): Promise<void> {
  const client = new FakeDictationClient();
  const hook = renderDictation(client);
  await dictate(hook, ["seg0", "seg1"]);
  await waitFor(() => expect(backend.records.has(KEEP_KEY)).toBe(true));
  hook.unmount();
}

describe("useDictation kept failed dictation", () => {
  let backend: MemoryKeptDictationBackend;

  beforeEach(() => {
    backend = new MemoryKeptDictationBackend();
    __setKeptDictationBackendForTests(backend);
    microphone.config = null;
    microphone.start.mockClear();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
  });

  afterEach(() => {
    cleanup();
    __setKeptDictationBackendForTests(null);
    vi.restoreAllMocks();
  });

  it("keeps a failed dictation's audio on the device, filed under the chat", async () => {
    const client = new FakeDictationClient();
    const hook = renderDictation(client);

    await dictate(hook, ["seg0", "seg1"]);

    expect(hook.result.current.status).toEqual({ kind: "failed" });
    expect(client.starts.map((start) => start.agentId)).toEqual(["agent-1"]);
    await waitFor(() =>
      expect(backend.records.get(KEEP_KEY)).toEqual({
        key: KEEP_KEY,
        agentId: "agent-1",
        format: PCM_DICTATION_FORMAT,
        error: "speech-to-text failed",
        savedAt: expect.any(Number),
        segments: ["seg0", "seg1"],
      }),
    );
  });

  it("leaving the chat while speaking keeps the audio with that chat and writes nothing in the next one", async () => {
    const client = new FakeDictationClient();
    client.transcript = "meant for the first chat";
    const onTranscript = vi.fn();
    const chat = (agentId: string): UseDictationOptions => ({
      targetKey: keptDictationKey("host-1", agentId),
      client: client as unknown as DaemonClient,
      agentId,
      keepKey: keptDictationKey("host-1", agentId),
      onTranscript,
    });
    const hook = renderHook((options: UseDictationOptions) => useDictation(options), {
      initialProps: chat("agent-1"),
    });
    await act(async () => {
      await hook.result.current.startDictation();
    });
    act(() => microphone.config?.onPcmSegment("seg0"));

    hook.rerender(chat("agent-2"));

    await waitFor(() =>
      expect(backend.records.get(KEEP_KEY)).toMatchObject({
        agentId: "agent-1",
        segments: ["seg0"],
      }),
    );
    expect(backend.records.size).toBe(1);
    expect(hook.result.current.status).toEqual({ kind: "idle" });
    expect(onTranscript).not.toHaveBeenCalled();

    hook.rerender(chat("agent-1"));
    await waitFor(() => expect(hook.result.current.status).toEqual({ kind: "failed" }));
  });

  it("shows the kept dictation as failed, with its reason, in a fresh composer for the same chat", async () => {
    await keepAFailedDictation(backend);

    const hook = renderDictation(new FakeDictationClient());

    await waitFor(() => expect(hook.result.current.status).toEqual({ kind: "failed" }));
    expect(hook.result.current.error).toBe("speech-to-text failed");
  });

  it("a Retry that fails again keeps the audio with the new reason", async () => {
    await keepAFailedDictation(backend);
    const client = new FakeDictationClient();
    client.failure = "The mic sent only silence for 10 s.";
    const hook = renderDictation(client);
    await waitFor(() => expect(hook.result.current.status).toEqual({ kind: "failed" }));

    await act(async () => {
      await hook.result.current.retryFailedDictation();
    });

    expect(hook.result.current.status).toEqual({ kind: "failed" });
    expect(hook.result.current.error).toBe("The mic sent only silence for 10 s.");
    await waitFor(() =>
      expect(backend.records.get(KEEP_KEY)).toMatchObject({
        error: "The mic sent only silence for 10 s.",
        segments: ["seg0", "seg1"],
      }),
    );
  });

  it("Retry replays the kept audio, inserts the text, and deletes the copy", async () => {
    await keepAFailedDictation(backend);
    const client = new FakeDictationClient();
    client.transcript = "hello there";
    const onTranscript = vi.fn();
    const hook = renderDictation(client, onTranscript);
    await waitFor(() => expect(hook.result.current.status).toEqual({ kind: "failed" }));

    await act(async () => {
      await hook.result.current.retryFailedDictation();
    });

    expect(onTranscript).toHaveBeenCalledWith("hello there", { requestId: expect.any(String) });
    expect(hook.result.current.status).toEqual({ kind: "idle" });
    expect(client.starts.map((start) => start.agentId)).toEqual(["agent-1"]);
    expect(client.chunks.map((chunk) => [chunk.seq, chunk.audio])).toEqual([
      [0, "seg0"],
      [1, "seg1"],
    ]);
    await waitFor(() => expect(backend.records.size).toBe(0));
  });

  it("X discards the kept dictation and deletes the copy", async () => {
    await keepAFailedDictation(backend);
    const hook = renderDictation(new FakeDictationClient());
    await waitFor(() => expect(hook.result.current.status).toEqual({ kind: "failed" }));

    act(() => {
      hook.result.current.discardFailedDictation();
    });

    expect(hook.result.current.status).toEqual({ kind: "idle" });
    await waitFor(() => expect(backend.records.size).toBe(0));
  });

  it("a new dictation does not start while a failed one waits for Retry or X", async () => {
    await keepAFailedDictation(backend);
    microphone.start.mockClear();
    const hook = renderDictation(new FakeDictationClient());

    // Right after mount the kept copy may still be loading: the start waits for it, then yields.
    await act(async () => {
      await hook.result.current.startDictation();
    });

    expect(microphone.start).not.toHaveBeenCalled();
    expect(hook.result.current.status).toEqual({ kind: "failed" });
    expect(backend.records.get(KEEP_KEY)?.segments).toEqual(["seg0", "seg1"]);
  });

  it("a dictation that succeeds leaves no copy on the device", async () => {
    const client = new FakeDictationClient();
    client.transcript = "all good";
    const onTranscript = vi.fn();
    const hook = renderDictation(client, onTranscript);

    await dictate(hook, ["seg0"]);

    expect(onTranscript).toHaveBeenCalledWith("all good", { requestId: expect.any(String) });
    expect(hook.result.current.status).toEqual({ kind: "idle" });
    expect(backend.writes).toBe(0);
    expect(backend.records.size).toBe(0);
  });
});
