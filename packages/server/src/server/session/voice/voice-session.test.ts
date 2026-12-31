import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import type { VoiceSpeakHandler } from "../../voice-types.js";
import { EventEmitter } from "node:events";
import pino from "pino";
import { afterEach, describe, expect, test, vi } from "vitest";

import { createTempDir } from "../../../test-utils/temp-dir.js";
import { VoiceSession, type VoiceArrival, type VoiceSessionHost } from "./voice-session.js";
import { OVER_REMINDER_MS, SHORT_WORD_CONFIRM_MS, VOICE_SEND_HOLD_MS } from "./send-gate.js";
import { sendCuePcm, wakeCuePcm } from "./send-cue.js";
import { MIN_WAKE_WINDOW_MS, WINDOW_CLOSE_GRACE_MS, type VoiceListenMode } from "./mic-flow.js";
import type { VoiceSendMode } from "./send-words.js";
import type { VoiceChatProject } from "@getpaseo/protocol/voice/chat-directory";
import { findHostMatches, type VoiceHostChats } from "@getpaseo/protocol/voice/chat-match";
import {
  createVoiceNavMemory,
  type VoiceFindChatsAnswer,
  type VoiceFindChatsQuery,
  type VoiceNavMemory,
} from "./voice-navigate.js";
import { SIDE_HELPER_TIMEOUT_MS, SIDE_HELPER_WAIT_MS } from "./voice-side-helper.js";
import { SIDE_TOPIC_FOLLOW_UP_MS, SIDE_TOPIC_NEW_SPEECH } from "./voice-side-topic.js";
import type { VoiceMediaPick } from "./voice-attach-media.js";
import type { UploadedFileAttachment } from "@getpaseo/protocol/messages";
import {
  HELPER_CONFIRM_SILENCE_MS,
  type SideHelperReply,
  type VoiceHelperAction,
} from "./voice-helper-actions.js";
import type { ManagedAgent } from "../../agent/agent-manager.js";
import type { AgentPermissionRequest, AgentSessionConfig } from "../../agent/agent-sdk-types.js";
import { answerFromToolPolicy } from "../../agent/tool-policy.js";
import type { VoiceTraceAudio, VoiceTraceRecord, VoiceTraceStore } from "./voice-trace.js";
import type { SpokenTextCleaner, VoiceCleanupContext } from "./voice-cleanup.js";
import { VoiceTermsService } from "../../speech/voice-term-candidates.js";
import { VoiceTermsStore } from "../../speech/voice-terms.js";
import { buildVoiceModeToolPolicy } from "../../voice-config.js";
import type { ToolPolicy } from "@getpaseo/protocol/agent-types";
import type { SessionOutboundMessage } from "../../messages.js";
import type {
  SpeechToTextProvider,
  TextToSpeechProvider,
  StreamingTranscriptionCommittedEvent,
  StreamingTranscriptionEvent,
  StreamingTranscriptionSession,
} from "../../speech/speech-provider.js";
import type {
  TurnDetectionProvider,
  TurnDetectionSession,
} from "../../speech/turn-detection-provider.js";

const VOICE_AGENT_ID = "11111111-1111-4111-8111-111111111111";

class FakeVoiceTurnDetectionSession extends EventEmitter implements TurnDetectionSession {
  public readonly requiredSampleRate = 16000;

  async connect(): Promise<void> {}

  /** PCM chunks the detector heard; a sleeping mic adds none. */
  appendedChunks = 0;
  appendPcm16(_chunk: Buffer): void {
    this.appendedChunks += 1;
  }

  flush(): void {}
  readonly confirmWindows: Array<number | null> = [];
  setSpeechConfirmMs(ms: number | null): void {
    this.confirmWindows.push(ms);
  }
  readonly smartEndStates: boolean[] = [];
  setSmartEnd(enabled: boolean): void {
    this.smartEndStates.push(enabled);
  }
  reset(): void {}
  close(): void {}
}

class FakeVoiceSttSession extends EventEmitter implements StreamingTranscriptionSession {
  public readonly requiredSampleRate = 16000;
  public commitCount = 0;

  async connect(): Promise<void> {}

  appendPcm16(_pcm16le: Buffer): void {}

  commit(): void {
    this.commitCount += 1;
  }

  clear(): void {}
  close(): void {}

  emitCommitted(event: StreamingTranscriptionCommittedEvent): void {
    this.emit("committed", event);
  }

  emitTranscript(event: StreamingTranscriptionEvent): void {
    this.emit("transcript", event);
  }
}

interface FakeVoiceHost extends VoiceSessionHost {
  readonly emitted: SessionOutboundMessage[];
  readonly spokenInput: Array<{ agentId: string; text: string }>;
  /** Words put in a chat's message box (`saveSpokenDraft`). */
  readonly drafts: Array<{ agentId: string; text: string }>;
  readonly reloadedAgentIds: string[];
  readonly speakToolReady: boolean[];
  readonly reloads: Array<Partial<AgentSessionConfig>>;
  /** Starts or ends the agent's run; ending it releases every waitForAgentIdle. */
  setRunActive(active: boolean): void;
  /** What `listVoiceChats` returns. */
  chats: VoiceChatProject[];
  /** Attachments sent with each spoken message, in order. */
  readonly spokenAttachments: Array<UploadedFileAttachment[] | undefined>;
  /** Pickers the session asked the app to open; `answer` closes one. */
  readonly mediaPicks: Array<{ agentId: string; answer: (pick: VoiceMediaPick | null) => void }>;
}

function createFakeHost(): FakeVoiceHost {
  const emitted: SessionOutboundMessage[] = [];
  const spokenInput: Array<{ agentId: string; text: string }> = [];
  const drafts: Array<{ agentId: string; text: string }> = [];
  const reloadedAgentIds: string[] = [];
  const speakToolReady: boolean[] = [];
  const reloads: Array<Partial<AgentSessionConfig>> = [];
  const spokenAttachments: Array<UploadedFileAttachment[] | undefined> = [];
  const mediaPicks: FakeVoiceHost["mediaPicks"] = [];
  const idleWaiters: Array<() => void> = [];
  let runActive = false;
  const host: FakeVoiceHost = {
    emitted,
    spokenInput,
    drafts,
    reloadedAgentIds,
    speakToolReady,
    reloads,
    spokenAttachments,
    mediaPicks,
    setRunActive: (active) => {
      runActive = active;
      if (!active) for (const release of idleWaiters.splice(0)) release();
    },
    emit: (msg) => {
      emitted.push(msg);
    },
    loadAgent: async (agentId) =>
      ({
        id: agentId,
        provider: "omp",
        config: { systemPrompt: undefined },
      }) as unknown as ManagedAgent,
    rewriteClosedAgentConfig: async () => {},
    reloadAgentSession: async (agentId, overrides) => {
      reloadedAgentIds.push(agentId);
      reloads.push(overrides);
      return { id: agentId } as unknown as ManagedAgent;
    },
    respondToPermission: async () => {},
    sendSpokenInput: async (agentId, text, options) => {
      spokenInput.push({ agentId, text });
      spokenAttachments.push(options.attachments);
      speakToolReady.push(options.speakToolReady);
    },
    saveSpokenDraft: async (agentId, text) => {
      drafts.push({ agentId, text });
    },
    interruptAgentIfRunning: vi.fn(async () => {}),
    hasActiveAgentRun: () => runActive,
    waitForAgentIdle: (_agentId, signal) =>
      new Promise<void>((resolve) => {
        idleWaiters.push(resolve);
        signal?.addEventListener("abort", () => resolve(), { once: true });
      }),
    chats: [],
    listVoiceChats: async () => host.chats,
    describeSpokenContext: async () => ({ chatTitle: "Login bug", workspaceName: "paseo" }),
    pickMedia: (agentId) =>
      new Promise((resolve) => {
        mediaPicks.push({ agentId, answer: resolve });
      }),
  };
  return host;
}

function createVoiceSession(
  tts: TextToSpeechProvider | null = null,
  options: {
    sendMode?: () => VoiceSendMode;
    sendBeep?: () => boolean;
    noTextWarning?: () => boolean;
    smartEnd?: () => boolean;
    navMemory?: VoiceNavMemory;
    listenMode?: () => VoiceListenMode;
    replyWindowMs?: () => number;
    trace?: VoiceTraceStore;
    cleanup?: SpokenTextCleaner;
    terms?: VoiceTermsService;
  } = {},
) {
  let speakHandler: VoiceSpeakHandler | undefined;
  const detector = new FakeVoiceTurnDetectionSession();
  const sttSession = new FakeVoiceSttSession();
  const sttSessionParams: Array<Parameters<SpeechToTextProvider["createSession"]>[0]> = [];
  const stt: SpeechToTextProvider = {
    id: "local",
    createSession: vi.fn((params) => {
      sttSessionParams.push(params);
      return sttSession;
    }),
  };
  const turnDetection: TurnDetectionProvider = {
    id: "local",
    createSession: vi.fn(() => detector),
  };
  const host = createFakeHost();
  const voiceSession = new VoiceSession({
    host,
    logger: pino({ level: "silent" }),
    sessionId: "voice-session-test",
    sttLanguage: "en",
    tts,
    voiceBridge: {
      registerVoiceSpeakHandler: (_id, handler) => {
        speakHandler = handler;
      },
    },
    stt,
    voice: {
      turnDetection,
      sendMode: options.sendMode,
      sendBeep: options.sendBeep,
      noTextWarning: options.noTextWarning,
      smartEnd: options.smartEnd,
      listenMode: options.listenMode,
      replyWindowMs: options.replyWindowMs,
      trace: options.trace,
      cleanup: options.cleanup,
      terms: options.terms,
    },
    navMemory: options.navMemory,
  });
  return {
    voiceSession,
    detector,
    sttSession,
    sttSessionParams,
    host,
    speak: (args: Parameters<VoiceSpeakHandler>[0]) => {
      if (!speakHandler) throw new Error("Voice speak handler not registered");
      return speakHandler(args);
    },
  };
}

function isAudioOutput(message: SessionOutboundMessage): boolean {
  return message.type === "audio_output";
}

function isBeep(message: SessionOutboundMessage): boolean {
  return (
    message.type === "audio_output" && message.payload.audio === sendCuePcm().toString("base64")
  );
}

/** A TTS whose clips the tests play back at once (see `acknowledgeAudio`). */
const playedTts: TextToSpeechProvider = {
  id: "fake",
  async synthesizeSpeech() {
    return { stream: Readable.from([Buffer.from("audio")]), format: "pcm;rate=24000" };
  },
};

/** Plays every audio clip at once, as an app would after hearing it. */
function acknowledgeAudio(setup: ReturnType<typeof createVoiceSession>): void {
  const emit = setup.host.emit;
  setup.host.emit = (message) => {
    emit(message);
    if (message.type === "audio_output") setup.voiceSession.handleAudioPlayed(message.payload.id);
  };
}

function waitingOverEvents(host: FakeVoiceHost): boolean[] {
  return host.emitted.flatMap((message) =>
    message.type === "voice.waiting_over" ? [message.payload.waiting] : [],
  );
}

function spokenAnnouncements(host: FakeVoiceHost): string[] {
  return host.emitted.flatMap((message) =>
    message.type === "activity_log" && message.payload.type === "assistant"
      ? [message.payload.content]
      : [],
  );
}
async function waitForAudioOutput(host: FakeVoiceHost): Promise<void> {
  await vi.waitFor(() =>
    expect(host.emitted.filter(isAudioOutput).length).toBeGreaterThanOrEqual(1),
  );
}

/**
 * Lets the turn controller's serial queue drain. The fake STT answers at once, so a turn must not
 * emit its transcript before the previous turn's handling (and its speech_stopped) has run.
 */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i += 1) await Promise.resolve();
}

/** One spoken turn through the fake detector and STT, ending with a final transcript. */
async function sayTurn(
  detector: FakeVoiceTurnDetectionSession,
  sttSession: FakeVoiceSttSession,
  transcript: string,
  segmentId: string,
): Promise<void> {
  detector.emit("speech_started");
  await settle();
  detector.emit("speech_stopped");
  await settle();
  sttSession.emitCommitted({ segmentId, previousSegmentId: null });
  sttSession.emitTranscript({
    segmentId,
    transcript,
    isFinal: true,
    avgLogprob: -0.1,
    isLowConfidence: false,
  });
  await settle();
}

/** Keeps the trace in memory; audio is "saved" under a made-up name. */
class MemoryTraceStore implements VoiceTraceStore {
  readonly records: VoiceTraceRecord[] = [];
  readonly audio: VoiceTraceAudio[] = [];

  append(record: VoiceTraceRecord): void {
    this.records.push(record);
  }

  audioEnabled(): boolean {
    return true;
  }

  saveTurnAudio(audio: VoiceTraceAudio): string | null {
    this.audio.push(audio);
    return `${audio.turn}.wav`;
  }

  all(event: string): VoiceTraceRecord[] {
    return this.records.filter((record) => record.event === event);
  }
}

