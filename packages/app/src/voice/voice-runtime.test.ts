import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonServerInfo } from "@/stores/session-store";
import type { AudioEngine } from "@/audio";
import { createVoiceRuntime, type VoiceSessionAdapter } from "@/voice/voice-runtime";
import type {
  WakeWordDetector,
  WakeWordDetectorOptions,
} from "@/voice/wake-word/wake-word-detector-types";
import { loadThinkingCue } from "@/voice/thinking-cue";
import { REALTIME_VOICE_VAD_CONFIG } from "@/voice/realtime-voice-config";

const CUE_MIME_TYPE = "audio/pcm;rate=16000;bits=16";
const THINKING_TONE_MIN_SILENCE_MS = 1500;
const SEGMENT_MIME_TYPE = "audio/pcm;rate=24000;bits=16";

// Resolved before fake timers install so cue loading never waits on real module IO.
const preloadedCue = await loadThinkingCue();
const loadPreloadedCue = async () => preloadedCue;

function createAudioEngineMock(): AudioEngine {
  return {
    initialize: vi.fn().mockResolvedValue(undefined),
    destroy: vi.fn().mockResolvedValue(undefined),
    startCapture: vi.fn().mockResolvedValue(undefined),
    stopCapture: vi.fn().mockResolvedValue(undefined),
    toggleMute: vi.fn().mockReturnValue(true),
    isMuted: vi.fn().mockReturnValue(false),
    play: vi.fn().mockResolvedValue(0.1),
    stop: vi.fn(),
    clearQueue: vi.fn(),
    isPlaying: vi.fn().mockReturnValue(false),
  };
}

function createSessionAdapter(serverId = "server-1"): VoiceSessionAdapter {
  return {
    serverId,
    setVoiceMode: vi.fn().mockResolvedValue(undefined),
    sendVoiceAudioChunk: vi.fn().mockResolvedValue(undefined),
    audioPlayed: vi.fn().mockResolvedValue(undefined),
    abortRequest: vi.fn().mockResolvedValue(undefined),
    wake: vi.fn().mockResolvedValue(undefined),
    reportCapture: vi.fn().mockResolvedValue(undefined),
    reportWakeWordError: vi.fn().mockResolvedValue(undefined),
    setAssistantAudioPlaying: vi.fn(),
  };
}

function createAudioPayload(args: {
  id: string;
  groupId: string;
  chunkIndex: number;
  isLastChunk: boolean;
  isVoiceMode?: boolean;
}) {
  return {
    id: args.id,
    groupId: args.groupId,
    chunkIndex: args.chunkIndex,
    isLastChunk: args.isLastChunk,
    isVoiceMode: args.isVoiceMode ?? true,
    format: "pcm",
    audio: Buffer.from(`chunk-${args.chunkIndex}`).toString("base64"),
  } as const;
}

function createServerInfo(): DaemonServerInfo {
  return {
    serverId: "server-1",
    hostname: "host",
    version: "1.0.0",
    capabilities: {
      voice: {
        dictation: { enabled: true, reason: "" },
        voice: { enabled: true, reason: "" },
      },
    },
  };
}

function createRuntime(options?: {
  engine?: AudioEngine;
  getServerInfo?: (serverId: string) => DaemonServerInfo | null;
  wakeWordDetector?: WakeWordDetector;
}) {
  const engine = options?.engine ?? createAudioEngineMock();
  const deactivateKeepAwake = vi.fn().mockResolvedValue(undefined);
  const runtime = createVoiceRuntime({
    engine,
    getServerInfo: options?.getServerInfo ?? (() => createServerInfo()),
    activateKeepAwake: vi.fn().mockResolvedValue(undefined),
    deactivateKeepAwake,
    wakeWordDetector: options?.wakeWordDetector,
    loadThinkingCue: loadPreloadedCue,
  });

  return { runtime, engine, deactivateKeepAwake };
}