describe("VoiceSession streaming transcription", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test("an explicit abort request stops playback and interrupts the agent's run", async () => {
    const tts: TextToSpeechProvider = {
      id: "fake",
      async synthesizeSpeech() {
        return { stream: Readable.from([Buffer.from("audio")]), format: "pcm;rate=24000" };
      },
    };
    const { voiceSession, host, speak } = createVoiceSession(tts);
    host.interruptAgentIfRunning = vi.fn(async () => {});
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    const playback = speak({ text: "A spoken response." });
    try {
      await waitForAudioOutput(host);
      await voiceSession.handleAbort();
      await playback;
      expect(host.interruptAgentIfRunning).toHaveBeenCalledWith(VOICE_AGENT_ID);
    } finally {
      await voiceSession.cleanup();
      await playback.catch(() => {});
    }
  });

  test("a spoken turn during a run reaches the agent without interrupting it", async () => {
    vi.useFakeTimers();
    const { voiceSession, detector, sttSession, host } = createVoiceSession();
    host.interruptAgentIfRunning = vi.fn(async () => {});

    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    host.setRunActive(true);
    detector.emit("speech_started");
    await settle();
    detector.emit("speech_stopped");
    await settle();
    sttSession.emitCommitted({ segmentId: "segment-1", previousSegmentId: null });
    sttSession.emitTranscript({
      segmentId: "segment-1",
      transcript: "also check the logs",
      isFinal: true,
      avgLogprob: -0.1,
      isLowConfidence: false,
    });
    await settle();
    expect(host.spokenInput).toEqual([]);
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS);

    expect(host.spokenInput).toEqual([{ agentId: VOICE_AGENT_ID, text: "also check the logs" }]);
    expect(host.interruptAgentIfRunning).not.toHaveBeenCalled();

    await voiceSession.cleanup();
  });

  test("voice mode started during a run waits for the run to end before reloading the agent", async () => {
    const { voiceSession, host } = createVoiceSession();
    host.setRunActive(true);

    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    await settle();
    expect(host.reloads).toEqual([]);
    expect(host.interruptAgentIfRunning).not.toHaveBeenCalled();

    host.setRunActive(false);
    await vi.waitFor(() => expect(host.reloads).toHaveLength(1));
    expect(host.reloads[0]?.systemPrompt).toContain("Paseo voice mode is now on.");

    await voiceSession.cleanup();
  });

  test("a spoken turn before the deferred voice prompt lands is sent without the speak tool", async () => {
    vi.useFakeTimers();
    const { voiceSession, detector, sttSession, host } = createVoiceSession();
    host.setRunActive(true);
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);

    detector.emit("speech_started");
    await settle();
    detector.emit("speech_stopped");
    await settle();
    sttSession.emitCommitted({ segmentId: "segment-1", previousSegmentId: null });
    sttSession.emitTranscript({
      segmentId: "segment-1",
      transcript: "keep going",
      isFinal: true,
      avgLogprob: -0.1,
      isLowConfidence: false,
    });
    await settle();
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS);
    expect(host.speakToolReady).toEqual([false]);

    host.setRunActive(false);
    await vi.waitFor(() => expect(host.reloads).toHaveLength(1));
    await voiceSession.cleanup();
  });

  test("turning voice mode off during a run neither interrupts it nor reloads before it ends", async () => {
    const { voiceSession, host } = createVoiceSession();
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    expect(host.reloads).toHaveLength(1);
    host.setRunActive(true);

    await voiceSession.handleSetVoiceMode(false);
    expect(host.reloads).toHaveLength(1);
    expect(host.interruptAgentIfRunning).not.toHaveBeenCalled();

    host.setRunActive(false);
    await vi.waitFor(() => expect(host.reloads).toHaveLength(2));
    expect(host.reloads[1]?.systemPrompt).toContain("Paseo voice mode is now off.");
  });

  test("the agent's next spoken reply still plays after speech that produced no transcript", async () => {
    const tts: TextToSpeechProvider = {
      id: "fake",
      async synthesizeSpeech() {
        return { stream: Readable.from([Buffer.from("audio")]), format: "pcm;rate=24000" };
      },
    };
    const { voiceSession, detector, sttSession, host, speak } = createVoiceSession(tts);
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    detector.emit("speech_started");
    await settle();
    detector.emit("speech_stopped");
    await settle();
    sttSession.emitCommitted({ segmentId: "segment-1", previousSegmentId: null });
    sttSession.emitTranscript({
      segmentId: "segment-1",
      transcript: "background noise",
      isFinal: true,
      avgLogprob: -2.5,
      isLowConfidence: true,
    });
    await settle();

    const playback = speak({ text: "Still working on it." });
    try {
      await waitForAudioOutput(host);
    } finally {
      await voiceSession.cleanup();
      await playback.catch(() => {});
    }
  });

  test("session abort stops later audio even when the speak tool supplies its own signal", async () => {
    const tts: TextToSpeechProvider = {
      id: "fake",
      async synthesizeSpeech() {
        return { stream: Readable.from([Buffer.from("audio")]), format: "pcm;rate=24000" };
      },
    };
    const { voiceSession, host, speak } = createVoiceSession(tts);
    const external = new AbortController();
    let abortRequested = false;
    const emit = host.emit;
    function acknowledgeLaterAudio(message: SessionOutboundMessage) {
      emit(message);
      if (message.type === "audio_output" && abortRequested)
        voiceSession.handleAudioPlayed(message.payload.id);
    }
    host.emit = acknowledgeLaterAudio;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    const playback = speak({
      text: "First sentence. Second sentence. Third sentence.",
      signal: external.signal,
    });
    try {
      await waitForAudioOutput(host);
      abortRequested = true;
      // Voice mode sends the next sentence ahead of the confirmation, so a second segment may
      // already be out when the abort arrives. Nothing may be emitted after it.
      const emittedAtAbort = host.emitted.filter(isAudioOutput).length;
      await voiceSession.handleAbort();
      await playback;
      expect(host.emitted.filter(isAudioOutput)).toHaveLength(emittedAtAbort);
      expect(emittedAtAbort).toBeLessThanOrEqual(2);
      expect(external.signal.aborted).toBe(false);
    } finally {
      external.abort();
      await voiceSession.cleanup();
      await playback.catch(() => {});
    }
  });

  test("surfaces a refused voice-mode agent interruption", async () => {
    const { voiceSession, host } = createVoiceSession();
    host.interruptAgentIfRunning = vi.fn(async () => {
      throw new Error("active run cancellation was not acknowledged");
    });

    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);

    await expect(voiceSession.handleAbort()).rejects.toThrow(
      "active run cancellation was not acknowledged",
    );
    expect(host.interruptAgentIfRunning).toHaveBeenCalledWith(VOICE_AGENT_ID);
    expect(host.emitted).toContainEqual(
      expect.objectContaining({
        type: "activity_log",
        payload: expect.objectContaining({
          type: "error",
          content: "Voice interruption failed: active run cancellation was not acknowledged",
          metadata: { voiceAbortFailed: true },
        }),
      }),
    );

    await voiceSession.cleanup();
  });

  test("delivers the streaming final transcript to the agent exactly once", async () => {
    vi.useFakeTimers();
    const { voiceSession, detector, sttSession, host } = createVoiceSession();

    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    detector.emit("speech_started");
    await settle();
    detector.emit("speech_stopped");
    await settle();
    sttSession.emitCommitted({ segmentId: "segment-1", previousSegmentId: null });
    sttSession.emitTranscript({
      segmentId: "segment-1",
      transcript: "ship the streaming final",
      isFinal: true,
      language: "en",
      avgLogprob: -0.1,
      isLowConfidence: false,
    });
    await settle();
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS);

    expect(sttSession.commitCount).toBe(1);
    expect(host.spokenInput).toEqual([
      { agentId: VOICE_AGENT_ID, text: "ship the streaming final" },
    ]);
    expect(host.emitted).toContainEqual(
      expect.objectContaining({
        type: "transcription_result",
        payload: expect.objectContaining({
          text: "ship the streaming final",
          language: "en",
          avgLogprob: -0.1,
        }),
      }),
    );

    await voiceSession.cleanup();
  });

  test("emits an empty transcript on finalization timeout without submitting to the agent", async () => {
    vi.useFakeTimers();
    try {
      const { voiceSession, detector, sttSession, host } = createVoiceSession();

      await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
      detector.emit("speech_started");
      await settle();
      detector.emit("speech_stopped");
      await settle();
      sttSession.emitCommitted({ segmentId: "segment-1", previousSegmentId: null });

      await vi.advanceTimersByTimeAsync(10_000);
      await settle();

      expect(host.spokenInput).toEqual([]);
      expect(host.emitted).toContainEqual(
        expect.objectContaining({
          type: "transcription_result",
          payload: expect.objectContaining({ text: "" }),
        }),
      );

      await voiceSession.cleanup();
    } finally {
      vi.useRealTimers();
    }
  });

  test("filters a low-confidence streaming final without submitting to the agent", async () => {
    const { voiceSession, detector, sttSession, host } = createVoiceSession();

    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    detector.emit("speech_started");
    await settle();
    detector.emit("speech_stopped");
    await settle();
    sttSession.emitCommitted({ segmentId: "segment-1", previousSegmentId: null });
    sttSession.emitTranscript({
      segmentId: "segment-1",
      transcript: "background noise",
      isFinal: true,
      avgLogprob: -2.5,
      isLowConfidence: true,
    });
    await settle();

    expect(host.spokenInput).toEqual([]);
    expect(host.emitted).toContainEqual(
      expect.objectContaining({
        type: "transcription_result",
        payload: expect.objectContaining({
          text: "",
          avgLogprob: -2.5,
          isLowConfidence: true,
        }),
      }),
    );

    await voiceSession.cleanup();
  });

  test("plays a speak call made after a turn that ended with an empty transcript", async () => {
    vi.useFakeTimers();
    try {
      const tts: TextToSpeechProvider = {
        id: "fake",
        async synthesizeSpeech() {
          return { stream: Readable.from([Buffer.from("audio")]), format: "pcm;rate=24000" };
        },
      };
      const { voiceSession, detector, sttSession, host, speak } = createVoiceSession(tts);
      await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
      detector.emit("speech_started");
      await settle();
      detector.emit("speech_stopped");
      await settle();
      sttSession.emitCommitted({ segmentId: "segment-1", previousSegmentId: null });
      await vi.advanceTimersByTimeAsync(10_000);
      await settle();

      const playback = speak({ text: "A worker report." });
      try {
        await vi.waitFor(() => expect(host.emitted.filter(isAudioOutput)).toHaveLength(1));
      } finally {
        await voiceSession.cleanup();
        await playback.catch(() => {});
      }
    } finally {
      vi.useRealTimers();
    }
  });

  test("holds a speak call that arrives while the user is talking until the turn ends", async () => {
    const tts: TextToSpeechProvider = {
      id: "fake",
      async synthesizeSpeech() {
        return { stream: Readable.from([Buffer.from("audio")]), format: "pcm;rate=24000" };
      },
    };
    const { voiceSession, detector, sttSession, host, speak } = createVoiceSession(tts);
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    detector.emit("speech_started");
    await settle();

    const playback = speak({ text: "A worker report." });
    try {
      await settle();
      expect(host.emitted.filter(isAudioOutput)).toHaveLength(0);

      detector.emit("speech_stopped");
      await settle();
      sttSession.emitCommitted({ segmentId: "segment-1", previousSegmentId: null });
      sttSession.emitTranscript({
        segmentId: "segment-1",
        transcript: "what did the worker find",
        isFinal: true,
        language: "en",
        avgLogprob: -0.1,
        isLowConfidence: false,
      });

      // The sent message beeps first (send cue); the held speak call is the other clip.
      const isSpeech = (message: SessionOutboundMessage) =>
        isAudioOutput(message) && !isBeep(message);
      await vi.waitFor(() => expect(host.emitted.filter(isSpeech)).toHaveLength(1));
    } finally {
      await voiceSession.cleanup();
      await playback.catch(() => {});
    }
  });

  test("drops a held speak call when voice mode is turned off during the user's turn", async () => {
    const tts: TextToSpeechProvider = {
      id: "fake",
      async synthesizeSpeech() {
        return { stream: Readable.from([Buffer.from("audio")]), format: "pcm;rate=24000" };
      },
    };
    const { voiceSession, detector, host, speak } = createVoiceSession(tts);
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    detector.emit("speech_started");
    await settle();

    const playback = speak({ text: "A late report." });
    try {
      await settle();
      await voiceSession.handleSetVoiceMode(false, VOICE_AGENT_ID);
      await playback.catch(() => {});
      await settle();

      expect(host.emitted.filter(isAudioOutput)).toHaveLength(0);
    } finally {
      await voiceSession.cleanup();
    }
  });

  test("a held speak call returns when its own signal aborts, without waiting for the turn to end", async () => {
    const { voiceSession, detector, host, speak } = createVoiceSession();
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    detector.emit("speech_started");
    await settle();

    const cancel = new AbortController();
    const playback = speak({ text: "A cancelled report.", signal: cancel.signal });
    try {
      await settle();
      cancel.abort();
      await playback;
      expect(host.emitted.filter(isAudioOutput)).toHaveLength(0);
    } finally {
      await voiceSession.cleanup();
    }
  });

  test("rejects set_voice_mode and cleans up voice bridge when speak capability check fails", async () => {
    const events: string[] = [];
    const host = createFakeHost();
    const reloadOptions: Array<unknown> = [];
    host.reloadAgentSession = async (_agentId, _overrides, options) => {
      reloadOptions.push(options);
      throw new Error(
        "Voice mode is unavailable for provider 'pi': the session does not expose Paseo's 'speak' tool",
      );
    };
    const voiceSession = new VoiceSession({
      host,
      logger: pino({ level: "silent" }),
      sessionId: "voice-capability-reject-test",
      sttLanguage: "en",
      tts: null,
      stt: { id: "local", createSession: vi.fn(() => new FakeVoiceSttSession()) },
      voice: {
        turnDetection: {
          id: "local",
          createSession: vi.fn(() => new FakeVoiceTurnDetectionSession()),
        },
      },
      voiceBridge: {
        registerVoiceSpeakHandler: (id) => events.push(`register-speak:${id}`),
        unregisterVoiceSpeakHandler: (id) => events.push(`unregister-speak:${id}`),
        registerVoiceCallerContext: (id) => events.push(`register-ctx:${id}`),
        unregisterVoiceCallerContext: (id) => events.push(`unregister-ctx:${id}`),
      },
    });

    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, "req-voice-1");

    expect(reloadOptions).toEqual([{ requireVoiceSpeak: true }]);
    expect(events).toEqual([
      `register-speak:${VOICE_AGENT_ID}`,
      `register-ctx:${VOICE_AGENT_ID}`,
      `unregister-speak:${VOICE_AGENT_ID}`,
      `unregister-ctx:${VOICE_AGENT_ID}`,
    ]);
    expect(voiceSession.isActiveForAgent(VOICE_AGENT_ID)).toBe(false);
    expect(host.emitted).toContainEqual({
      type: "set_voice_mode_response",
      payload: {
        requestId: "req-voice-1",
        enabled: false,
        agentId: null,
        accepted: false,
        error:
          "Voice mode is unavailable for provider 'pi': the session does not expose Paseo's 'speak' tool",
      },
    });
  });

  test("unregisters voice bridge before reloading when disabling voice mode", async () => {
    const order: string[] = [];
    const host = createFakeHost();
    host.reloadAgentSession = async (agentId) => {
      order.push(`reload:${agentId}`);
      return { id: agentId } as unknown as ManagedAgent;
    };
    const voiceSession = new VoiceSession({
      host,
      logger: pino({ level: "silent" }),
      sessionId: "voice-disable-order-test",
      sttLanguage: "en",
      tts: null,
      stt: { id: "local", createSession: vi.fn(() => new FakeVoiceSttSession()) },
      voice: {
        turnDetection: {
          id: "local",
          createSession: vi.fn(() => new FakeVoiceTurnDetectionSession()),
        },
      },
      voiceBridge: {
        registerVoiceSpeakHandler: () => order.push("register-speak"),
        unregisterVoiceSpeakHandler: () => order.push("unregister-speak"),
        registerVoiceCallerContext: () => order.push("register-ctx"),
        unregisterVoiceCallerContext: () => order.push("unregister-ctx"),
      },
    });

    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, "req-on");
    order.length = 0;

    await voiceSession.handleSetVoiceMode(false, VOICE_AGENT_ID, "req-off");

    expect(order).toEqual(["unregister-speak", "unregister-ctx", `reload:${VOICE_AGENT_ID}`]);
  });

  const ownPolicy: ToolPolicy = {
    // The caller's own speak approval has to survive voice mode.
    preapproved: [
      { kind: "mcp", server: "paseo", tool: "speak" },
      { kind: "tool", name: "Read" },
    ],
    unmatched: "deny",
  };

  test.each([
    ["its own policy", ownPolicy],
    ["a policy left over from an unfinished voice session", buildVoiceModeToolPolicy(ownPolicy)],
  ])("preapproves speak during voice mode and restores an agent with %s", async (_, stored) => {
    const reloads: Array<Partial<AgentSessionConfig> | undefined> = [];
    const { voiceSession, host } = createVoiceSession();
    host.loadAgent = async (agentId) =>
      ({ id: agentId, config: { toolPolicy: stored } }) as unknown as ManagedAgent;
    host.reloadAgentSession = async (agentId, overrides) => {
      reloads.push(overrides);
      return { id: agentId } as unknown as ManagedAgent;
    };
    const request = (input: Partial<AgentPermissionRequest>): AgentPermissionRequest => ({
      id: "permission",
      provider: "claude",
      kind: "tool",
      name: "speak",
      ...input,
    });

    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, "req-on");
    const voicePolicy = reloads[0]?.toolPolicy;

    const speakRequests = [
      request({ name: "mcp__paseo__speak", mcp: { server: "paseo", tool: "speak" } }),
      request({ name: "speak" }),
      request({ name: "paseo_speak" }),
    ];
    for (const speak of speakRequests) {
      expect(answerFromToolPolicy(voicePolicy, speak)).toEqual({ behavior: "allow" });
    }
    expect(
      answerFromToolPolicy(
        voicePolicy,
        request({ name: "mcp__other__speak", mcp: { server: "other", tool: "speak" } }),
      ),
    ).toMatchObject({ behavior: "deny" });

    await voiceSession.handleSetVoiceMode(false, VOICE_AGENT_ID, "req-off");

    expect(reloads[1]?.toolPolicy).toEqual(ownPolicy);
  });
});

describe("VoiceSession stop words while the agent speaks", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** The agent starts saying `text` (one sentence, one clip); it plays until `finish` or a stop. */
  async function agentSays(setup: ReturnType<typeof createVoiceSession>, text: string) {
    let ended = false;
    const playback = setup.speak({ text }).finally(() => {
      ended = true;
    });
    await waitForAudioOutput(setup.host);
    const clip = setup.host.emitted.find(isAudioOutput);
    return {
      playback,
      isPlaying: () => !ended,
      finish: () => {
        if (clip?.type === "audio_output") setup.voiceSession.handleAudioPlayed(clip.payload.id);
      },
    };
  }

  // One STT segment per utterance; the controller ignores a segment it already sealed.
  let segment = 0;

  function partial(setup: ReturnType<typeof createVoiceSession>, transcript: string) {
    setup.sttSession.emitTranscript({
      segmentId: `segment-${segment}`,
      transcript,
      isFinal: false,
    });
    return settle();
  }

  async function finalTranscript(setup: ReturnType<typeof createVoiceSession>, transcript: string) {
    const segmentId = `segment-${segment}`;
    segment += 1;
    setup.detector.emit("speech_stopped");
    await settle();
    setup.sttSession.emitCommitted({ segmentId, previousSegmentId: null });
    setup.sttSession.emitTranscript({
      segmentId,
      transcript,
      isFinal: true,
      avgLogprob: -0.1,
      isLowConfidence: false,
    });
    await settle();
  }

  function appToldSpeaking(host: FakeVoiceHost): boolean {
    return host.emitted.some(
      (message) => message.type === "voice_input_state" && message.payload.isSpeaking,
    );
  }

  test("talk over its voice stops nothing, tells the app nothing, and is sent once the voice ends", async () => {
    vi.useFakeTimers();
    const trace = new MemoryTraceStore();
    const setup = createVoiceSession(playedTts, { trace });
    const { voiceSession, detector, host } = setup;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    const agent = await agentSays(setup, "The build passed on the first try.");

    detector.emit("speech_started");
    await settle();
    await partial(setup, "Turn left at the light");
    await finalTranscript(setup, "Turn left at the light.");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);

    expect(agent.isPlaying()).toBe(true);
    expect(appToldSpeaking(host)).toBe(false);
    expect(host.spokenInput).toEqual([]);
    expect(trace.all("over_voice.kept")).toEqual([
      expect.objectContaining({ words: 5, text: "Turn left at the light." }),
    ]);

    agent.finish();
    await agent.playback;
    await vi.advanceTimersByTimeAsync(1_000 + VOICE_SEND_HOLD_MS * 2);
    expect(host.spokenInput).toEqual([
      { agentId: VOICE_AGENT_ID, text: "Turn left at the light." },
    ]);
    await voiceSession.cleanup();
  });

  test("'Wait, ...' stops the voice at its first two-word partial and sends only the words after it", async () => {
    vi.useFakeTimers();
    const setup = createVoiceSession(playedTts);
    const { voiceSession, detector, host } = setup;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    host.setRunActive(true);
    const agent = await agentSays(setup, "The build passed on the first try.");

    detector.emit("speech_started");
    await settle();
    expect(detector.confirmWindows.at(-1)).toBe(SHORT_WORD_CONFIRM_MS);
    // One word alone could be the agent's echo; the next word shows it is not.
    await partial(setup, "Wait");
    expect(appToldSpeaking(host)).toBe(false);
    expect(agent.isPlaying()).toBe(true);
    await partial(setup, "Wait, run");
    expect(appToldSpeaking(host)).toBe(true);
    await agent.playback;
    expect(agent.isPlaying()).toBe(false);

    await finalTranscript(setup, "Wait, run the tests first.");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(host.spokenInput).toEqual([{ agentId: VOICE_AGENT_ID, text: "run the tests first." }]);
    expect(host.interruptAgentIfRunning).not.toHaveBeenCalled();
    await voiceSession.cleanup();
  });

  test("a bare stop word only stops the voice", async () => {
    vi.useFakeTimers();
    const setup = createVoiceSession(playedTts);
    const { voiceSession, detector, host } = setup;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    const agent = await agentSays(setup, "Here is the long summary of the change.");

    detector.emit("speech_started");
    await settle();
    await partial(setup, "Dừng lại.");
    await agent.playback;
    await finalTranscript(setup, "Dừng lại.");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(host.spokenInput).toEqual([]);
    await voiceSession.cleanup();
  });

  test("'Over, ...' stops the voice like 'wait' and sends the words after it", async () => {
    vi.useFakeTimers();
    const trace = new MemoryTraceStore();
    const setup = createVoiceSession(playedTts, { trace });
    const { voiceSession, detector, host } = setup;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    const agent = await agentSays(setup, "The build passed on the first try.");

    detector.emit("speech_started");
    await settle();
    await partial(setup, "Over, next");
    expect(appToldSpeaking(host)).toBe(true);
    await agent.playback;
    expect(trace.all("stop_word")).toEqual([
      expect.objectContaining({ phrase: "over", heard: "Over, next", heardIn: "partial" }),
    ]);

    await finalTranscript(setup, "Over, next question.");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(host.spokenInput).toEqual([{ agentId: VOICE_AGENT_ID, text: "next question." }]);
    await voiceSession.cleanup();
  });

  test("'over' in the middle of a sentence does not stop the voice", async () => {
    vi.useFakeTimers();
    const setup = createVoiceSession(playedTts);
    const { voiceSession, detector, host } = setup;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    const agent = await agentSays(setup, "The build passed on the first try.");

    detector.emit("speech_started");
    await settle();
    await partial(setup, "Move it over");
    await finalTranscript(setup, "Move it over there.");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(agent.isPlaying()).toBe(true);
    expect(appToldSpeaking(host)).toBe(false);
    expect(host.spokenInput).toEqual([]);
    agent.finish();
    await agent.playback;
    await voiceSession.cleanup();
  });

  test("a lone 'over' stops the voice and sends the talk kept under it at once", async () => {
    vi.useFakeTimers();
    const setup = createVoiceSession(playedTts);
    const { voiceSession, detector, host } = setup;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    const agent = await agentSays(setup, "Here is the long summary of the change.");

    detector.emit("speech_started");
    await settle();
    await finalTranscript(setup, "Then add a test for the parser.");
    expect(agent.isPlaying()).toBe(true);

    detector.emit("speech_started");
    await settle();
    await finalTranscript(setup, "Over.");
    await agent.playback;
    expect(agent.isPlaying()).toBe(false);
    expect(host.spokenInput).toEqual([
      { agentId: VOICE_AGENT_ID, text: "Then add a test for the parser." },
    ]);
    await voiceSession.cleanup();
  });

  test("the trace names the stop word, what was heard, and why the agent's voice stopped", async () => {
    vi.useFakeTimers();
    const trace = new MemoryTraceStore();
    const setup = createVoiceSession(playedTts, { trace });
    const { voiceSession, detector } = setup;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    const agent = await agentSays(setup, "The build passed on the first try.");

    detector.emit("speech_started");
    await settle();
    await partial(setup, "Wait, run");
    await agent.playback;

    expect(trace.all("vad.speech_start")).toEqual([
      expect.objectContaining({ agentId: VOICE_AGENT_ID, overAgentVoice: true }),
    ]);
    expect(trace.all("stop_word")).toEqual([
      expect.objectContaining({ phrase: "wait", heard: "Wait, run", heardIn: "partial" }),
    ]);
    expect(trace.all("tts.stop")).toEqual([
      expect.objectContaining({ source: "speak tool", reason: "speech detected" }),
    ]);
    await voiceSession.cleanup();
  });

  test("the agent's own words heard back are not a stop word", async () => {
    vi.useFakeTimers();
    const setup = createVoiceSession(playedTts);
    const { voiceSession, detector, host } = setup;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    const agent = await agentSays(setup, "Stop the server, then wait for the build.");

    detector.emit("speech_started");
    await settle();
    await partial(setup, "Stop the server");
    await finalTranscript(setup, "Stop the server, then wait.");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(agent.isPlaying()).toBe(true);
    expect(appToldSpeaking(host)).toBe(false);
    expect(host.spokenInput).toEqual([]);
    agent.finish();
    await agent.playback;
    await voiceSession.cleanup();
  });

  test("a bare stop word the agent's sentence also holds stops the voice once the owner stops talking", async () => {
    vi.useFakeTimers();
    const setup = createVoiceSession(playedTts);
    const { voiceSession, detector, host } = setup;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    const agent = await agentSays(setup, "Okay, stop the server first, then wait for the build.");

    detector.emit("speech_started");
    await settle();
    await partial(setup, "Stop.");
    expect(agent.isPlaying()).toBe(true);
    await finalTranscript(setup, "Stop.");
    await agent.playback;
    expect(appToldSpeaking(host)).toBe(true);
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(host.spokenInput).toEqual([]);
    await voiceSession.cleanup();
  });

  test("with no partials (a final-only STT) the stop word acts on the final transcript", async () => {
    vi.useFakeTimers();
    const setup = createVoiceSession(playedTts);
    const { voiceSession, detector, host } = setup;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    const agent = await agentSays(setup, "The build passed on the first try.");

    detector.emit("speech_started");
    await settle();
    await finalTranscript(setup, "Hold on, check the logs.");
    await agent.playback;
    expect(appToldSpeaking(host)).toBe(true);
    // The speech had already ended, so the app is not left showing it.
    const inputStates = host.emitted.filter((message) => message.type === "voice_input_state");
    expect(inputStates.at(-1)?.payload).toEqual({ isSpeaking: false });
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(host.spokenInput).toEqual([{ agentId: VOICE_AGENT_ID, text: "check the logs." }]);
    await voiceSession.cleanup();
  });

  test("words that go on after the agent finished are the reply, unless they are its echo", async () => {
    vi.useFakeTimers();
    // No send beep: an unheard beep would hold back the agent's next clip.
    const setup = createVoiceSession(playedTts, { sendBeep: () => false });
    const { voiceSession, detector, host } = setup;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);

    const first = await agentSays(setup, "Should I deploy it now?");
    detector.emit("speech_started");
    await settle();
    first.finish();
    await first.playback;
    await finalTranscript(setup, "Yes, deploy it.");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(host.spokenInput).toEqual([{ agentId: VOICE_AGENT_ID, text: "Yes, deploy it." }]);

    host.emitted.length = 0;
    const second = await agentSays(setup, "Deployed, is there anything else to do?");
    detector.emit("speech_started");
    await settle();
    second.finish();
    await second.playback;
    await finalTranscript(setup, "Anything else to do?");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(host.spokenInput).toHaveLength(1);
    await voiceSession.cleanup();
  });

  test("the agent's echo whose transcript comes after its voice ended is not a stop word", async () => {
    vi.useFakeTimers();
    const setup = createVoiceSession(playedTts, { sendBeep: () => false });
    const { voiceSession, detector, host } = setup;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    const agent = await agentSays(setup, "Okay, stop the server first, then wait for the build.");

    detector.emit("speech_started");
    await settle();
    await partial(setup, "OK, stop the");
    expect(agent.isPlaying()).toBe(true);
    agent.finish();
    await agent.playback;
    // The recognizer got the end wrong; the opening still matches what the agent said.
    await finalTranscript(setup, "OK, stop the server fist, then weight for the build.");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(appToldSpeaking(host)).toBe(false);
    expect(host.spokenInput).toEqual([]);
    await voiceSession.cleanup();
  });

  test("a wake while the agent speaks stops its voice and plays the wake cue", async () => {
    const setup = createVoiceSession(playedTts);
    const { voiceSession, host } = setup;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, undefined, { micFlow: true });
    const agent = await agentSays(setup, "Here is the long summary of the change.");

    voiceSession.handleWake("wake-word");
    await agent.playback;
    const wakeCue = wakeCuePcm().toString("base64");
    const isWakeCue = (message: SessionOutboundMessage) =>
      message.type === "audio_output" && message.payload.audio === wakeCue;
    await vi.waitFor(() => expect(host.emitted.some(isWakeCue)).toBe(true));
    await voiceSession.cleanup();
  });

  test("a wake buzzes the phone and the trace shows the cue sent and played", async () => {
    const trace = new MemoryTraceStore();
    const setup = createVoiceSession(playedTts, { trace });
    const { voiceSession, host } = setup;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, undefined, {
      micFlow: true,
      alerts: true,
    });
    const agent = await agentSays(setup, "Here is the long summary of the change.");

    voiceSession.handleWake("wake-word");
    await agent.playback;
    const wakeCue = wakeCuePcm().toString("base64");
    const isWakeCue = (message: SessionOutboundMessage) =>
      message.type === "audio_output" && message.payload.audio === wakeCue;
    await vi.waitFor(() => expect(host.emitted.some(isWakeCue)).toBe(true));
    expect(host.emitted).toContainEqual({ type: "voice.alert", payload: { kind: "wake" } });
    const [sent] = trace.all("wake.cue_sent");
    expect(sent).toBeDefined();
    voiceSession.handleAudioPlayed(String(sent.audioId));
    expect(trace.all("wake.cue_played")).toEqual([
      expect.objectContaining({ audioId: sent.audioId }),
    ]);
    await voiceSession.cleanup();
  });

  test("the trace says what the phone's capture used, only while voice is on", async () => {
    const trace = new MemoryTraceStore();
    const { voiceSession } = createVoiceSession(playedTts, { trace });
    const capture = {
      source: "voice_communication",
      route: "phone",
      echoCanceler: { state: "on", wasOn: true, control: true },
      noiseSuppressor: { state: "off", wasOn: true, control: true },
      gainControl: { state: "unavailable" },
    };

    voiceSession.handleCaptureInfo(capture);
    expect(trace.all("mic.capture")).toEqual([]);

    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    voiceSession.handleCaptureInfo(capture);
    expect(trace.all("mic.capture")).toEqual([
      expect.objectContaining({ agentId: VOICE_AGENT_ID, ...capture }),
    ]);
    expect(trace.all("mic.capture")[0]).not.toHaveProperty("turn");
    await voiceSession.cleanup();
  });

  test("the trace says when the phone's wake word failed, only while voice is on", async () => {
    const trace = new MemoryTraceStore();
    const { voiceSession } = createVoiceSession(playedTts, { trace });

    voiceSession.handleWakeWordError("score: java.lang.IllegalStateException: boom");
    expect(trace.all("wake.error")).toEqual([]);

    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    voiceSession.handleWakeWordError("score: java.lang.IllegalStateException: boom");
    expect(trace.all("wake.error")).toEqual([
      expect.objectContaining({
        agentId: VOICE_AGENT_ID,
        message: "score: java.lang.IllegalStateException: boom",
      }),
    ]);
    await voiceSession.cleanup();
  });

  test("two words over its voice are noise: ignored, never sent", async () => {
    vi.useFakeTimers();
    const trace = new MemoryTraceStore();
    const setup = createVoiceSession(playedTts, { trace });
    const { voiceSession, detector, host } = setup;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    const agent = await agentSays(setup, "The build passed on the first try.");

    detector.emit("speech_started");
    await settle();
    await finalTranscript(setup, "Yeah, okay.");
    agent.finish();
    await agent.playback;
    await vi.advanceTimersByTimeAsync(2_000 + VOICE_SEND_HOLD_MS * 2);

    expect(host.spokenInput).toEqual([]);
    expect(trace.all("turn.dropped")).toEqual([
      expect.objectContaining({ reason: "ignored: 2 words over the agent's voice" }),
    ]);
    await voiceSession.cleanup();
  });

  test("talk kept over its voice is in the trace when voice turns off first", async () => {
    vi.useFakeTimers();
    const trace = new MemoryTraceStore();
    const setup = createVoiceSession(playedTts, { trace });
    const { voiceSession, detector, host } = setup;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    const agent = await agentSays(setup, "The build passed on the first try.");

    detector.emit("speech_started");
    await settle();
    await finalTranscript(setup, "Turn left at the light.");
    await voiceSession.handleSetVoiceMode(false);
    agent.finish();
    await agent.playback;

    expect(host.spokenInput).toEqual([]);
    expect(trace.all("turn.lost")).toEqual([
      expect.objectContaining({
        reason: "voice turned off before the agent's voice ended",
        text: "Turn left at the light.",
      }),
    ]);
    await voiceSession.cleanup();
  });
});