describe("voice runtime", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("starts voice when adapter is ready", async () => {
    const adapter = createSessionAdapter();
    const { runtime, engine } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");

    expect(engine.initialize).toHaveBeenCalled();
    expect(adapter.setVoiceMode).toHaveBeenCalledWith(true, "agent-1", undefined);
    expect(engine.startCapture).toHaveBeenCalled();
    expect(runtime.getSnapshot()).toMatchObject({
      phase: "listening",
      isVoiceMode: true,
      activeServerId: "server-1",
      activeAgentId: "agent-1",
    });
  });

  it("shows only the active host's mic state, with the window's end on this clock, until voice ends", async () => {
    const omen = createSessionAdapter("omen");
    const mac = createSessionAdapter("mac");
    const { runtime } = createRuntime();
    runtime.registerSession(omen);
    runtime.registerSession(mac);
    await runtime.startVoice("omen", "omen-chat");

    const now = Date.now();
    runtime.onListenStateChanged("omen", {
      state: "reply_window",
      mode: "wake",
      windowMs: 8000,
      remainingMs: 8000,
    });
    expect(runtime.getSnapshot().listenState).toEqual({
      state: "reply_window",
      mode: "wake",
      endsAt: now + 8000,
    });

    // Another host's state and a state this app does not know change nothing visible.
    runtime.onListenStateChanged("mac", { state: "asleep", mode: "wake" });
    expect(runtime.getSnapshot().listenState?.state).toBe("reply_window");
    runtime.onListenStateChanged("omen", { state: "dozing", mode: "wake" });
    expect(runtime.getSnapshot().listenState).toBeNull();

    runtime.onListenStateChanged("omen", { state: "waiting_for_wake", mode: "wake" });
    runtime.wake("tap");
    expect(omen.wake).toHaveBeenCalledWith("tap");
    expect(mac.wake).not.toHaveBeenCalled();

    await runtime.stopVoice();
    expect(runtime.getSnapshot().listenState).toBeNull();
    runtime.wake("tap");
    expect(omen.wake).toHaveBeenCalledTimes(1);
  });

  it("tells the new host where voice came from when it moves to another host", async () => {
    const omen = createSessionAdapter("omen");
    const mac = createSessionAdapter("mac");
    const { runtime } = createRuntime();
    runtime.registerSession(omen);
    runtime.registerSession(mac);

    await runtime.startVoice("omen", "omen-chat");
    await runtime.startVoice("mac", "mac-chat", {
      arrivalSpeech: "Groceries on Mac, Shopping list.",
    });

    expect(omen.setVoiceMode).toHaveBeenLastCalledWith(false);
    expect(mac.setVoiceMode).toHaveBeenCalledWith(true, "mac-chat", {
      speech: "Groceries on Mac, Shopping list.",
      previous: { serverId: "omen", agentId: "omen-chat" },
    });

    // A move inside one host is the host's own business: it already knows where voice was.
    await runtime.startVoice("mac", "mac-other");
    expect(mac.setVoiceMode).toHaveBeenLastCalledWith(true, "mac-other", undefined);
  });

  it("streams continuous PCM chunks and waits after receiving a transcript", async () => {
    const adapter = createSessionAdapter();
    const { runtime } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.handleCapturePcm(new Uint8Array(32000));
    expect(runtime.getSnapshot().phase).toBe("listening");

    expect(adapter.sendVoiceAudioChunk).toHaveBeenLastCalledWith(
      expect.any(String),
      "audio/pcm;rate=16000;bits=16",
    );

    runtime.onTranscriptionResult("server-1", "hello");
    expect(runtime.getSnapshot().phase).toBe("waiting");
  });

  it("moves from listening to playing on the first assistant audio", async () => {
    const adapter = createSessionAdapter();
    const { runtime, engine: _engine } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.onAssistantAudioStarted("server-1");

    expect(runtime.getSnapshot().phase).toBe("playing");
    expect(adapter.setAssistantAudioPlaying).toHaveBeenCalledWith(true);
  });

  it("starts playback on the first chunk before isLastChunk arrives", async () => {
    const adapter = createSessionAdapter();
    let resolvePlay!: (duration: number) => void;
    const engine = createAudioEngineMock();
    vi.mocked(engine.play).mockImplementation(
      () =>
        new Promise<number>((resolve) => {
          resolvePlay = resolve;
        }),
    );
    const { runtime } = createRuntime({ engine });
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.onTurnEvent("server-1", "agent-1", "turn_started");
    vi.mocked(engine.play).mockClear();

    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({
        id: "chunk-0",
        groupId: "group-1",
        chunkIndex: 0,
        isLastChunk: false,
      }),
    );

    await vi.waitFor(() => {
      expect(engine.play).toHaveBeenCalledTimes(1);
      expect(runtime.getSnapshot().phase).toBe("playing");
      expect(adapter.audioPlayed).not.toHaveBeenCalled();
    });

    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({
        id: "chunk-1",
        groupId: "group-1",
        chunkIndex: 1,
        isLastChunk: true,
      }),
    );

    expect(engine.play).toHaveBeenCalledTimes(1);
    resolvePlay(0.1);

    await vi.waitFor(() => {
      expect(adapter.audioPlayed).toHaveBeenCalledWith("chunk-0");
      expect(engine.play).toHaveBeenCalledTimes(2);
    });
  });

  it("acknowledges chunks only after they are consumed and finishes after the final chunk", async () => {
    const adapter = createSessionAdapter();
    const playResolvers: Array<(duration: number) => void> = [];
    const engine = createAudioEngineMock();
    vi.mocked(engine.play).mockImplementation(
      () =>
        new Promise<number>((resolve) => {
          playResolvers.push(resolve);
        }),
    );
    const { runtime } = createRuntime({ engine });
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.onTurnEvent("server-1", "agent-1", "turn_started");
    vi.mocked(engine.play).mockClear();
    playResolvers.length = 0;

    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({
        id: "chunk-0",
        groupId: "group-1",
        chunkIndex: 0,
        isLastChunk: false,
      }),
    );
    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({
        id: "chunk-1",
        groupId: "group-1",
        chunkIndex: 1,
        isLastChunk: true,
      }),
    );

    await vi.waitFor(() => {
      expect(engine.play).toHaveBeenCalledTimes(1);
    });
    expect(adapter.audioPlayed).not.toHaveBeenCalled();

    playResolvers.shift()!(0.1);
    await vi.waitFor(() => {
      expect(adapter.audioPlayed).toHaveBeenCalledWith("chunk-0");
      expect(engine.play).toHaveBeenCalledTimes(2);
    });

    playResolvers.shift()!(0.1);
    await vi.waitFor(() => {
      expect(adapter.audioPlayed).toHaveBeenCalledWith("chunk-1");
      expect(runtime.getSnapshot().phase).toBe("waiting");
    });
  });

  it("leaves playback phase unchanged after assistant playback while the turn is still active", async () => {
    const adapter = createSessionAdapter();
    const { runtime, engine } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.onTurnEvent("server-1", "agent-1", "turn_started");
    runtime.onAssistantAudioStarted("server-1");
    runtime.onAssistantAudioFinished("server-1");

    expect(runtime.getSnapshot().phase).toBe("waiting");
    await vi.advanceTimersByTimeAsync(THINKING_TONE_MIN_SILENCE_MS);
    expect(engine.play).toHaveBeenCalled();
  });

  it("starts the thinking tone once the wait for a reply outlasts an inter-segment gap", async () => {
    const adapter = createSessionAdapter();
    const { runtime, engine } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.onTurnEvent("server-1", "agent-1", "turn_started");

    expect(runtime.getSnapshot().phase).toBe("waiting");
    await vi.advanceTimersByTimeAsync(THINKING_TONE_MIN_SILENCE_MS - 1);
    expect(engine.play).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(engine.play).toHaveBeenCalled();
  });

  it("never starts the thinking tone while the host setting is off", async () => {
    const adapter = createSessionAdapter();
    const { runtime, engine } = createRuntime();
    runtime.registerSession(adapter);
    runtime.setThinkingSoundEnabled(false);

    await runtime.startVoice("server-1", "agent-1");
    runtime.onTurnEvent("server-1", "agent-1", "turn_started");

    expect(runtime.getSnapshot().phase).toBe("waiting");
    await vi.advanceTimersByTimeAsync(THINKING_TONE_MIN_SILENCE_MS * 5);
    expect(engine.play).not.toHaveBeenCalled();
  });

  it("stops a playing thinking tone, and stays quiet, when the setting is switched off", async () => {
    const adapter = createSessionAdapter();
    let resolvePlay!: (duration: number) => void;
    const engine = createAudioEngineMock();
    vi.mocked(engine.play).mockImplementation(
      () =>
        new Promise<number>((resolve) => {
          resolvePlay = resolve;
        }),
    );
    const { runtime } = createRuntime({ engine });
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.onTurnEvent("server-1", "agent-1", "turn_started");
    await vi.advanceTimersByTimeAsync(THINKING_TONE_MIN_SILENCE_MS);
    expect(engine.play).toHaveBeenCalledTimes(1);
    expect(vi.mocked(engine.play).mock.calls[0][1]?.aborted).toBe(false);

    runtime.setThinkingSoundEnabled(false);

    expect(vi.mocked(engine.play).mock.calls[0][1]?.aborted).toBe(true);
    resolvePlay(0.1);
    await vi.advanceTimersByTimeAsync(THINKING_TONE_MIN_SILENCE_MS * 5);
    expect(engine.play).toHaveBeenCalledTimes(1);
  });

  it("starts the thinking tone when the setting is switched on during the wait", async () => {
    const adapter = createSessionAdapter();
    const { runtime, engine } = createRuntime();
    runtime.registerSession(adapter);
    runtime.setThinkingSoundEnabled(false);

    await runtime.startVoice("server-1", "agent-1");
    runtime.onTurnEvent("server-1", "agent-1", "turn_started");
    await vi.advanceTimersByTimeAsync(THINKING_TONE_MIN_SILENCE_MS * 2);
    expect(engine.play).not.toHaveBeenCalled();

    runtime.setThinkingSoundEnabled(true);
    await vi.advanceTimersByTimeAsync(THINKING_TONE_MIN_SILENCE_MS);
    expect(engine.play).toHaveBeenCalledTimes(1);
  });

  it("does not restart the thinking tone from local detection jitter while waiting", async () => {
    const adapter = createSessionAdapter();
    let resolvePlay!: (duration: number) => void;
    const engine = createAudioEngineMock();
    vi.mocked(engine.play).mockImplementation(
      () =>
        new Promise<number>((resolve) => {
          resolvePlay = resolve;
        }),
    );
    const { runtime } = createRuntime({ engine });
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.onTurnEvent("server-1", "agent-1", "turn_started");

    expect(runtime.getSnapshot().phase).toBe("waiting");
    await vi.advanceTimersByTimeAsync(THINKING_TONE_MIN_SILENCE_MS);
    expect(engine.play).toHaveBeenCalledTimes(1);
    vi.mocked(engine.stop).mockClear();
    vi.mocked(engine.clearQueue).mockClear();

    runtime.handleCaptureVolume(REALTIME_VOICE_VAD_CONFIG.volumeThreshold + 0.05);
    runtime.handleCaptureVolume(0);

    expect(engine.stop).not.toHaveBeenCalled();
    expect(engine.clearQueue).not.toHaveBeenCalled();
    expect(engine.play).toHaveBeenCalledTimes(1);

    runtime.onServerSpeechStateChanged("server-1", true);

    expect(engine.stop).not.toHaveBeenCalled();
    expect(engine.clearQueue).not.toHaveBeenCalled();
    expect(vi.mocked(engine.play).mock.calls[0][1]?.aborted).toBe(true);

    resolvePlay(0.1);
  });

  it("does not play the thinking tone in the gap between two segments of one reply", async () => {
    const adapter = createSessionAdapter();
    const engine = createAudioEngineMock();
    const played: string[] = [];
    vi.mocked(engine.play).mockImplementation(async (source: { type: string }) => {
      played.push(source.type);
      return 0.1;
    });
    const { runtime } = createRuntime({ engine });
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.onTurnEvent("server-1", "agent-1", "turn_started");

    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({
        id: "seg-1-chunk-0",
        groupId: "seg-1",
        chunkIndex: 0,
        isLastChunk: true,
      }),
    );
    await vi.waitFor(() => {
      expect(runtime.getSnapshot().phase).toBe("waiting");
    });

    await vi.advanceTimersByTimeAsync(400);

    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({
        id: "seg-2-chunk-0",
        groupId: "seg-2",
        chunkIndex: 0,
        isLastChunk: true,
      }),
    );
    await vi.waitFor(() => {
      expect(played).toContain(SEGMENT_MIME_TYPE);
    });

    const replyStart = played.indexOf(SEGMENT_MIME_TYPE);
    expect(replyStart).toBeGreaterThanOrEqual(0);
    expect(played.slice(replyStart).filter((type) => type === CUE_MIME_TYPE)).toEqual([]);
  });

  it("returns to listening after assistant playback once the turn is complete", async () => {
    const adapter = createSessionAdapter();
    const { runtime, engine } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.onTurnEvent("server-1", "agent-1", "turn_started");
    await vi.advanceTimersByTimeAsync(THINKING_TONE_MIN_SILENCE_MS);
    runtime.onAssistantAudioStarted("server-1");
    runtime.onTurnEvent("server-1", "agent-1", "turn_completed");
    runtime.onAssistantAudioFinished("server-1");

    expect(runtime.getSnapshot().phase).toBe("listening");
    expect(engine.play).toHaveBeenCalled();
  });

  it("keeps local volume alone non-authoritative for playback interruption", async () => {
    const adapter = createSessionAdapter();
    const { runtime, engine } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.onTurnEvent("server-1", "agent-1", "turn_started");
    runtime.onAssistantAudioStarted("server-1");
    vi.mocked(engine.stop).mockClear();
    vi.mocked(engine.clearQueue).mockClear();

    runtime.handleCaptureVolume(0.5);
    expect(runtime.getTelemetrySnapshot().isSpeaking).toBe(false);
    expect(adapter.abortRequest).not.toHaveBeenCalled();
    expect(runtime.getSnapshot().phase).toBe("playing");
  });

  it("keeps the meter white state driven by server speech detection", async () => {
    const adapter = createSessionAdapter();
    const { runtime } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.handleCaptureVolume(0.7);

    expect(runtime.getTelemetrySnapshot()).toMatchObject({
      volume: expect.any(Number),
      isSpeaking: false,
    });

    runtime.onServerSpeechStateChanged("server-1", true);
    expect(runtime.getTelemetrySnapshot().isSpeaking).toBe(true);

    runtime.onServerSpeechStateChanged("server-1", false);
    expect(runtime.getTelemetrySnapshot().isSpeaking).toBe(false);
  });

  it("stops assistant playback immediately when server speech starts", async () => {
    const adapter = createSessionAdapter();
    const { runtime, engine } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.onAssistantAudioStarted("server-1");

    runtime.onServerSpeechStateChanged("server-1", true);

    expect(engine.stop).toHaveBeenCalled();
    expect(engine.clearQueue).toHaveBeenCalled();
    expect(adapter.setAssistantAudioPlaying).toHaveBeenCalledWith(false);
    expect(runtime.getTelemetrySnapshot().isSpeaking).toBe(true);
  });

  it("a wake while the agent speaks stops its voice here and tells the host", async () => {
    const adapter = createSessionAdapter();
    const { runtime, engine } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.onAssistantAudioStarted("server-1");
    vi.mocked(engine.stop).mockClear();

    runtime.wake("double_tap");

    expect(engine.stop).toHaveBeenCalled();
    expect(engine.clearQueue).toHaveBeenCalled();
    expect(adapter.setAssistantAudioPlaying).toHaveBeenCalledWith(false);
    expect(adapter.wake).toHaveBeenCalledWith("double_tap");
  });

  it("a wake with nothing playing leaves the player alone", async () => {
    const adapter = createSessionAdapter();
    const { runtime, engine } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    vi.mocked(engine.stop).mockClear();

    runtime.wake("tap");

    expect(engine.stop).not.toHaveBeenCalled();
    expect(adapter.wake).toHaveBeenCalledWith("tap");
  });

  it("drops queued voice chunks that arrive after server speech interrupts playback", async () => {
    const adapter = createSessionAdapter();
    const { runtime, engine } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    runtime.onTurnEvent("server-1", "agent-1", "turn_started");
    vi.mocked(engine.play).mockClear();

    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({
        id: "chunk-0",
        groupId: "group-1",
        chunkIndex: 0,
        isLastChunk: false,
      }),
    );
    await vi.waitFor(() => {
      expect(engine.play).toHaveBeenCalledTimes(1);
    });

    runtime.onServerSpeechStateChanged("server-1", true);
    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({
        id: "chunk-1",
        groupId: "group-1",
        chunkIndex: 1,
        isLastChunk: true,
      }),
    );

    expect(engine.stop).toHaveBeenCalled();
    expect(engine.clearQueue).toHaveBeenCalled();
    expect(vi.mocked(adapter.audioPlayed).mock.calls.flat()).not.toContain("chunk-1");
  });

  it("keeps the composer in voice mode until cleanup completes", async () => {
    const { runtime } = createRuntime();
    runtime.registerSession(createSessionAdapter());
    await runtime.startVoice("server-1", "agent-1");

    const stopping = runtime.stopVoice();
    expect(runtime.isVoiceModeForAgent("server-1", "agent-1")).toBe(true);
    await stopping;
    expect(runtime.isVoiceModeForAgent("server-1", "agent-1")).toBe(false);
  });

  it("clears speech telemetry as soon as shutdown begins", async () => {
    const { runtime } = createRuntime();
    runtime.registerSession(createSessionAdapter());
    await runtime.startVoice("server-1", "agent-1");
    runtime.onServerSpeechStateChanged("server-1", true);

    const stopping = runtime.stopVoice();
    runtime.onServerSpeechStateChanged("server-1", false);
    runtime.handleCaptureVolume(0.7);
    expect(runtime.getTelemetrySnapshot()).toMatchObject({
      isSpeaking: false,
      segmentDuration: 0,
      volume: 0,
    });
    await stopping;
  });

  it("ignores reconnect completion during shutdown", async () => {
    const { runtime } = createRuntime();
    const adapter = createSessionAdapter();
    runtime.registerSession(adapter);
    await runtime.startVoice("server-1", "agent-1");
    const reconnect = Promise.withResolvers<void>();
    const disable = Promise.withResolvers<void>();
    adapter.setVoiceMode = (enabled) => (enabled ? reconnect.promise : disable.promise);
    runtime.updateSessionConnection("server-1", false);
    runtime.updateSessionConnection("server-1", true);

    const stopping = runtime.stopVoice();
    reconnect.resolve();
    await vi.advanceTimersByTimeAsync(0);
    runtime.handleCapturePcm(new Uint8Array(32));
    expect(adapter.sendVoiceAudioChunk).not.toHaveBeenCalled();
    expect(runtime.getSnapshot().isVoiceSwitching).toBe(true);
    disable.resolve();
    await stopping;
  });

  it("acknowledges audio without playing it during shutdown", async () => {
    const { runtime, engine } = createRuntime();
    const adapter = createSessionAdapter();
    runtime.registerSession(adapter);
    await runtime.startVoice("server-1", "agent-1");

    const stopping = runtime.stopVoice();
    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({
        id: "late",
        groupId: "group",
        chunkIndex: 0,
        isLastChunk: false,
      }),
    );
    await stopping;
    expect(adapter.audioPlayed).toHaveBeenCalledWith("late");
    expect(engine.play).not.toHaveBeenCalled();

    await runtime.startVoice("server-1", "agent-1");
    runtime.handleAudioOutput(
      "server-1",
      createAudioPayload({
        id: "next",
        groupId: "next",
        chunkIndex: 0,
        isLastChunk: true,
      }),
    );
    await vi.waitFor(() => expect(adapter.audioPlayed).toHaveBeenCalledWith("next"));
  });

  it("keeps the thinking tone silent when events arrive during shutdown", async () => {
    const { runtime, engine } = createRuntime();
    runtime.registerSession(createSessionAdapter());
    await runtime.startVoice("server-1", "agent-1");

    const stopping = runtime.stopVoice();
    runtime.onTranscriptionResult("server-1", "hello");
    runtime.onTurnEvent("server-1", "agent-1", "turn_started");
    await stopping;

    expect(runtime.getSnapshot().phase).toBe("disabled");
    await vi.advanceTimersByTimeAsync(10_000);
    expect(engine.play).not.toHaveBeenCalled();
  });

  it("authoritatively stops and suppresses later voice audio", async () => {
    const adapter = createSessionAdapter();
    const { runtime, engine } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    await runtime.stopVoice();

    expect(adapter.setVoiceMode).toHaveBeenLastCalledWith(false);
    expect(engine.stopCapture).toHaveBeenCalled();
    expect(runtime.getSnapshot().phase).toBe("disabled");
    expect(runtime.shouldPlayVoiceAudio("server-1")).toBe(false);
  });

  it("releases the microphone and wake lock when the daemon rejects stopping voice mode", async () => {
    const adapter = createSessionAdapter();
    const { runtime, engine, deactivateKeepAwake } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    vi.mocked(adapter.setVoiceMode).mockRejectedValue(new Error("socket closed"));

    await expect(runtime.stopVoice()).rejects.toThrow("socket closed");

    expect(engine.stopCapture).toHaveBeenCalled();
    expect(deactivateKeepAwake).toHaveBeenCalled();
    expect(runtime.getSnapshot().phase).toBe("disabled");
  });

  it("rolls daemon voice mode back when capture fails after enabling it", async () => {
    const adapter = createSessionAdapter();
    const engine = createAudioEngineMock();
    vi.mocked(engine.startCapture).mockRejectedValue(new Error("audio focus unavailable"));
    const { runtime } = createRuntime({ engine });
    runtime.registerSession(adapter);

    await expect(runtime.startVoice("server-1", "agent-1")).rejects.toThrow(
      "audio focus unavailable",
    );

    expect(adapter.setVoiceMode).toHaveBeenNthCalledWith(1, true, "agent-1", undefined);
    expect(adapter.setVoiceMode).toHaveBeenNthCalledWith(2, false);
    expect(runtime.getSnapshot().phase).toBe("disabled");
  });

  it("returns an explicit not-ready error when the adapter is missing", async () => {
    const { runtime } = createRuntime();
    await expect(runtime.startVoice("server-1", "agent-1")).rejects.toThrow(
      "Voice runtime is not ready for host server-1",
    );
  });

  it("resyncs voice mode after connection recovers", async () => {
    const adapter = createSessionAdapter();
    const { runtime } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    vi.mocked(adapter.setVoiceMode).mockClear();

    runtime.updateSessionConnection("server-1", false);
    runtime.updateSessionConnection("server-1", true);
    await Promise.resolve();

    expect(adapter.setVoiceMode).toHaveBeenCalledWith(true, "agent-1");
  });

  it("tells the host what the capture used at each voice start, and again after a reconnect", async () => {
    const capture = {
      source: "voice_communication",
      route: "phone",
      echoCanceler: { state: "on" },
      noiseSuppressor: { state: "off", wasOn: true },
      gainControl: { state: "unavailable" },
    };
    const engine = { ...createAudioEngineMock(), captureInfo: vi.fn().mockReturnValue(capture) };
    const adapter = createSessionAdapter();
    const { runtime } = createRuntime({ engine });
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");
    expect(adapter.reportCapture).toHaveBeenCalledTimes(1);
    expect(adapter.reportCapture).toHaveBeenCalledWith(capture);

    runtime.updateSessionConnection("server-1", false);
    runtime.updateSessionConnection("server-1", true);
    await vi.waitFor(() => expect(adapter.reportCapture).toHaveBeenCalledTimes(2));
  });

  it("reports no capture where the engine cannot say what it used", async () => {
    const adapter = createSessionAdapter();
    const { runtime } = createRuntime();
    runtime.registerSession(adapter);

    await runtime.startVoice("server-1", "agent-1");

    expect(adapter.reportCapture).not.toHaveBeenCalled();
  });

  it("does not emit when the snapshot is unchanged", async () => {
    const adapter = createSessionAdapter();
    const { runtime } = createRuntime();
    runtime.registerSession(adapter);
    await runtime.startVoice("server-1", "agent-1");

    const listener = vi.fn();
    const unsubscribe = runtime.subscribe(listener);

    runtime.handleCaptureVolume(0);
    runtime.handleCaptureVolume(0);

    expect(listener).not.toHaveBeenCalled();
    unsubscribe();
  });
});