describe("VoiceSession send words", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  test("a sent message beeps first, and 'cancel' in the hold keeps it from the agent", async () => {
    vi.useFakeTimers();
    const setup = createVoiceSession(playedTts);
    acknowledgeAudio(setup);
    const { voiceSession, detector, sttSession, host } = setup;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);

    await sayTurn(detector, sttSession, "Delete the staging database.", "segment-1");
    await vi.waitFor(() => expect(host.emitted.filter(isAudioOutput)).toHaveLength(1));
    expect(detector.confirmWindows).toEqual([SHORT_WORD_CONFIRM_MS]);

    await sayTurn(detector, sttSession, "Cancel.", "segment-2");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);

    expect(host.spokenInput).toEqual([]);
    await vi.waitFor(() => expect(spokenAnnouncements(host)).toEqual(["Cancelled."]));
    // "Cancelled." plays in the short window too: only a stop word could act on it.
    expect(detector.confirmWindows).toEqual([
      SHORT_WORD_CONFIRM_MS,
      null,
      SHORT_WORD_CONFIRM_MS,
      null,
    ]);
    await voiceSession.cleanup();
  });

  test("with the beep off the hold and 'cancel' work silently, and turning it on applies at once", async () => {
    vi.useFakeTimers();
    let beep = false;
    const setup = createVoiceSession(playedTts, { sendBeep: () => beep });
    acknowledgeAudio(setup);
    const { voiceSession, detector, sttSession, host } = setup;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);

    await sayTurn(detector, sttSession, "Delete the staging database.", "segment-1");
    expect(detector.confirmWindows).toEqual([SHORT_WORD_CONFIRM_MS]);
    await sayTurn(detector, sttSession, "Cancel.", "segment-2");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(host.spokenInput).toEqual([]);
    expect(host.emitted.some(isBeep)).toBe(false);

    await sayTurn(detector, sttSession, "Run the tests.", "segment-3");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(host.spokenInput).toEqual([{ agentId: VOICE_AGENT_ID, text: "Run the tests." }]);
    expect(host.emitted.some(isBeep)).toBe(false);

    beep = true;
    await sayTurn(detector, sttSession, "Fix the build.", "segment-4");
    await vi.waitFor(() => expect(host.emitted.some(isBeep)).toBe(true));
    await voiceSession.cleanup();
  });

  test("a talk ending in 'over' goes to the agent at once, without the word, beep or hold", async () => {
    vi.useFakeTimers();
    const trace = new MemoryTraceStore();
    const setup = createVoiceSession(playedTts, { trace });
    acknowledgeAudio(setup);
    const { voiceSession, detector, sttSession, host } = setup;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);

    await sayTurn(detector, sttSession, "Run the unit tests for the server, over.", "segment-1");
    await vi.waitFor(() =>
      expect(host.spokenInput).toEqual([
        { agentId: VOICE_AGENT_ID, text: "Run the unit tests for the server" },
      ]),
    );
    expect(host.emitted.some(isBeep)).toBe(false);
    expect(trace.all("gate.over_send")).toHaveLength(1);
    await voiceSession.cleanup();
  });

  test("talk that starts in the hold joins the held message: one long talk is one message", async () => {
    vi.useFakeTimers();
    const setup = createVoiceSession(playedTts);
    acknowledgeAudio(setup);
    const { voiceSession, detector, sttSession, host } = setup;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);

    await sayTurn(detector, sttSession, "So the thing is that I think we should", "segment-1");
    await vi.advanceTimersByTimeAsync(500);
    await sayTurn(detector, sttSession, "make a local site for the recording.", "segment-2");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);

    expect(host.spokenInput).toEqual([
      {
        agentId: VOICE_AGENT_ID,
        text: "So the thing is that I think we should make a local site for the recording.",
      },
    ]);
    expect(host.emitted.filter(isBeep)).toHaveLength(2);
    await voiceSession.cleanup();
  });

  test("the trace shows each turn: its words, the beep sent and played, the join, and the send", async () => {
    vi.useFakeTimers();
    const trace = new MemoryTraceStore();
    const setup = createVoiceSession(playedTts, { trace });
    acknowledgeAudio(setup);
    const { voiceSession, detector, sttSession } = setup;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);

    await sayTurn(detector, sttSession, "So the thing is that I think we should", "segment-1");
    await vi.advanceTimersByTimeAsync(500);
    await sayTurn(detector, sttSession, "make a local site for the recording.", "segment-2");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);

    const turns = trace.all("vad.speech_start").map((record) => record.turn);
    expect(turns).toHaveLength(2);
    expect(trace.all("stt.final")).toEqual([
      expect.objectContaining({ turn: turns[0], text: "So the thing is that I think we should" }),
      expect.objectContaining({ turn: turns[1], text: "make a local site for the recording." }),
    ]);
    // The second turn started 500 ms after the first stopped.
    expect(trace.all("vad.speech_start")[1]?.pauseMs).toBe(500);
    const sent = trace.all("beep.sent");
    expect(sent.map((record) => record.turn)).toEqual(turns);
    expect(trace.all("beep.played").map((record) => record.audioId)).toEqual(
      sent.map((record) => record.audioId),
    );
    expect(trace.all("beep.unplayed")).toEqual([]);
    expect(trace.all("gate.join")).toEqual([expect.objectContaining({ turn: turns[1] })]);
    expect(trace.all("gate.send")).toEqual([
      expect.objectContaining({ turn: turns[1], why: "hold ended" }),
    ]);
    expect(trace.all("agent.send")).toEqual([
      expect.objectContaining({
        agentId: VOICE_AGENT_ID,
        text: "So the thing is that I think we should make a local site for the recording.",
      }),
    ]);
    expect(trace.records.every((record) => record.agentId === VOICE_AGENT_ID)).toBe(true);
    await voiceSession.cleanup();
  });

  test("the trace says which provider heard each turn, and why the local model heard one", async () => {
    vi.useFakeTimers();
    const trace = new MemoryTraceStore();
    const setup = createVoiceSession(playedTts, { trace });
    acknowledgeAudio(setup);
    const { voiceSession, detector, sttSession } = setup;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);

    detector.emit("speech_started");
    await settle();
    detector.emit("speech_stopped");
    await settle();
    sttSession.emitCommitted({ segmentId: "segment-1", previousSegmentId: null });
    sttSession.emitTranscript({
      segmentId: "segment-1",
      transcript: "Heard by Parakeet.",
      isFinal: true,
      provider: "local",
      fallbackReason: "quota_exceeded",
    });
    await settle();
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    await sayTurn(detector, sttSession, "Heard by the session's provider.", "segment-2");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);

    const [first, second] = trace.all("vad.speech_start").map((record) => record.turn);
    expect(trace.all("stt.fallback")).toEqual([
      expect.objectContaining({ turn: first, reason: "quota_exceeded" }),
    ]);
    const events = trace.records.filter((record) => record.turn === first).map((r) => r.event);
    expect(events.indexOf("stt.fallback")).toBe(events.indexOf("stt.final") - 1);
    expect(trace.all("stt.final")).toEqual([
      expect.objectContaining({ turn: first, provider: "local" }),
      expect.objectContaining({ turn: second, provider: "local" }),
    ]);
    await voiceSession.cleanup();
  });

  test("a beep the app never plays shows in the trace as sent and not played", async () => {
    vi.useFakeTimers();
    const trace = new MemoryTraceStore();
    const { voiceSession, detector, sttSession } = createVoiceSession(playedTts, { trace });
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);

    await sayTurn(detector, sttSession, "Fix the login bug.", "segment-1");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(trace.all("beep.sent")).toHaveLength(1);
    expect(trace.all("beep.played")).toEqual([]);

    // The next turn stops playback, which releases the beep still waiting for its ack.
    detector.emit("speech_started");
    await settle();
    expect(trace.all("beep.unplayed")).toEqual([
      expect.objectContaining({ reason: "speech detected" }),
    ]);
    await voiceSession.cleanup();
  });

  test("over mode sends only after the word 'over', without the word", async () => {
    vi.useFakeTimers();
    const { voiceSession, detector, sttSession, host } = createVoiceSession(null, {
      sendMode: () => "over",
    });
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);

    await sayTurn(detector, sttSession, "Fix the login bug.", "segment-1");
    await sayTurn(detector, sttSession, "Then go over the tests.", "segment-2");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(host.spokenInput).toEqual([]);
    expect(detector.confirmWindows).toEqual([SHORT_WORD_CONFIRM_MS]);

    await sayTurn(detector, sttSession, "Over.", "segment-3");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS);
    expect(host.spokenInput).toEqual([
      { agentId: VOICE_AGENT_ID, text: "Fix the login bug. Then go over the tests." },
    ]);
    expect(detector.confirmWindows).toEqual([SHORT_WORD_CONFIRM_MS, null]);
    await voiceSession.cleanup();
  });

  test("over mode shows the hint, reminds once after a quiet spell, and voice off keeps the words in the message box", async () => {
    vi.useFakeTimers();
    const setup = createVoiceSession(playedTts, { sendMode: () => "over" });
    acknowledgeAudio(setup);
    const { voiceSession, detector, sttSession, host } = setup;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, undefined, { waitingOver: true });

    await sayTurn(detector, sttSession, "Reboot the Omen.", "segment-1");
    expect(waitingOverEvents(host)).toEqual([true]);
    await vi.advanceTimersByTimeAsync(OVER_REMINDER_MS * 3);
    expect(spokenAnnouncements(host)).toEqual(["Say over to send."]);

    await voiceSession.handleSetVoiceMode(false);
    expect(host.drafts).toEqual([{ agentId: VOICE_AGENT_ID, text: "Reboot the Omen." }]);
    expect(host.spokenInput).toEqual([]);
    expect(waitingOverEvents(host)).toEqual([true, false]);
    await voiceSession.cleanup();
  });

  test("smart end is told to the VAD when voice starts and re-read at every utterance, in auto mode only", async () => {
    vi.useFakeTimers();
    let smartEnd = true;
    let mode: VoiceSendMode = "auto";
    const { voiceSession, detector, sttSession } = createVoiceSession(null, {
      smartEnd: () => smartEnd,
      sendMode: () => mode,
    });
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    expect(detector.smartEndStates).toEqual([true]);

    smartEnd = false;
    await sayTurn(detector, sttSession, "Fix the login bug.", "segment-1");
    expect(detector.smartEndStates).toEqual([true, false]);

    smartEnd = true;
    mode = "over";
    await sayTurn(detector, sttSession, "Then run the tests.", "segment-2");
    // "over" mode already waits for a spoken word, so the VAD keeps its fixed rule.
    expect(detector.smartEndStates).toEqual([true, false]);

    mode = "auto";
    await sayTurn(detector, sttSession, "And the linter.", "segment-3");
    expect(detector.smartEndStates).toEqual([true, false, true]);
    await voiceSession.cleanup();
  });

  test("with smart end on, a message that ends on 'and' waits for the rest and goes as one", async () => {
    vi.useFakeTimers();
    const { voiceSession, detector, sttSession, host } = createVoiceSession(null, {
      smartEnd: () => true,
    });
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);

    await sayTurn(detector, sttSession, "Run the unit tests and", "segment-1");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS);
    expect(host.spokenInput).toEqual([]);
    await sayTurn(detector, sttSession, "tell me which ones fail.", "segment-2");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS);
    expect(host.spokenInput).toEqual([
      { agentId: VOICE_AGENT_ID, text: "Run the unit tests and tell me which ones fail." },
    ]);
    await voiceSession.cleanup();
  });

  test("turning voice off in the hold still sends the message", async () => {
    vi.useFakeTimers();
    const { voiceSession, detector, sttSession, host } = createVoiceSession();
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);

    await sayTurn(detector, sttSession, "Run the tests.", "segment-1");
    expect(host.spokenInput).toEqual([]);
    await voiceSession.handleSetVoiceMode(false);
    expect(host.spokenInput).toEqual([{ agentId: VOICE_AGENT_ID, text: "Run the tests." }]);
  });
});

describe("VoiceSession mic flow", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const PCM_CHUNK = {
    type: "voice_audio_chunk" as const,
    audio: Buffer.alloc(3200).toString("base64"),
    format: "audio/pcm;rate=16000",
  };

  function listenStates(host: FakeVoiceHost): string[] {
    return host.emitted.flatMap((message) =>
      message.type === "voice.listen_state" ? [message.payload.state] : [],
    );
  }

  function isWakeCue(message: SessionOutboundMessage): boolean {
    return (
      message.type === "audio_output" && message.payload.audio === wakeCuePcm().toString("base64")
    );
  }

  /** Sends one 100 ms chunk and returns whether the detector heard it. */
  async function chunkHeard(setup: ReturnType<typeof createVoiceSession>): Promise<boolean> {
    const before = setup.detector.appendedChunks;
    await setup.voiceSession.handleAudioChunk(PCM_CHUNK);
    await settle();
    return setup.detector.appendedChunks > before;
  }

  test("after a send nothing is heard until the agent's run ends, then the reply window opens", async () => {
    vi.useFakeTimers();
    const setup = createVoiceSession(playedTts, {
      listenMode: () => "wake",
      replyWindowMs: () => 5000,
    });
    acknowledgeAudio(setup);
    const { voiceSession, detector, sttSession, host } = setup;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, undefined, { micFlow: true });
    expect(listenStates(host)).toEqual(["reply_window"]);

    await sayTurn(detector, sttSession, "Run the tests.", "segment-1");
    host.setRunActive(true);
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(host.spokenInput).toEqual([{ agentId: VOICE_AGENT_ID, text: "Run the tests." }]);
    // Straight from listening to asleep: no reply window flashes up while the message goes out.
    expect(listenStates(host).slice(-2)).toEqual(["listening", "asleep"]);
    expect(await chunkHeard(setup)).toBe(false);

    host.setRunActive(false);
    await settle();
    expect(listenStates(host).at(-1)).toBe("reply_window");
    expect(await chunkHeard(setup)).toBe(true);

    await vi.advanceTimersByTimeAsync(5000 + WINDOW_CLOSE_GRACE_MS);
    expect(listenStates(host).at(-1)).toBe("waiting_for_wake");
    expect(await chunkHeard(setup)).toBe(false);
    await voiceSession.cleanup();
  });

  test("the agent speaking opens a sleeping mic; its reply window starts when it stops", async () => {
    vi.useFakeTimers();
    const setup = createVoiceSession(playedTts, { listenMode: () => "wake" });
    const { voiceSession, detector, sttSession, host, speak } = setup;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, undefined, { micFlow: true });
    await sayTurn(detector, sttSession, "Run the tests.", "segment-1");
    host.setRunActive(true);
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(listenStates(host).at(-1)).toBe("asleep");

    acknowledgeAudio(setup);
    const spoken = speak({ text: "All tests pass." });
    await vi.waitFor(() => expect(listenStates(host)).toContain("listening"));
    await spoken;
    await vi.waitFor(() => expect(listenStates(host).at(-1)).toBe("reply_window"));
    expect(await chunkHeard(setup)).toBe(true);
    await voiceSession.cleanup();
  });

  test("a tap wakes a waiting mic with a soft cue; a second tap plays no cue", async () => {
    vi.useFakeTimers();
    const setup = createVoiceSession(playedTts, {
      listenMode: () => "wake",
      replyWindowMs: () => 0,
    });
    acknowledgeAudio(setup);
    const { voiceSession, host } = setup;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, undefined, { micFlow: true });
    await vi.advanceTimersByTimeAsync(MIN_WAKE_WINDOW_MS + WINDOW_CLOSE_GRACE_MS);
    expect(listenStates(host).at(-1)).toBe("waiting_for_wake");
    expect(await chunkHeard(setup)).toBe(false);

    voiceSession.handleWake("tap");
    await vi.waitFor(() => expect(host.emitted.filter(isWakeCue)).toHaveLength(1));
    expect(listenStates(host).at(-1)).toBe("reply_window");
    expect(await chunkHeard(setup)).toBe(true);

    voiceSession.handleWake("tap");
    await settle();
    expect(host.emitted.filter(isWakeCue)).toHaveLength(1);
    await voiceSession.cleanup();
  });

  test("an app without the mic flow keeps today's always-listening mic, even in wake mode", async () => {
    vi.useFakeTimers();
    const setup = createVoiceSession(playedTts, { listenMode: () => "wake" });
    acknowledgeAudio(setup);
    const { voiceSession, detector, sttSession, host } = setup;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);

    await sayTurn(detector, sttSession, "Run the tests.", "segment-1");
    host.setRunActive(true);
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(host.spokenInput).toHaveLength(1);
    expect(await chunkHeard(setup)).toBe(true);
    voiceSession.handleWake("tap");
    await settle();
    expect(host.emitted.some(isWakeCue)).toBe(false);
    expect(listenStates(host)).toEqual([]);
    await voiceSession.cleanup();
  });

  test("voice off from a sleeping mic sends no more states; voice on again starts open", async () => {
    vi.useFakeTimers();
    const setup = createVoiceSession(playedTts, { listenMode: () => "wake" });
    acknowledgeAudio(setup);
    const { voiceSession, detector, sttSession, host } = setup;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, undefined, { micFlow: true });
    await sayTurn(detector, sttSession, "Run the tests.", "segment-1");
    host.setRunActive(true);
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(listenStates(host).at(-1)).toBe("asleep");

    await voiceSession.handleSetVoiceMode(false);
    const count = listenStates(host).length;
    host.setRunActive(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(listenStates(host)).toHaveLength(count);

    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, undefined, { micFlow: true });
    expect(listenStates(host).at(-1)).toBe("reply_window");
    expect(await chunkHeard(setup)).toBe(true);
    await voiceSession.cleanup();
  });
});

describe("VoiceSession navigation", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const SCAN_CHAT_ID = "22222222-2222-4222-8222-222222222222";
  const RELEASE_CHAT_ID = "33333333-3333-4333-8333-333333333333";
  const SYNC_CHAT_ID = "44444444-4444-4444-8444-444444444444";
  const chats: VoiceChatProject[] = [
    {
      projectId: "fitup",
      name: "FitUp",
      chats: [
        { agentId: VOICE_AGENT_ID, workspaceId: "w-fitup", title: "Main chat", lastActiveAt: 2 },
        { agentId: SCAN_CHAT_ID, workspaceId: "w-scan", title: "Food scan", lastActiveAt: 1 },
      ],
    },
    {
      projectId: "paseo",
      name: "Paseo",
      chats: [
        { agentId: RELEASE_CHAT_ID, workspaceId: "w-p1", title: "Release beta", lastActiveAt: 2 },
        { agentId: SYNC_CHAT_ID, workspaceId: "w-p2", title: "Upstream sync", lastActiveAt: 1 },
      ],
    },
  ];

  async function startNavigatingSession(agentId: string, navMemory: VoiceNavMemory) {
    const setup = createVoiceSession(playedTts, { navMemory });
    acknowledgeAudio(setup);
    setup.host.chats = chats;
    await setup.voiceSession.handleSetVoiceMode(true, agentId, undefined, { navigation: true });
    return setup;
  }

  function navigations(host: FakeVoiceHost): string[] {
    return host.emitted.flatMap((message) =>
      message.type === "voice.navigate" ? [message.payload.agentId] : [],
    );
  }

  test("'go to <project> <chat>' moves voice there, says where it is, and 'go back' returns", async () => {
    vi.useFakeTimers();
    const memory = createVoiceNavMemory();
    const first = await startNavigatingSession(VOICE_AGENT_ID, memory);

    await sayTurn(first.detector, first.sttSession, "Go to FitUp, food scan.", "segment-1");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(navigations(first.host)).toEqual([SCAN_CHAT_ID]);
    expect(first.host.spokenInput).toEqual([]);
    expect(first.host.emitted.filter(isAudioOutput)).toEqual([]);

    // The app opens the chat and turns voice off and on again there: a new voice session.
    await first.voiceSession.handleSetVoiceMode(false);
    await first.voiceSession.cleanup();
    const second = await startNavigatingSession(SCAN_CHAT_ID, memory);
    await vi.waitFor(() => expect(spokenAnnouncements(second.host)).toEqual(["FitUp, Food scan."]));

    await sayTurn(second.detector, second.sttSession, "Go back.", "segment-2");
    expect(navigations(second.host)).toEqual([VOICE_AGENT_ID]);
    await second.voiceSession.cleanup();
  });

  test("a project with several chats reads their names, and the next words pick one", async () => {
    vi.useFakeTimers();
    const { voiceSession, detector, sttSession, host } = await startNavigatingSession(
      VOICE_AGENT_ID,
      createVoiceNavMemory(),
    );

    await sayTurn(detector, sttSession, "Go to Paseo.", "segment-1");
    await vi.waitFor(() =>
      expect(spokenAnnouncements(host)).toEqual([
        "Paseo has 2 chats: Release beta, Upstream sync. Which one?",
      ]),
    );
    expect(navigations(host)).toEqual([]);
    // Short words ("go back", a chat name, a stop word) are heard all the time, the list included.
    expect(detector.confirmWindows).toEqual([SHORT_WORD_CONFIRM_MS]);
    await sayTurn(detector, sttSession, "The second one.", "segment-2");
    expect(navigations(host)).toEqual([SYNC_CHAT_ID]);

    await sayTurn(detector, sttSession, "Go to Paseo.", "segment-3");
    // The user answers after hearing the names again.
    await vi.waitFor(() => expect(spokenAnnouncements(host)).toHaveLength(2));
    await sayTurn(detector, sttSession, "Tell me a joke.", "segment-4");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    await vi.waitFor(() => expect(spokenAnnouncements(host)).toContain("No chat called that."));
    expect(navigations(host)).toEqual([SYNC_CHAT_ID]);
    expect(host.spokenInput).toEqual([]);
    await voiceSession.cleanup();
  });

  test("words that name no chat, and every command on an app that cannot move, go to the agent", async () => {
    vi.useFakeTimers();
    const navigating = await startNavigatingSession(VOICE_AGENT_ID, createVoiceNavMemory());
    await sayTurn(navigating.detector, navigating.sttSession, "Go to the auth module.", "s-1");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(navigating.host.spokenInput).toEqual([
      { agentId: VOICE_AGENT_ID, text: "Go to the auth module." },
    ]);
    await navigating.voiceSession.cleanup();

    const oldApp = createVoiceSession();
    oldApp.host.chats = chats;
    await oldApp.voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    await sayTurn(oldApp.detector, oldApp.sttSession, "Go to Paseo.", "s-2");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(navigations(oldApp.host)).toEqual([]);
    expect(oldApp.host.spokenInput).toEqual([{ agentId: VOICE_AGENT_ID, text: "Go to Paseo." }]);
    await oldApp.voiceSession.cleanup();
  });

  const MAC_FOOD_ID = "55555555-5555-4555-8555-555555555555";
  const MAC_GYM_ID = "66666666-6666-4666-8666-666666666666";
  const MAC_SHOP_ID = "77777777-7777-4777-8777-777777777777";
  const fitupOnMac: VoiceChatProject = {
    projectId: "mac-fitup",
    name: "FitUp",
    chats: [
      {
        agentId: MAC_FOOD_ID,
        workspaceId: "mw-food",
        title: "Food scan redesign 🍎",
        lastActiveAt: 2,
      },
      { agentId: MAC_GYM_ID, workspaceId: "mw-gym", title: "Gym log", lastActiveAt: 1 },
    ],
  };
  const groceriesOnMac: VoiceChatProject = {
    projectId: "mac-groceries",
    name: "Groceries",
    chats: [
      { agentId: MAC_SHOP_ID, workspaceId: "mw-shop", title: "Shopping list", lastActiveAt: 1 },
    ],
  };
  const omenProjects = chats;

  /** The app: Omen and Mac, each answering for the other with the shared matcher. */
  function appHosts(askingHost: "Omen" | "Mac", macOnline = true) {
    const hosts: VoiceHostChats[] = [
      { serverId: "omen", hostName: "Omen", online: true, projects: omenProjects },
      {
        serverId: "mac",
        hostName: "Mac",
        online: macOnline,
        projects: [fitupOnMac, groceriesOnMac],
      },
    ];
    const others = hosts.filter((host) => host.hostName !== askingHost);
    return vi.fn(async (query: VoiceFindChatsQuery): Promise<VoiceFindChatsAnswer> => {
      if (query.kind === "name") {
        return { hostName: askingHost, matches: findHostMatches(query.target, others) };
      }
      for (const host of others) {
        if (host.serverId !== query.serverId) continue;
        for (const project of host.projects) {
          if (!project.chats.some((chat) => chat.agentId === query.agentId)) continue;
          const match = { ...host, project, chatAgentId: query.agentId, score: 1 };
          return { hostName: askingHost, matches: [match] };
        }
      }
      return { hostName: askingHost, matches: [] };
    });
  }

  async function startOnHost(
    hostName: "Omen" | "Mac",
    agentId: string,
    options: { macOnline?: boolean; arrival?: VoiceArrival } = {},
  ) {
    const setup = createVoiceSession(playedTts, { navMemory: createVoiceNavMemory() });
    acknowledgeAudio(setup);
    setup.host.chats = hostName === "Omen" ? omenProjects : [fitupOnMac, groceriesOnMac];
    setup.host.findChatsOnOtherHosts = appHosts(hostName, options.macOnline);
    await setup.voiceSession.handleSetVoiceMode(true, agentId, undefined, {
      navigation: true,
      navigationHosts: true,
      arrival: options.arrival,
    });
    return setup;
  }

  function remoteNavigations(host: FakeVoiceHost) {
    return host.emitted.flatMap((message) =>
      message.type === "voice.navigate" ? [message.payload] : [],
    );
  }

  test("a chat on another host moves voice there, which says where it is, and 'go back' returns", async () => {
    vi.useFakeTimers();
    const omen = await startOnHost("Omen", VOICE_AGENT_ID);
    await sayTurn(omen.detector, omen.sttSession, "Go to groceries, shopping list.", "s-1");
    expect(remoteNavigations(omen.host)).toEqual([
      {
        agentId: MAC_SHOP_ID,
        workspaceId: "mw-shop",
        serverId: "mac",
        speech: "Groceries on Mac, Shopping list.",
      },
    ]);
    expect(omen.host.spokenInput).toEqual([]);
    await omen.voiceSession.cleanup();

    // The app turns voice on in the Mac chat with what to say and where it came from.
    const mac = await startOnHost("Mac", MAC_SHOP_ID, {
      arrival: {
        speech: "Groceries on Mac, Shopping list.",
        previous: { serverId: "omen", agentId: VOICE_AGENT_ID },
      },
    });
    await vi.waitFor(() =>
      expect(spokenAnnouncements(mac.host)).toEqual(["Groceries on Mac, Shopping list."]),
    );
    await sayTurn(mac.detector, mac.sttSession, "Go back.", "s-2");
    await vi.waitFor(() =>
      expect(remoteNavigations(mac.host)).toEqual([
        {
          agentId: VOICE_AGENT_ID,
          workspaceId: "w-fitup",
          serverId: "omen",
          speech: "FitUp on Omen, Main chat.",
        },
      ]),
    );
    await mac.voiceSession.cleanup();
  });

  test("the same project on two hosts asks which machine, then which chat", async () => {
    vi.useFakeTimers();
    const omen = await startOnHost("Omen", RELEASE_CHAT_ID);
    await sayTurn(omen.detector, omen.sttSession, "Go to FitUp.", "s-1");
    await vi.waitFor(() =>
      expect(spokenAnnouncements(omen.host)).toEqual(["FitUp on Omen or on Mac?"]),
    );
    await sayTurn(omen.detector, omen.sttSession, "On the Mac.", "s-2");
    await vi.waitFor(() =>
      expect(spokenAnnouncements(omen.host)).toContain(
        "FitUp on Mac has 2 chats: Food scan redesign, Gym log. Which one?",
      ),
    );
    await sayTurn(omen.detector, omen.sttSession, "Gym log.", "s-3");
    expect(remoteNavigations(omen.host)).toEqual([
      expect.objectContaining({ agentId: MAC_GYM_ID, serverId: "mac" }),
    ]);
    expect(omen.host.spokenInput).toEqual([]);
    await omen.voiceSession.cleanup();
  });

  test("a name only an offline host has says so, and voice stays", async () => {
    vi.useFakeTimers();
    const omen = await startOnHost("Omen", VOICE_AGENT_ID, { macOnline: false });
    await sayTurn(omen.detector, omen.sttSession, "Go to groceries.", "s-1");
    await vi.waitFor(() =>
      expect(spokenAnnouncements(omen.host)).toEqual(["Groceries is on Mac, which is offline."]),
    );
    // FitUp is on both: the online Omen copy wins without a question.
    await sayTurn(omen.detector, omen.sttSession, "Go to FitUp, food scan.", "s-2");
    expect(remoteNavigations(omen.host)).toEqual([
      { agentId: SCAN_CHAT_ID, workspaceId: "w-scan" },
    ]);
    expect(omen.host.spokenInput).toEqual([]);
    await omen.voiceSession.cleanup();
  });

  test("'go back' to a chat on a host that went offline says so, and voice stays", async () => {
    vi.useFakeTimers();
    const omen = await startOnHost("Omen", VOICE_AGENT_ID, {
      macOnline: false,
      arrival: { previous: { serverId: "mac", agentId: MAC_SHOP_ID } },
    });
    await sayTurn(omen.detector, omen.sttSession, "Go back.", "s-1");
    await vi.waitFor(() =>
      expect(spokenAnnouncements(omen.host)).toEqual([
        "Your last chat is on Mac, which is offline.",
      ]),
    );
    expect(remoteNavigations(omen.host)).toEqual([]);
    expect(omen.host.spokenInput).toEqual([]);
    await omen.voiceSession.cleanup();
  });

  test("an app without host lookup is never asked", async () => {
    vi.useFakeTimers();
    const setup = await startNavigatingSession(VOICE_AGENT_ID, createVoiceNavMemory());
    const ask = appHosts("Omen");
    setup.host.findChatsOnOtherHosts = ask;
    await sayTurn(setup.detector, setup.sttSession, "Go to groceries.", "s-1");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(ask).not.toHaveBeenCalled();
    expect(setup.host.spokenInput).toEqual([{ agentId: VOICE_AGENT_ID, text: "Go to groceries." }]);
    await setup.voiceSession.cleanup();
  });
});