describe("voice runtime: Hey Jarvis", () => {
  function createFakeDetector() {
    let options: WakeWordDetectorOptions | null = null;
    const detector: WakeWordDetector = {
      start: vi.fn(async (next: WakeWordDetectorOptions) => {
        options = next;
        return true;
      }),
      stop: vi.fn(() => {
        options = null;
      }),
      feed: vi.fn(),
      setThreshold: vi.fn(),
    };
    return {
      detector,
      running: () => options !== null,
      hit: (lagMs: number) => options!.onHit({ score: 0.9, lagMs }),
      fail: (message: string) => options!.onError(message),
    };
  }

  async function startWakeVoice() {
    const adapter = createSessionAdapter();
    const fake = createFakeDetector();
    const { runtime, engine } = createRuntime({ wakeWordDetector: fake.detector });
    runtime.registerSession(adapter);
    runtime.setWakeWordSettings("server-1", { enabled: true, threshold: 0.3 });
    await runtime.startVoice("server-1", "agent-1");
    runtime.onListenStateChanged("server-1", { state: "listening", mode: "wake" });
    await Promise.resolve();
    return { adapter, fake, runtime, engine };
  }

  it("a detector failure is reported to the host and voice keeps running", async () => {
    const { adapter, fake, runtime } = await startWakeVoice();

    fake.fail("score: java.lang.NoClassDefFoundError: ai.onnxruntime.TensorInfo");

    expect(adapter.reportWakeWordError).toHaveBeenCalledWith(
      "score: java.lang.NoClassDefFoundError: ai.onnxruntime.TensorInfo",
    );
    expect(fake.running()).toBe(false);
    expect(runtime.getSnapshot().isVoiceMode).toBe(true);
  });

  it("runs only on a host with the mic flow and the switch on", async () => {
    const { fake, runtime } = await startWakeVoice();
    expect(fake.detector.start).toHaveBeenCalledWith(expect.objectContaining({ threshold: 0.3 }));
    expect(fake.running()).toBe(true);

    runtime.setWakeWordSettings("server-1", { enabled: false, threshold: 0.3 });
    expect(fake.running()).toBe(false);
  });

  it("sends no audio while the mic sleeps, then wakes the host and sends what followed the wake word", async () => {
    const { adapter, fake, runtime } = await startWakeVoice();
    runtime.onListenStateChanged("server-1", { state: "waiting_for_wake", mode: "wake" });
    vi.mocked(adapter.sendVoiceAudioChunk).mockClear();

    runtime.handleCapturePcm(new Uint8Array(32 * 1000)); // "Hey Jarvis"
    runtime.handleCapturePcm(new Uint8Array(32 * 600)); // "list chats", partly
    expect(adapter.sendVoiceAudioChunk).not.toHaveBeenCalled();
    expect(fake.detector.feed).toHaveBeenCalledTimes(2);

    fake.hit(600);

    expect(adapter.wake).toHaveBeenCalledWith("wake_word");
    expect(adapter.sendVoiceAudioChunk).toHaveBeenCalledTimes(1);
    runtime.handleCapturePcm(new Uint8Array(32 * 100));
    expect(adapter.sendVoiceAudioChunk).toHaveBeenCalledTimes(2);
  });

  it("a hit while the agent speaks stops its voice at once and wakes the host", async () => {
    const { adapter, engine, fake, runtime } = await startWakeVoice();
    runtime.onAssistantAudioStarted("server-1");

    fake.hit(100);

    expect(engine.stop).toHaveBeenCalled();
    expect(engine.clearQueue).toHaveBeenCalled();
    expect(adapter.setAssistantAudioPlaying).toHaveBeenLastCalledWith(false);
    expect(adapter.wake).toHaveBeenCalledWith("wake_word");
  });

  it("stops listening for the wake word when the mic is muted", async () => {
    const { fake, runtime } = await startWakeVoice();

    runtime.toggleMute();

    expect(fake.running()).toBe(false);
  });

  it("stops listening for the wake word when voice ends", async () => {
    const { fake, runtime } = await startWakeVoice();

    await runtime.stopVoice();

    expect(fake.running()).toBe(false);
  });
});