describe("VoiceSession attach media", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const IMAGE: UploadedFileAttachment = {
    type: "uploaded_file",
    id: "image-1",
    fileName: "photo.jpg",
    mimeType: "image/jpeg",
    size: 1000,
    path: "/tmp/uploads/image-1/photo.jpg",
    role: "image",
  };
  const VIDEO: UploadedFileAttachment = {
    type: "uploaded_file",
    id: "video-1",
    fileName: "clip.mp4",
    mimeType: "video/mp4",
    size: 2000,
    path: "/tmp/uploads/video-1/clip.mp4",
  };

  async function startAttachingSession(attachMedia = true) {
    const setup = createVoiceSession(playedTts);
    acknowledgeAudio(setup);
    await setup.voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, undefined, { attachMedia });
    return setup;
  }

  async function sayAndSend(
    setup: ReturnType<typeof createVoiceSession>,
    transcript: string,
    segmentId: string,
  ): Promise<void> {
    await sayTurn(setup.detector, setup.sttSession, transcript, segmentId);
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
  }

  test("'attach a photo' opens the picker, ignores speech while it is open, and sends the picks with the next message", async () => {
    vi.useFakeTimers();
    const setup = await startAttachingSession();
    const { host } = setup;

    await sayAndSend(setup, "Attach a photo.", "segment-1");
    expect(host.mediaPicks.map((pick) => pick.agentId)).toEqual([VOICE_AGENT_ID]);
    await vi.waitFor(() => expect(spokenAnnouncements(host)).toEqual(["Opening photos."]));

    await sayAndSend(setup, "Hmm, which one was it.", "segment-2");
    expect(host.spokenInput).toEqual([]);

    host.mediaPicks[0]!.answer({ attachments: [IMAGE, VIDEO], tooLarge: [], failed: false });
    await vi.waitFor(() =>
      expect(spokenAnnouncements(host)).toEqual([
        "Opening photos.",
        "Attached 2. Say your message.",
      ]),
    );

    await sayAndSend(setup, "What is in these?", "segment-3");
    await sayAndSend(setup, "And one more thing.", "segment-4");
    expect(host.spokenInput.map((input) => input.text)).toEqual([
      "What is in these?",
      "And one more thing.",
    ]);
    expect(host.spokenAttachments).toEqual([[IMAGE, VIDEO], undefined]);
    await setup.voiceSession.cleanup();
  });

  test("a closed picker says nothing was attached and the next message goes alone", async () => {
    vi.useFakeTimers();
    const setup = await startAttachingSession();
    const { host } = setup;

    await sayAndSend(setup, "Gửi ảnh", "segment-1");
    host.mediaPicks[0]!.answer(null);
    await vi.waitFor(() =>
      expect(spokenAnnouncements(host)).toEqual(["Opening photos.", "No photos attached."]),
    );

    await sayAndSend(setup, "Never mind, check the logs.", "segment-2");
    expect(host.spokenInput.map((input) => input.text)).toEqual(["Never mind, check the logs."]);
    expect(host.spokenAttachments).toEqual([undefined]);
    await setup.voiceSession.cleanup();
  });

  test("picks are dropped when voice goes off before the next message", async () => {
    vi.useFakeTimers();
    const setup = await startAttachingSession();
    const { host, voiceSession } = setup;

    await sayAndSend(setup, "Send a video.", "segment-1");
    host.mediaPicks[0]!.answer({ attachments: [VIDEO], tooLarge: [], failed: false });
    await vi.waitFor(() => expect(spokenAnnouncements(host)).toHaveLength(2));

    await voiceSession.handleSetVoiceMode(false);
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, undefined, { attachMedia: true });
    await sayAndSend(setup, "Here it is.", "segment-2");
    expect(host.spokenAttachments).toEqual([undefined]);
    await voiceSession.cleanup();
  });

  test("without the app's picker the words go to the agent", async () => {
    vi.useFakeTimers();
    const setup = await startAttachingSession(false);

    await sayAndSend(setup, "Attach a photo.", "segment-1");
    expect(setup.host.mediaPicks).toEqual([]);
    expect(setup.host.spokenInput.map((input) => input.text)).toEqual(["Attach a photo."]);
    await setup.voiceSession.cleanup();
  });
});

describe("VoiceSession side helper", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const SCAN_CHAT_ID = "22222222-2222-4222-8222-222222222222";
  const chats: VoiceChatProject[] = [
    {
      projectId: "fitup",
      name: "FitUp",
      chats: [
        { agentId: VOICE_AGENT_ID, workspaceId: "w-fitup", title: "Main chat", lastActiveAt: 2 },
        { agentId: SCAN_CHAT_ID, workspaceId: "w-scan", title: "Food scan", lastActiveAt: 1 },
      ],
    },
  ];

  type Ask = NonNullable<VoiceSessionHost["askSideHelper"]>;
  const speech = (text: string): SideHelperReply => ({ kind: "speech", text });

  async function startHelperSession(
    ask: Ask,
    options: { navigation?: boolean; run?: (action: VoiceHelperAction) => Promise<string> } = {},
  ) {
    const setup = createVoiceSession(playedTts, { navMemory: createVoiceNavMemory() });
    acknowledgeAudio(setup);
    setup.host.chats = chats;
    const askSideHelper = vi.fn(ask);
    setup.host.askSideHelper = askSideHelper;
    const runSideHelperAction = vi.fn(options.run ?? (async () => "Sent."));
    setup.host.runSideHelperAction = runSideHelperAction;
    await setup.voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, undefined, {
      navigation: options.navigation ?? false,
    });
    return { ...setup, askSideHelper, runSideHelperAction };
  }

  test("'Paseo, ...' is answered out loud and never reaches the chat; plain words still do", async () => {
    vi.useFakeTimers();
    const { voiceSession, detector, sttSession, host, askSideHelper } = await startHelperSession(
      async () => speech("Food scan waits on you for an approval."),
    );

    await sayTurn(detector, sttSession, "Paceo, which chats are waiting on me?", "segment-1");
    await vi.waitFor(() =>
      expect(spokenAnnouncements(host)).toEqual(["Food scan waits on you for an approval."]),
    );
    expect(askSideHelper).toHaveBeenCalledWith(
      expect.objectContaining({
        question: "which chats are waiting on me?",
        currentAgentId: VOICE_AGENT_ID,
      }),
    );
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(host.spokenInput).toEqual([]);

    await sayTurn(detector, sttSession, "Paceo app crashes when I open settings.", "segment-2");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(host.spokenInput).toEqual([
      { agentId: VOICE_AGENT_ID, text: "Paceo app crashes when I open settings." },
    ]);
    expect(askSideHelper).toHaveBeenCalledTimes(1);
    await voiceSession.cleanup();
  });

  test("a slow answer says 'One sec.', and one past the time box says 'Sorry, no answer.'", async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | undefined;
    const { voiceSession, detector, sttSession, host } = await startHelperSession(
      (input) =>
        new Promise<SideHelperReply>(() => {
          signal = input.signal;
        }),
    );

    await sayTurn(detector, sttSession, "Paseo, what did the agent just say?", "segment-1");
    await vi.advanceTimersByTimeAsync(SIDE_HELPER_WAIT_MS);
    await vi.waitFor(() => expect(spokenAnnouncements(host)).toEqual(["One sec."]));
    await vi.advanceTimersByTimeAsync(SIDE_HELPER_TIMEOUT_MS);
    await vi.waitFor(() =>
      expect(spokenAnnouncements(host)).toEqual(["One sec.", "Sorry, no answer."]),
    );
    expect(signal?.aborted).toBe(true);
    expect(host.spokenInput).toEqual([]);
    await voiceSession.cleanup();
  });

  test("a failed answer says 'Sorry, no answer.', and voice off mid-question stays silent", async () => {
    vi.useFakeTimers();
    const failing = await startHelperSession(async () => {
      throw new Error("model unavailable");
    });
    await sayTurn(failing.detector, failing.sttSession, "Paseo, what's new?", "segment-1");
    await vi.waitFor(() =>
      expect(spokenAnnouncements(failing.host)).toEqual(["Sorry, no answer."]),
    );
    await failing.voiceSession.cleanup();

    let signal: AbortSignal | undefined;
    const slow = await startHelperSession(
      (input) =>
        new Promise<SideHelperReply>(() => {
          signal = input.signal;
        }),
    );
    await sayTurn(slow.detector, slow.sttSession, "Paseo, what's new?", "segment-2");
    await slow.voiceSession.handleSetVoiceMode(false);
    expect(signal?.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(SIDE_HELPER_TIMEOUT_MS * 2);
    expect(spokenAnnouncements(slow.host)).toEqual([]);
    await slow.voiceSession.cleanup();
  });

  test("'Paseo.' alone says 'Yes?' and the next words are the question", async () => {
    vi.useFakeTimers();
    const { voiceSession, detector, sttSession, host, askSideHelper } = await startHelperSession(
      async () => speech("Nothing waits on you."),
    );
    await sayTurn(detector, sttSession, "Paseo.", "segment-1");
    await vi.waitFor(() => expect(spokenAnnouncements(host)).toEqual(["Yes?"]));
    await sayTurn(detector, sttSession, "Anything waiting on me?", "segment-2");
    await vi.waitFor(() =>
      expect(spokenAnnouncements(host)).toEqual(["Yes?", "Nothing waits on you."]),
    );
    expect(askSideHelper).toHaveBeenCalledWith(
      expect.objectContaining({ question: "Anything waiting on me?" }),
    );
    expect(host.spokenInput).toEqual([]);
    await voiceSession.cleanup();
  });

  test("'Paseo, go to <chat>' still moves voice when navigation is on", async () => {
    vi.useFakeTimers();
    const { voiceSession, detector, sttSession, host, askSideHelper } = await startHelperSession(
      async () => speech("unused"),
      { navigation: true },
    );
    await sayTurn(detector, sttSession, "Paseo, go to food scan.", "segment-1");
    expect(
      host.emitted.flatMap((message) =>
        message.type === "voice.navigate" ? [message.payload.agentId] : [],
      ),
    ).toEqual([SCAN_CHAT_ID]);
    expect(askSideHelper).not.toHaveBeenCalled();
    expect(host.spokenInput).toEqual([]);
    await voiceSession.cleanup();
  });

  const sendAction: VoiceHelperAction = {
    type: "send_message",
    agentId: SCAN_CHAT_ID,
    text: "Run the tests.",
  };
  function confirmSend(agentId = SCAN_CHAT_ID): SideHelperReply {
    return {
      kind: "confirm",
      action: { ...sendAction, agentId },
      readBack: `Send to FitUp, ${agentId === SCAN_CHAT_ID ? "Food scan" : "Main chat"}: Run the tests. Okay?`,
      askAgain: "Should I send it? Say yes or no.",
      yesWords: ["send"],
    };
  }
  const READ_BACK = "Send to FitUp, Food scan: Run the tests. Okay?";
  /** Proposes the send for "tell ..." questions and answers anything else. */
  const proposeSend: Ask = async ({ question }) =>
    question.startsWith("tell") ? confirmSend() : speech("Nothing new.");

  test("an action is read back and runs only after a natural yes; nothing reaches the chat", async () => {
    vi.useFakeTimers();
    const { voiceSession, detector, sttSession, host, runSideHelperAction } =
      await startHelperSession(proposeSend);

    await sayTurn(detector, sttSession, "Paseo, tell food scan to run the tests.", "segment-1");
    await vi.waitFor(() => expect(spokenAnnouncements(host)).toEqual([READ_BACK]));
    expect(runSideHelperAction).not.toHaveBeenCalled();

    await sayTurn(detector, sttSession, "Yeah, go ahead.", "segment-2");
    await vi.waitFor(() => expect(spokenAnnouncements(host)).toEqual([READ_BACK, "Sent."]));
    expect(runSideHelperAction).toHaveBeenCalledWith(sendAction);

    // "Paseo, yes" still answers the read-back instead of asking a new question.
    await sayTurn(detector, sttSession, "Paseo, tell food scan to run the tests.", "segment-3");
    await vi.waitFor(() => expect(spokenAnnouncements(host)).toHaveLength(3));
    await sayTurn(detector, sttSession, "Paceo, yes, send it.", "segment-4");
    await vi.waitFor(() => expect(runSideHelperAction).toHaveBeenCalledTimes(2));

    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(host.spokenInput).toEqual([]);
    await voiceSession.cleanup();
  });

  test("'no' drops the action; an unclear reply asks again once, then drops it", async () => {
    vi.useFakeTimers();
    const { voiceSession, detector, sttSession, host, runSideHelperAction } =
      await startHelperSession(proposeSend);

    await sayTurn(detector, sttSession, "Paseo, tell food scan to run the tests.", "segment-1");
    await vi.waitFor(() => expect(spokenAnnouncements(host)).toEqual([READ_BACK]));
    await sayTurn(detector, sttSession, "No, wait.", "segment-2");
    await vi.waitFor(() =>
      expect(spokenAnnouncements(host)).toEqual([READ_BACK, "Okay, not doing it."]),
    );

    await sayTurn(detector, sttSession, "Paseo, tell food scan to run the tests.", "segment-3");
    await vi.waitFor(() => expect(spokenAnnouncements(host)).toHaveLength(3));
    await sayTurn(detector, sttSession, "Hmm, the other one maybe.", "segment-4");
    await vi.waitFor(() =>
      expect(spokenAnnouncements(host).at(-1)).toBe("Should I send it? Say yes or no."),
    );
    await sayTurn(detector, sttSession, "I'm not sure about that.", "segment-5");
    await vi.waitFor(() => expect(spokenAnnouncements(host).at(-1)).toBe("Okay, not doing it."));
    expect(runSideHelperAction).not.toHaveBeenCalled();
    expect(host.spokenInput).toEqual([]);

    // With nothing pending, plain words go to the chat again.
    await sayTurn(detector, sttSession, "Run the build.", "segment-6");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(host.spokenInput).toEqual([{ agentId: VOICE_AGENT_ID, text: "Run the build." }]);
    await voiceSession.cleanup();
  });

  test("quiet after the read-back drops the action, and a new 'Paseo, ...' replaces it", async () => {
    vi.useFakeTimers();
    const { voiceSession, detector, sttSession, host, runSideHelperAction } =
      await startHelperSession(proposeSend);

    await sayTurn(detector, sttSession, "Paseo, tell food scan to run the tests.", "segment-1");
    await vi.waitFor(() => expect(spokenAnnouncements(host)).toEqual([READ_BACK]));
    await vi.advanceTimersByTimeAsync(HELPER_CONFIRM_SILENCE_MS - 500);
    expect(spokenAnnouncements(host)).toEqual([READ_BACK]);
    await vi.advanceTimersByTimeAsync(1000);
    await vi.waitFor(() =>
      expect(spokenAnnouncements(host)).toEqual([READ_BACK, "Okay, not doing it."]),
    );

    await sayTurn(detector, sttSession, "Paseo, tell food scan to run the tests.", "segment-2");
    await vi.waitFor(() => expect(spokenAnnouncements(host)).toHaveLength(3));
    await sayTurn(detector, sttSession, "Paseo, what's new?", "segment-3");
    await vi.waitFor(() => expect(spokenAnnouncements(host).at(-1)).toBe("Nothing new."));
    // The read-back is gone: "yes" is now plain words for the chat.
    await sayTurn(detector, sttSession, "Yes.", "segment-4");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(host.spokenInput).toEqual([{ agentId: VOICE_AGENT_ID, text: "Yes." }]);
    expect(runSideHelperAction).not.toHaveBeenCalled();
    await voiceSession.cleanup();
  });

  test("voice off drops a pending action silently", async () => {
    vi.useFakeTimers();
    const { voiceSession, detector, sttSession, host, runSideHelperAction } =
      await startHelperSession(proposeSend);
    await sayTurn(detector, sttSession, "Paseo, tell food scan to run the tests.", "segment-1");
    await vi.waitFor(() => expect(spokenAnnouncements(host)).toEqual([READ_BACK]));
    await voiceSession.handleSetVoiceMode(false);
    await vi.advanceTimersByTimeAsync(HELPER_CONFIRM_SILENCE_MS * 2);
    expect(spokenAnnouncements(host)).toEqual([READ_BACK]);
    expect(runSideHelperAction).not.toHaveBeenCalled();
    await voiceSession.cleanup();
  });

  test("an approval waits for the yes, and a failed action says so", async () => {
    vi.useFakeTimers();
    const approve: VoiceHelperAction = {
      type: "answer_prompt",
      agentId: SCAN_CHAT_ID,
      requestId: "perm-1",
      permission: true,
      response: { behavior: "allow" },
    };
    const { voiceSession, detector, sttSession, host, runSideHelperAction } =
      await startHelperSession(
        async () => ({
          kind: "confirm",
          action: approve,
          readBack: "Approve in FitUp, Food scan: bash, npm test. Okay?",
          askAgain: "Should I approve it? Say yes or no.",
          yesWords: ["approve"],
        }),
        {
          run: async () => {
            throw new Error("request gone");
          },
        },
      );

    await sayTurn(detector, sttSession, "Paseo, approve the food scan command.", "segment-1");
    await vi.waitFor(() => expect(spokenAnnouncements(host)).toHaveLength(1));
    expect(runSideHelperAction).not.toHaveBeenCalled();
    await sayTurn(detector, sttSession, "Approve it.", "segment-2");
    await vi.waitFor(() =>
      expect(spokenAnnouncements(host).at(-1)).toBe("Sorry, that didn't work."),
    );
    expect(runSideHelperAction).toHaveBeenCalledWith(approve);
    await voiceSession.cleanup();
  });

  test("'Which one?' takes a chat name, then reads the action back", async () => {
    vi.useFakeTimers();
    const { voiceSession, detector, sttSession, host, runSideHelperAction } =
      await startHelperSession(async () => ({
        kind: "pick",
        speech: "Which FitUp chat? Main chat, Food scan.",
        chats: chats[0].chats,
        resume: (agentId) => confirmSend(agentId),
      }));

    await sayTurn(detector, sttSession, "Paseo, tell fitup to run the tests.", "segment-1");
    await vi.waitFor(() =>
      expect(spokenAnnouncements(host)).toEqual(["Which FitUp chat? Main chat, Food scan."]),
    );
    await sayTurn(detector, sttSession, "The food scan one.", "segment-2");
    await vi.waitFor(() => expect(spokenAnnouncements(host).at(-1)).toBe(READ_BACK));
    await sayTurn(detector, sttSession, "Yes please.", "segment-3");
    await vi.waitFor(() => expect(runSideHelperAction).toHaveBeenCalledWith(sendAction));
    expect(host.spokenInput).toEqual([]);
    await voiceSession.cleanup();
  });

  // By the way side topics by voice (docs/by-the-way.md#by-voice).
  type AskTopic = NonNullable<VoiceSessionHost["askSideTopic"]>;

  async function startTopicSession() {
    const setup = await startHelperSession(async () => speech("Helper answer."));
    let made = 0;
    const askSideTopic = vi.fn<AskTopic>(async (input) => ({
      topicId: input.topicId ?? `topic-${++made}`,
      answer: `Answer to ${input.question}`,
    }));
    setup.host.askSideTopic = askSideTopic;
    return { ...setup, askSideTopic };
  }

  test("'Paseo, ask <chat> …' asks a side topic, and 'and…' follows up in the same one", async () => {
    vi.useFakeTimers();
    const { voiceSession, detector, sttSession, host, askSideHelper, askSideTopic } =
      await startTopicSession();

    await sayTurn(detector, sttSession, "Paseo, ask food scan why is the scan slow?", "s-1");
    await vi.waitFor(() =>
      expect(spokenAnnouncements(host)).toEqual(["Answer to why is the scan slow?"]),
    );
    expect(askSideTopic).toHaveBeenLastCalledWith(
      expect.objectContaining({
        agentId: SCAN_CHAT_ID,
        topicId: null,
        question: "why is the scan slow?",
      }),
    );

    await sayTurn(detector, sttSession, "And the cache?", "s-2");
    await vi.waitFor(() =>
      expect(spokenAnnouncements(host).at(-1)).toBe("Answer to And the cache?"),
    );
    expect(askSideTopic).toHaveBeenLastCalledWith(
      expect.objectContaining({ agentId: SCAN_CHAT_ID, topicId: "topic-1" }),
    );

    await sayTurn(detector, sttSession, "Paseo, what about the tests?", "s-3");
    await vi.waitFor(() => expect(askSideTopic).toHaveBeenCalledTimes(3));
    expect(askSideTopic).toHaveBeenLastCalledWith(
      expect.objectContaining({ topicId: "topic-1", question: "what about the tests?" }),
    );

    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(host.spokenInput).toEqual([]);
    expect(askSideHelper).not.toHaveBeenCalled();
    await voiceSession.cleanup();
  });

  test("past two minutes 'and…' is talk for the chat again", async () => {
    vi.useFakeTimers();
    const { voiceSession, detector, sttSession, host, askSideTopic } = await startTopicSession();

    await sayTurn(detector, sttSession, "Paseo, ask food scan, why is it slow?", "s-1");
    await vi.waitFor(() => expect(spokenAnnouncements(host)).toHaveLength(1));
    await vi.advanceTimersByTimeAsync(SIDE_TOPIC_FOLLOW_UP_MS + 1_000);

    await sayTurn(detector, sttSession, "And also run the tests.", "s-2");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(host.spokenInput).toEqual([
      { agentId: VOICE_AGENT_ID, text: "And also run the tests." },
    ]);
    expect(askSideTopic).toHaveBeenCalledTimes(1);
    await voiceSession.cleanup();
  });

  test("'new question' starts a fresh topic in the same chat", async () => {
    vi.useFakeTimers();
    const { voiceSession, detector, sttSession, host, askSideTopic } = await startTopicSession();

    await sayTurn(detector, sttSession, "Paseo, ask food scan why is it slow?", "s-1");
    await vi.waitFor(() => expect(spokenAnnouncements(host)).toHaveLength(1));

    await sayTurn(detector, sttSession, "New question.", "s-2");
    await vi.waitFor(() => expect(spokenAnnouncements(host).at(-1)).toBe(SIDE_TOPIC_NEW_SPEECH));
    await sayTurn(detector, sttSession, "Who wrote the cache?", "s-3");
    await vi.waitFor(() => expect(askSideTopic).toHaveBeenCalledTimes(2));
    expect(askSideTopic).toHaveBeenLastCalledWith(
      expect.objectContaining({
        agentId: SCAN_CHAT_ID,
        topicId: null,
        question: "Who wrote the cache?",
      }),
    );
    await vi.waitFor(() => expect(spokenAnnouncements(host)).toHaveLength(3));

    await sayTurn(detector, sttSession, "New question, is it fixed?", "s-4");
    await vi.waitFor(() => expect(askSideTopic).toHaveBeenCalledTimes(3));
    expect(askSideTopic).toHaveBeenLastCalledWith(
      expect.objectContaining({ topicId: null, question: "is it fixed?" }),
    );
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(host.spokenInput).toEqual([]);
    await voiceSession.cleanup();
  });

  test("'ask' with no chat of that name stays a side helper question", async () => {
    vi.useFakeTimers();
    const { voiceSession, detector, sttSession, host, askSideHelper, askSideTopic } =
      await startTopicSession();

    await sayTurn(detector, sttSession, "Paseo, ask zebra about the weather.", "s-1");
    await vi.waitFor(() => expect(spokenAnnouncements(host)).toEqual(["Helper answer."]));
    expect(askSideHelper).toHaveBeenCalledWith(
      expect.objectContaining({ question: "ask zebra about the weather." }),
    );
    expect(askSideTopic).not.toHaveBeenCalled();
    await voiceSession.cleanup();
  });
});

describe("VoiceSession stop listening", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  async function startStopSession(
    options: {
      stopListening?: boolean;
      sendMode?: () => VoiceSendMode;
      withHelper?: boolean;
    } = {},
  ) {
    const setup = createVoiceSession(playedTts, { sendMode: options.sendMode });
    acknowledgeAudio(setup);
    if (options.withHelper) {
      setup.host.askSideHelper = vi.fn(async () => ({
        kind: "confirm" as const,
        action: { type: "send_message" as const, agentId: VOICE_AGENT_ID, text: "Run the tests." },
        readBack: "Send to FitUp, Main chat: Run the tests. Okay?",
        askAgain: "Should I send it? Say yes or no.",
        yesWords: ["send"],
      }));
      setup.host.runSideHelperAction = vi.fn(async () => "Sent.");
    }
    await setup.voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, undefined, {
      stopListening: options.stopListening ?? true,
    });
    return setup;
  }

  function voiceStops(host: FakeVoiceHost): number {
    return host.emitted.filter((message) => message.type === "voice.stop").length;
  }

  /** "Voice off." is spoken first, and only then is the app told to end voice. */
  async function expectVoiceOff(host: FakeVoiceHost): Promise<void> {
    await vi.waitFor(() => expect(voiceStops(host)).toBe(1));
    const types = host.emitted.map((message) => message.type);
    expect(types.lastIndexOf("audio_output")).toBeLessThan(types.indexOf("voice.stop"));
    expect(spokenAnnouncements(host).at(-1)).toBe("Voice off.");
  }

  test.each([
    "Stop listening.",
    "stop listening to me",
    "Voice off.",
    "Tắt nghe.",
    "Đừng nghe nữa",
  ])("idle: %j says 'Voice off.', ends voice and never reaches the agent", async (phrase) => {
    vi.useFakeTimers();
    const { voiceSession, detector, sttSession, host } = await startStopSession();
    await sayTurn(detector, sttSession, phrase, "segment-1");
    await expectVoiceOff(host);
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(host.spokenInput).toEqual([]);
    expect(host.emitted.some(isBeep)).toBe(false);
    expect(host.interruptAgentIfRunning).not.toHaveBeenCalled();
    await voiceSession.cleanup();
  });

  test("a sentence that only contains the words is sent to the agent", async () => {
    vi.useFakeTimers();
    const { voiceSession, detector, sttSession, host } = await startStopSession();
    await sayTurn(detector, sttSession, "I told it to stop listening for events.", "segment-1");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(host.spokenInput).toEqual([
      { agentId: VOICE_AGENT_ID, text: "I told it to stop listening for events." },
    ]);
    expect(voiceStops(host)).toBe(0);
    await voiceSession.cleanup();
  });

  test("an app that cannot end voice sends the words to the agent as before", async () => {
    vi.useFakeTimers();
    const { voiceSession, detector, sttSession, host } = await startStopSession({
      stopListening: false,
    });
    await sayTurn(detector, sttSession, "Stop listening.", "segment-1");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(host.spokenInput).toEqual([{ agentId: VOICE_AGENT_ID, text: "Stop listening." }]);
    expect(voiceStops(host)).toBe(0);
    await voiceSession.cleanup();
  });

  test("during the send hold it drops the held message too, and says 'Voice off.' not 'Cancelled.'", async () => {
    vi.useFakeTimers();
    const { voiceSession, detector, sttSession, host } = await startStopSession();
    await sayTurn(detector, sttSession, "Delete the staging database.", "segment-1");
    await vi.waitFor(() => expect(host.emitted.some(isBeep)).toBe(true));

    await sayTurn(detector, sttSession, "Stop listening.", "segment-2");
    await expectVoiceOff(host);
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(host.spokenInput).toEqual([]);
    expect(spokenAnnouncements(host)).toEqual(["Voice off."]);
    await voiceSession.cleanup();
  });

  test("in Say over mode, text still waiting for 'over' is dropped and '..., over' also works", async () => {
    vi.useFakeTimers();
    const { voiceSession, detector, sttSession, host } = await startStopSession({
      sendMode: () => "over",
    });
    await sayTurn(detector, sttSession, "Fix the login bug.", "segment-1");
    await sayTurn(detector, sttSession, "Stop listening, over.", "segment-2");
    await expectVoiceOff(host);
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(host.spokenInput).toEqual([]);
    // "Stop listening" means drop them: they never reach the message box either.
    expect(host.drafts).toEqual([]);
    expect(host.emitted.some(isBeep)).toBe(false);
    await voiceSession.cleanup();
  });

  // Over the agent's voice only a stop word acts, but a whole "stop listening" works with or
  // without one, and its words are never cut down to what follows "stop".
  test.each(["Stop listening.", "Voice off."])(
    "while the agent speaks %j cuts the speech, says 'Voice off.' and leaves the run alone",
    async (phrase) => {
      const setup = createVoiceSession(playedTts);
      const { voiceSession, detector, sttSession, host, speak } = setup;
      await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, undefined, {
        stopListening: true,
      });
      host.setRunActive(true);
      const playback = speak({ text: "Here is a long answer about the build." });
      await waitForAudioOutput(host);

      await sayTurn(detector, sttSession, phrase, "segment-1");
      await playback;
      // The cue plays only once the app confirms it; the app confirms every clip it is sent.
      await vi.waitFor(() => expect(host.emitted.filter(isAudioOutput)).toHaveLength(2));
      expect(voiceStops(host)).toBe(0);
      const cue = host.emitted.filter(isAudioOutput)[1];
      if (cue.type !== "audio_output") throw new Error("expected audio output");
      voiceSession.handleAudioPlayed(cue.payload.id);
      await expectVoiceOff(host);
      expect(host.spokenInput).toEqual([]);
      expect(host.interruptAgentIfRunning).not.toHaveBeenCalled();
      await voiceSession.cleanup();
    },
  );

  test("a pending read-back is cancelled and the words never answer it", async () => {
    vi.useFakeTimers();
    const { voiceSession, detector, sttSession, host } = await startStopSession({
      withHelper: true,
    });
    await sayTurn(detector, sttSession, "Paseo, tell main chat to run the tests.", "segment-1");
    await vi.waitFor(() =>
      expect(spokenAnnouncements(host)).toEqual(["Send to FitUp, Main chat: Run the tests. Okay?"]),
    );

    await sayTurn(detector, sttSession, "Stop listening.", "segment-2");
    await vi.waitFor(() => expect(voiceStops(host)).toBe(1));
    expect(host.runSideHelperAction).not.toHaveBeenCalled();
    expect(spokenAnnouncements(host).at(-1)).toBe("Voice off.");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(host.spokenInput).toEqual([]);
    await voiceSession.cleanup();
  });

  test("'Paseo, stop listening' works too, and 'Paseo.' then 'stop listening' does", async () => {
    vi.useFakeTimers();
    const first = await startStopSession({ withHelper: true });
    await sayTurn(first.detector, first.sttSession, "Paseo, stop listening.", "segment-1");
    await expectVoiceOff(first.host);
    expect(first.host.askSideHelper).not.toHaveBeenCalled();
    await first.voiceSession.cleanup();

    const second = await startStopSession({ withHelper: true });
    await sayTurn(second.detector, second.sttSession, "Paseo.", "segment-2");
    await vi.waitFor(() => expect(spokenAnnouncements(second.host)).toEqual(["Yes?"]));
    await sayTurn(second.detector, second.sttSession, "Stop listening.", "segment-3");
    await expectVoiceOff(second.host);
    expect(second.host.askSideHelper).not.toHaveBeenCalled();
    await second.voiceSession.cleanup();
  });

  test("once voice is stopping, later words are ignored, and turning voice on again clears it", async () => {
    vi.useFakeTimers();
    const { voiceSession, detector, sttSession, host } = await startStopSession();
    await sayTurn(detector, sttSession, "Stop listening.", "segment-1");
    await expectVoiceOff(host);
    await sayTurn(detector, sttSession, "Run the tests.", "segment-2");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(host.spokenInput).toEqual([]);

    await voiceSession.handleSetVoiceMode(false);
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, undefined, {
      stopListening: true,
    });
    await sayTurn(detector, sttSession, "Run the tests.", "segment-3");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);
    expect(host.spokenInput).toEqual([{ agentId: VOICE_AGENT_ID, text: "Run the tests." }]);
    expect(voiceStops(host)).toBe(1);
    await voiceSession.cleanup();
  });
});

describe("VoiceSession lost talk, live text and alerts", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function liveTexts(host: FakeVoiceHost): string[] {
    return host.emitted.flatMap((message) =>
      message.type === "voice.live_text" ? [message.payload.text] : [],
    );
  }

  test("a long turn that comes back with no text is in the trace as lost, not dropped", async () => {
    vi.useFakeTimers();
    const trace = new MemoryTraceStore();
    const { voiceSession, detector, sttSession, host } = createVoiceSession(playedTts, { trace });
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);

    detector.emit("speech_started");
    await settle();
    await vi.advanceTimersByTimeAsync(3_000);
    detector.emit("speech_stopped");
    await settle();
    sttSession.emitCommitted({ segmentId: "segment-1", previousSegmentId: null });
    sttSession.emitTranscript({ segmentId: "segment-1", transcript: "", isFinal: true });
    await settle();

    expect(trace.all("turn.lost")).toEqual([
      expect.objectContaining({ reason: "no text", speechMs: 3_000 }),
    ]);
    expect(trace.all("turn.dropped")).toEqual([]);
    expect(host.spokenInput).toEqual([]);
    await voiceSession.cleanup();
  });

  test("voice turned off mid-turn keeps the words heard so far in the trace", async () => {
    vi.useFakeTimers();
    const trace = new MemoryTraceStore();
    const { voiceSession, detector, sttSession } = createVoiceSession(playedTts, { trace });
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);

    detector.emit("speech_started");
    await settle();
    sttSession.emitTranscript({ segmentId: "segment-1", transcript: "Move the", isFinal: false });
    await settle();
    await voiceSession.handleSetVoiceMode(false);

    expect(trace.all("turn.lost")).toEqual([
      expect.objectContaining({ reason: "voice turned off mid-turn", text: "Move the" }),
    ]);
    await voiceSession.cleanup();
  });

  test("the app that asks for live text gets the words as they come, then a clear", async () => {
    vi.useFakeTimers();
    const { voiceSession, detector, sttSession, host } = createVoiceSession(playedTts);
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, undefined, { liveText: true });

    detector.emit("speech_started");
    await settle();
    sttSession.emitTranscript({ segmentId: "segment-1", transcript: "Run the", isFinal: false });
    await settle();
    sttSession.emitTranscript({
      segmentId: "segment-1",
      transcript: "Run the tests",
      isFinal: false,
    });
    await settle();
    detector.emit("speech_stopped");
    await settle();
    sttSession.emitCommitted({ segmentId: "segment-1", previousSegmentId: null });
    sttSession.emitTranscript({
      segmentId: "segment-1",
      transcript: "Run the tests.",
      isFinal: true,
      avgLogprob: -0.1,
      isLowConfidence: false,
    });
    await settle();

    expect(liveTexts(host)).toEqual(["Run the", "Run the tests", ""]);
    await voiceSession.cleanup();
  });

  test("an app that did not ask gets no live text and no alerts", async () => {
    vi.useFakeTimers();
    const { voiceSession, detector, sttSession, host } = createVoiceSession(playedTts);
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);

    detector.emit("speech_started");
    await settle();
    sttSession.emitTranscript({ segmentId: "segment-1", transcript: "Run the", isFinal: false });
    await settle();
    await vi.advanceTimersByTimeAsync(11_000);

    expect(liveTexts(host)).toEqual([]);
    expect(host.emitted.some((message) => message.type === "voice.alert")).toBe(false);
    await voiceSession.cleanup();
  });

  test("ten seconds of talk with no words buzzes the phone and says so, once", async () => {
    vi.useFakeTimers();
    const trace = new MemoryTraceStore();
    const { voiceSession, detector, host } = createVoiceSession(playedTts, { trace });
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, undefined, { alerts: true });

    detector.emit("speech_started");
    await settle();
    await vi.advanceTimersByTimeAsync(25_000);

    const alerts = host.emitted.filter((message) => message.type === "voice.alert");
    expect(alerts).toEqual([{ type: "voice.alert", payload: { kind: "no_text" } }]);
    expect(trace.all("warn.no_text")).toEqual([expect.objectContaining({ speechMs: 10_000 })]);
    await vi.waitFor(() => expect(host.emitted.filter(isAudioOutput)).toHaveLength(1));
    await voiceSession.cleanup();
  });

  test("the spoken warning is made when voice goes on, so a frozen speech worker cannot hold it", async () => {
    vi.useFakeTimers();
    // Kokoro runs in the speech worker: once that worker hangs, no new speech comes out of it.
    let workerFrozen = false;
    const tts: TextToSpeechProvider = {
      id: "fake",
      async synthesizeSpeech() {
        if (workerFrozen) return new Promise(() => {});
        return { stream: Readable.from([Buffer.from("warning")]), format: "pcm;rate=24000" };
      },
    };
    const { voiceSession, detector, host } = createVoiceSession(tts);
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, undefined, { alerts: true });
    await settle();
    workerFrozen = true;

    detector.emit("speech_started");
    await settle();
    await vi.advanceTimersByTimeAsync(11_000);

    await vi.waitFor(() => expect(host.emitted.filter(isAudioOutput)).toHaveLength(1));
    await voiceSession.cleanup();
  });

  test("with the warning turned off in Settings, no words only goes in the trace", async () => {
    vi.useFakeTimers();
    const trace = new MemoryTraceStore();
    const { voiceSession, detector, host } = createVoiceSession(playedTts, {
      trace,
      noTextWarning: () => false,
    });
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, undefined, { alerts: true });

    detector.emit("speech_started");
    await settle();
    await vi.advanceTimersByTimeAsync(12_000);

    expect(host.emitted.some((message) => message.type === "voice.alert")).toBe(false);
    expect(host.emitted.filter(isAudioOutput)).toEqual([]);
    expect(trace.all("warn.no_text")).toEqual([expect.objectContaining({ warned: false })]);
    await voiceSession.cleanup();
  });

  test("the mic level goes in the trace once a second while the mic is open", async () => {
    vi.useFakeTimers();
    const trace = new MemoryTraceStore();
    const { voiceSession } = createVoiceSession(playedTts, { trace });
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);
    // 100 ms of a quiet tone at 16 kHz.
    const pcm = Buffer.alloc(3200);
    for (let i = 0; i < 1600; i += 1) pcm.writeInt16LE(i % 2 === 0 ? 1000 : -1000, i * 2);
    const chunk = {
      type: "voice_audio_chunk" as const,
      audio: pcm.toString("base64"),
      format: "audio/pcm;rate=16000",
    };

    for (let i = 0; i < 11; i += 1) {
      await voiceSession.handleAudioChunk(chunk);
      await vi.advanceTimersByTimeAsync(100);
    }

    const [level] = trace.all("mic.level");
    expect(trace.all("mic.level")).toHaveLength(1);
    expect(level).toEqual(expect.objectContaining({ peakDb: -30.3, rmsDb: -30.3, audioMs: 1100 }));
    await voiceSession.cleanup();
  });
});

describe("VoiceSession word cleanup", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  function emittedTypes(host: FakeVoiceHost): string[] {
    return host.emitted.map((message) => message.type);
  }

  /** A cleaner that answers from a table and remembers what it was given. */
  function createCleaner(answers: Record<string, string>) {
    const calls: Array<{ text: string; context: VoiceCleanupContext }> = [];
    const cleaner: SpokenTextCleaner = {
      budgetMs: () => 1000,
      clean: async ({ text, context }) => {
        calls.push({ text, context });
        return answers[text] ?? text;
      },
    };
    return { cleaner, calls };
  }

  test("over mode: the send word comes off the raw words, then the cleaned words go", async () => {
    vi.useFakeTimers();
    const { cleaner, calls } = createCleaner({
      "Um, fix the login bug, no wait, the signup bug.": "Fix the signup bug.",
    });
    const { voiceSession, detector, sttSession, host } = createVoiceSession(null, {
      sendMode: () => "over",
      cleanup: cleaner,
    });
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);

    await sayTurn(
      detector,
      sttSession,
      "Um, fix the login bug, no wait, the signup bug. Over.",
      "segment-1",
    );
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);

    expect(calls).toEqual([
      {
        text: "Um, fix the login bug, no wait, the signup bug.",
        context: { chatTitle: "Login bug", workspaceName: "paseo" },
      },
    ]);
    expect(host.spokenInput).toEqual([{ agentId: VOICE_AGENT_ID, text: "Fix the signup bug." }]);
    await voiceSession.cleanup();
  });

  test("words that were only filler send nothing", async () => {
    vi.useFakeTimers();
    const trace = new MemoryTraceStore();
    const { cleaner } = createCleaner({ "Um, uh, so yeah.": "" });
    const { voiceSession, detector, sttSession, host } = createVoiceSession(null, {
      cleanup: cleaner,
      trace,
    });
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);

    await sayTurn(detector, sttSession, "Um, uh, so yeah.", "segment-1");
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);

    expect(host.spokenInput).toEqual([]);
    expect(trace.all("turn.dropped")).toEqual([expect.objectContaining({ reason: "only filler" })]);
    await voiceSession.cleanup();
  });

  test("'stop listening' is heard on the raw words and never cleaned", async () => {
    vi.useFakeTimers();
    const { cleaner, calls } = createCleaner({});
    const setup = createVoiceSession(playedTts, { cleanup: cleaner });
    acknowledgeAudio(setup);
    const { voiceSession, detector, sttSession, host } = setup;
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID, undefined, {
      stopListening: true,
    });

    await sayTurn(detector, sttSession, "Stop listening.", "segment-1");
    await vi.waitFor(() => expect(emittedTypes(host)).toContain("voice.stop"));
    await vi.advanceTimersByTimeAsync(VOICE_SEND_HOLD_MS * 2);

    expect(calls).toEqual([]);
    expect(host.spokenInput).toEqual([]);
    await voiceSession.cleanup();
  });
});

describe("VoiceSession word files", () => {
  test("voice mode gives speech-to-text and cleanup the words of the chat's repo", async () => {
    const home = await createTempDir("voice-session-terms-");
    const repo = path.join(home, "repo");
    await mkdir(path.join(repo, ".git"), { recursive: true });
    await mkdir(path.join(repo, ".agents"), { recursive: true });
    await writeFile(path.join(repo, ".agents", "voice-terms.txt"), "Pepetools: peppy\n");
    const logger = pino({ level: "silent" });
    const terms = new VoiceTermsService({
      store: new VoiceTermsStore({ settings: () => undefined, logger, homeDir: home }),
      editsDir: path.join(home, "voice-edits"),
      logger,
    });
    const cleaned: VoiceCleanupContext[] = [];
    const cleanup: SpokenTextCleaner = {
      budgetMs: () => 1000,
      clean: async ({ text, context }) => {
        cleaned.push(context);
        return text;
      },
    };
    const setup = createVoiceSession(null, { terms, cleanup });
    const { voiceSession, detector, sttSession, host, sttSessionParams } = setup;
    host.describeSpokenContext = async () => ({
      chatTitle: "Login bug",
      workspaceName: "repo",
      cwd: repo,
    });
    await voiceSession.handleSetVoiceMode(true, VOICE_AGENT_ID);

    await sayTurn(detector, sttSession, "Send it to peppy.", "segment-1");
    await vi.waitFor(() => expect(host.spokenInput).toHaveLength(1), { timeout: 5000 });

    expect(sttSessionParams[0]?.terms?.()?.terms).toEqual([
      { word: "Pepetools", heard: ["peppy"] },
    ]);
    expect(cleaned[0]).toEqual({
      chatTitle: "Login bug",
      workspaceName: "repo",
      terms: expect.objectContaining({ terms: [{ word: "Pepetools", heard: ["peppy"] }] }),
    });
    await voiceSession.cleanup();
  });
});
