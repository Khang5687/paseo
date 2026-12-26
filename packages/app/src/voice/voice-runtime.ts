import { Buffer } from "buffer";
import type {
  AgentStreamEventPayload,
  SessionOutboundMessage,
  VoiceArrival,
  VoiceListenStatePayload,
} from "@getpaseo/protocol/messages";
import { resolveVoiceUnavailableMessage } from "@/utils/server-info-capabilities";
import type { DaemonServerInfo } from "@/stores/session-store";
import type { AudioEngine } from "@/audio";
import type { CaptureInfo } from "@/audio/audio-engine-types";
import type { ThinkingCue } from "@/voice/thinking-cue";
import { createWakeWordController } from "@/voice/wake-word/wake-word-controller";
import { createWakeWordDetector } from "@/voice/wake-word/wake-word-detector";
import type { WakeWordDetector } from "@/voice/wake-word/wake-word-detector-types";

const PCM_MIME_TYPE = "audio/pcm;rate=16000;bits=16";
const KEEP_AWAKE_TAG = "paseo:voice";
const THINKING_TONE_REPEAT_GAP_MS = 350;
/**
 * A reply is spoken as one TTS segment per sentence, and the daemon starts the next segment
 * only once the current one has finished playing, so a reply in progress is punctuated by short
 * silences. The cue is for a wait the user cannot otherwise explain, so it starts only once the
 * silence has outlasted those gaps.
 */
const THINKING_TONE_MIN_SILENCE_MS = 1500;
const DISPLAY_VOLUME_PUBLISH_INTERVAL_MS = 120;
const DISPLAY_VOLUME_CHANGE_EPSILON = 0.02;
const DISPLAY_VOLUME_ATTACK = 0.35;
const DISPLAY_VOLUME_RELEASE = 0.18;

type TurnEventType = Extract<
  AgentStreamEventPayload["type"],
  "turn_started" | "turn_completed" | "turn_failed" | "turn_canceled"
>;

export type VoiceRuntimePhase =
  | "disabled"
  | "starting"
  | "listening"
  | "submitting"
  | "waiting"
  | "playing"
  | "stopping";

export interface VoiceRuntimeSnapshot {
  phase: VoiceRuntimePhase;
  isVoiceMode: boolean;
  isVoiceSwitching: boolean;
  isMuted: boolean;
  activeServerId: string | null;
  activeAgentId: string | null;
  /** The daemon's mic flow; null when the host does not have it or voice is off. */
  listenState: VoiceListenView | null;
  /** The owner's words so far in the turn he is speaking; "" when none or the host sends none. */
  liveText: string;
  /** Spoken words wait for "over" (the "over" send mode); false when the host sends none. */
  waitingForOver: boolean;
}

/**
 * When the daemon turns speech into turns. "always" mode is always `listening`. In "wake" mode
 * the mic sleeps after a send (`asleep`), opens after the agent speaks (`reply_window`, until
 * `endsAt` on this device's clock) and then waits for the wake word or a tap.
 */
export interface VoiceListenView {
  state: "listening" | "asleep" | "reply_window" | "waiting_for_wake";
  mode: "always" | "wake";
  endsAt: number | null;
}

const LISTEN_STATES: Record<VoiceListenView["state"], true> = {
  listening: true,
  asleep: true,
  reply_window: true,
  waiting_for_wake: true,
};

function isListenState(state: string): state is VoiceListenView["state"] {
  return Object.hasOwn(LISTEN_STATES, state);
}

function toListenView(payload: VoiceListenStatePayload, now: number): VoiceListenView | null {
  const { state } = payload;
  if (!isListenState(state)) return null;
  return {
    state,
    mode: payload.mode === "wake" ? "wake" : "always",
    endsAt:
      state === "reply_window" && payload.remainingMs !== undefined
        ? now + payload.remainingMs
        : null,
  };
}

function listenViewsEqual(left: VoiceListenView | null, right: VoiceListenView | null): boolean {
  if (left === right) return true;
  if (!left || !right) return false;
  return left.state === right.state && left.mode === right.mode && left.endsAt === right.endsAt;
}

export interface VoiceRuntimeTelemetrySnapshot {
  volume: number;
  isSpeaking: boolean;
  segmentDuration: number;
}

export interface VoiceSessionAdapter {
  serverId: string;
  setVoiceMode(enabled: boolean, agentId?: string, arrival?: VoiceArrival): Promise<void>;
  sendVoiceAudioChunk(audioData: string, mimeType: string): Promise<void>;
  audioPlayed(chunkId: string): Promise<void>;
  abortRequest(): Promise<void>;
  /** Open a sleeping mic; a host without the mic flow ignores it. */
  wake(source: string): Promise<void>;
  /** What the capture used, for the host's voice trace; a host without it ignores it. */
  reportCapture(capture: CaptureInfo): Promise<void>;
  /** The wake word detector failed and is off, for the host's voice trace; a host without it ignores it. */
  reportWakeWordError(message: string): Promise<void>;
  setAssistantAudioPlaying(isPlaying: boolean): void;
}

export interface VoiceRuntimeDeps {
  engine: AudioEngine;
  getServerInfo(serverId: string): DaemonServerInfo | null;
  activateKeepAwake(tag: string): Promise<void>;
  deactivateKeepAwake(tag: string): Promise<void>;
  loadThinkingCue(): Promise<ThinkingCue>;
  /** "Hey Jarvis" on this device; defaults to the platform detector. */
  wakeWordDetector?: WakeWordDetector;
}

/** A host's "Hey Jarvis" settings (`features.voiceMode.wakeWord`, `wakeWordThreshold`). */
export interface WakeWordSettings {
  enabled: boolean;
  threshold: number;
}

interface RuntimeSessionState {
  adapter: VoiceSessionAdapter;
  connected: boolean;
}

interface ContinuousVoiceUploader {
  reset(): void;
  pushPcmChunk(chunk: Uint8Array): void;
}

interface RuntimeState {
  snapshot: VoiceRuntimeSnapshot;
  telemetry: VoiceRuntimeTelemetrySnapshot;
  turnInProgress: boolean;
  serverSpeechDetected: boolean;
  transportReady: boolean;
  generation: number;
  segmentDurationTimer: ReturnType<typeof setInterval> | null;
  lastDisplayVolumePublishMs: number;
  serverSpeechStartedAt: number | null;
  /** The host setting for the repeating waiting tone. On until the app learns the host turns it off. */
  thinkingSoundEnabled: boolean;
}

type AudioOutputPayload = Extract<SessionOutboundMessage, { type: "audio_output" }>["payload"];

interface StreamingPlaybackChunk {
  id: string;
  chunkIndex: number;
  source: { arrayBuffer(): Promise<ArrayBuffer>; size: number; type: string };
}

interface StreamingPlaybackGroup {
  groupId: string;
  isVoiceMode: boolean;
  shouldPlay: boolean;
  chunks: Map<number, StreamingPlaybackChunk>;
  nextChunkToPlay: number;
  finalChunkIndex: number | null;
  started: boolean;
  ackedChunkIds: Set<string>;
}

interface RuntimePlaybackState {
  groups: Map<string, StreamingPlaybackGroup>;
  orderedGroupIds: string[];
  activeGroupId: string | null;
  processing: boolean;
  generation: number;
}

interface CueState {
  controller: AbortController | null;
  timeout: ReturnType<typeof setTimeout> | null;
}

const INITIAL_SNAPSHOT: VoiceRuntimeSnapshot = {
  phase: "disabled",
  isVoiceMode: false,
  isVoiceSwitching: false,
  isMuted: false,
  activeServerId: null,
  activeAgentId: null,
  listenState: null,
  liveText: "",
  waitingForOver: false,
};

const INITIAL_TELEMETRY: VoiceRuntimeTelemetrySnapshot = {
  volume: 0,
  isSpeaking: false,
  segmentDuration: 0,
};

let nextVoiceRuntimeInstanceId = 1;

function snapshotsEqual(left: VoiceRuntimeSnapshot, right: VoiceRuntimeSnapshot): boolean {
  return (
    left.phase === right.phase &&
    left.isVoiceMode === right.isVoiceMode &&
    left.isVoiceSwitching === right.isVoiceSwitching &&
    left.isMuted === right.isMuted &&
    left.activeServerId === right.activeServerId &&
    left.activeAgentId === right.activeAgentId &&
    listenViewsEqual(left.listenState, right.listenState) &&
    left.liveText === right.liveText &&
    left.waitingForOver === right.waitingForOver
  );
}

function telemetryEqual(
  left: VoiceRuntimeTelemetrySnapshot,
  right: VoiceRuntimeTelemetrySnapshot,
): boolean {
  return (
    left.volume === right.volume &&
    left.isSpeaking === right.isSpeaking &&
    left.segmentDuration === right.segmentDuration
  );
}

export interface VoiceRuntime {
  subscribe(listener: () => void): () => void;
  getSnapshot(): VoiceRuntimeSnapshot;
  subscribeTelemetry(listener: () => void): () => void;
  getTelemetrySnapshot(): VoiceRuntimeTelemetrySnapshot;
  registerSession(adapter: VoiceSessionAdapter): () => void;
  updateSessionConnection(serverId: string, connected: boolean): void;
  handleCapturePcm(chunk: Uint8Array): void;
  handleCaptureVolume(level: number): void;
  handleAudioOutput(serverId: string, payload: AudioOutputPayload): void;
  /** `arrivalSpeech`: said on the new host when voice comes from another one (a spoken "go to"). */
  startVoice(
    serverId: string,
    agentId: string,
    options?: { arrivalSpeech?: string },
  ): Promise<void>;
  stopVoice(): Promise<void>;
  destroy(): Promise<void>;
  toggleMute(): void;
  isVoiceModeForAgent(serverId: string, agentId: string): boolean;
  shouldPlayVoiceAudio(serverId: string): boolean;
  onAssistantAudioStarted(serverId: string): void;
  onAssistantAudioFinished(serverId: string): void;
  onTranscriptionResult(serverId: string, text: string): void;
  onServerSpeechStateChanged(serverId: string, isSpeaking: boolean): void;
  onListenStateChanged(serverId: string, payload: VoiceListenStatePayload): void;
  /** The owner's words so far in the turn he is speaking (`voice.live_text`); "" clears. */
  onLiveText(serverId: string, text: string): void;
  /** Spoken words started or stopped waiting for "over" (`voice.waiting_over`). */
  onWaitingOver(serverId: string, waiting: boolean): void;
  /** The overlay or black screen was tapped, or the wake word was heard. */
  wake(source: string): void;
  /** A host's "Hey Jarvis" settings; null when the host has no wake word. */
  setWakeWordSettings(serverId: string, settings: WakeWordSettings | null): void;
  onTurnEvent(serverId: string, agentId: string, eventType: TurnEventType): void;
  /**
   * Turns the repeating waiting tone on or off. Takes effect at once: a tone that is playing
   * stops. The app sets it from the active host's `features.voiceMode.thinkingSound`; a host that
   * does not have the setting keeps today's behavior, tone on.
   */
  setThinkingSoundEnabled(enabled: boolean): void;
}

export function createVoiceRuntime(deps: VoiceRuntimeDeps): VoiceRuntime {
  const instanceId = nextVoiceRuntimeInstanceId++;
  const listeners = new Set<() => void>();
  const telemetryListeners = new Set<() => void>();
  const sessions = new Map<string, RuntimeSessionState>();
  const state: RuntimeState = {
    snapshot: INITIAL_SNAPSHOT,
    telemetry: INITIAL_TELEMETRY,
    turnInProgress: false,
    serverSpeechDetected: false,
    transportReady: false,
    generation: 0,
    segmentDurationTimer: null,
    lastDisplayVolumePublishMs: 0,
    serverSpeechStartedAt: null,
    thinkingSoundEnabled: true,
  };
  const playback: RuntimePlaybackState = {
    groups: new Map(),
    orderedGroupIds: [],
    activeGroupId: null,
    processing: false,
    generation: 0,
  };
  const cue: CueState = {
    controller: null,
    timeout: null,
  };
  let cueLoad: Promise<ThinkingCue> | null = null;
  function loadCue(): Promise<ThinkingCue> {
    cueLoad ??= deps.loadThinkingCue().catch((error) => {
      cueLoad = null;
      throw error;
    });
    return cueLoad;
  }
  const wakeWordSettings = new Map<string, WakeWordSettings>();
  const wakeWord = createWakeWordController({
    detector: deps.wakeWordDetector ?? createWakeWordDetector(),
    wake: () => onWakeWordHit(),
    send: (pcm) => uploader.pushPcmChunk(pcm),
    reportError: (message) => onWakeWordError(message),
  });
  function emit(): void {
    for (const listener of listeners) {
      listener();
    }
  }

  function emitTelemetry(): void {
    for (const listener of telemetryListeners) {
      listener();
    }
  }

  function patchSnapshot(
    patch:
      | Partial<VoiceRuntimeSnapshot>
      | ((previous: VoiceRuntimeSnapshot) => VoiceRuntimeSnapshot),
  ): void {
    const next =
      typeof patch === "function" ? patch(state.snapshot) : { ...state.snapshot, ...patch };
    if (snapshotsEqual(next, state.snapshot)) {
      return;
    }
    state.snapshot = next;
    reconcileWakeWord();
    emit();
  }

  /**
   * "Hey Jarvis" runs while voice is on and unmuted on a host with the mic flow and the switch
   * on. While the daemon's mic sleeps, capture is held on the device instead of sent.
   */
  function reconcileWakeWord(): void {
    const { isVoiceMode, isMuted, activeServerId, listenState } = state.snapshot;
    const settings = activeServerId ? wakeWordSettings.get(activeServerId) : undefined;
    const run = Boolean(isVoiceMode && !isMuted && listenState && settings?.enabled);
    void wakeWord.setEnabled(run, settings?.threshold ?? 0);
    wakeWord.setHolding(
      listenState?.state === "asleep" || listenState?.state === "waiting_for_wake",
    );
  }

  function onWakeWordHit(): void {
    // wake() cuts the agent's voice first: only a word stops it (talking over it does not).
    api.wake("wake_word");
  }

  function onWakeWordError(message: string): void {
    console.warn("[VoiceRuntime] Wake word failed; it stays off until voice restarts:", message);
    getActiveSession()
      ?.adapter.reportWakeWordError(message)
      .catch((error) =>
        console.warn("[VoiceRuntime] Failed to report the wake word error:", error),
      );
  }

  function patchTelemetry(
    patch:
      | Partial<VoiceRuntimeTelemetrySnapshot>
      | ((previous: VoiceRuntimeTelemetrySnapshot) => VoiceRuntimeTelemetrySnapshot),
  ): void {
    const next =
      typeof patch === "function" ? patch(state.telemetry) : { ...state.telemetry, ...patch };
    if (telemetryEqual(next, state.telemetry)) {
      return;
    }
    state.telemetry = next;
    emitTelemetry();
  }

  function getActiveSession(): RuntimeSessionState | null {
    if (!state.snapshot.activeServerId) {
      return null;
    }
    return sessions.get(state.snapshot.activeServerId) ?? null;
  }

  function decodeAudioChunk(base64: string): Uint8Array {
    return Buffer.from(base64, "base64");
  }

  function toPlaybackSource(
    bytes: Uint8Array,
    format: string,
  ): { arrayBuffer(): Promise<ArrayBuffer>; size: number; type: string } {
    let mimeType: string;
    if (format === "pcm") mimeType = "audio/pcm;rate=24000;bits=16";
    else if (format === "mp3") mimeType = "audio/mpeg";
    else mimeType = `audio/${format}`;

    return {
      size: bytes.byteLength,
      type: mimeType,
      async arrayBuffer() {
        return Uint8Array.from(bytes).buffer;
      },
    };
  }

  function resetPlaybackState(): void {
    playback.generation += 1;
    playback.groups.clear();
    playback.orderedGroupIds = [];
    playback.activeGroupId = null;
    playback.processing = false;
  }

  function isPlaybackActive(): boolean {
    return state.snapshot.phase === "playing" || playback.groups.size > 0;
  }

  /** Cuts the agent's voice here at once: the host was told, or tells us, to stop it. */
  function interruptPlayback(): void {
    const wasPlaying = isPlaybackActive();
    resetPlaybackState();
    stopCue();
    if (wasPlaying) {
      deps.engine.stop();
      deps.engine.clearQueue();
    }
    getActiveSession()?.adapter.setAssistantAudioPlaying(false);
  }

  function activateNextPlaybackGroup(): void {
    while (playback.orderedGroupIds.length > 0) {
      const groupId = playback.orderedGroupIds[0];
      if (playback.groups.has(groupId)) {
        playback.activeGroupId = groupId;
        return;
      }
      playback.orderedGroupIds.shift();
    }
    playback.activeGroupId = null;
  }

  function retireFinishedGroup(
    group: { groupId: string; started: boolean; isVoiceMode: boolean },
    serverId: string,
  ): void {
    playback.groups.delete(group.groupId);
    if (playback.orderedGroupIds[0] === group.groupId) {
      playback.orderedGroupIds.shift();
    } else {
      playback.orderedGroupIds = playback.orderedGroupIds.filter(
        (value) => value !== group.groupId,
      );
    }
    if (group.started && group.isVoiceMode) {
      api.onAssistantAudioFinished(serverId);
    }
  }

  function acknowledgeChunk(chunkId: string): void {
    const activeSession = getActiveSession();
    if (!activeSession) {
      return;
    }
    void activeSession.adapter.audioPlayed(chunkId).catch((error) => {
      console.warn("[VoiceRuntime] Failed to confirm audio playback:", error);
    });
  }

  async function processPlaybackQueue(serverId: string): Promise<void> {
    if (playback.processing) {
      return;
    }

    playback.processing = true;
    const generation = playback.generation;
    try {
      while (playback.activeGroupId) {
        if (generation !== playback.generation) {
          return;
        }

        const group = playback.groups.get(playback.activeGroupId);
        if (!group) {
          activateNextPlaybackGroup();
          continue;
        }

        const nextChunk = group.chunks.get(group.nextChunkToPlay);
        if (!nextChunk) {
          const groupIsFinished =
            group.finalChunkIndex !== null && group.nextChunkToPlay > group.finalChunkIndex;
          if (!groupIsFinished) {
            return;
          }
          retireFinishedGroup(group, serverId);
          activateNextPlaybackGroup();
          continue;
        }

        group.chunks.delete(group.nextChunkToPlay);

        if (group.shouldPlay && !group.started && group.isVoiceMode) {
          group.started = true;
          api.onAssistantAudioStarted(serverId);
        }

        try {
          if (group.shouldPlay) {
            await deps.engine.play(nextChunk.source);
          }
        } catch (error) {
          if (generation !== playback.generation) {
            return;
          }
          console.error(`[VoiceRuntime] play error chunk=${group.nextChunkToPlay}:`, error);
        }

        if (generation !== playback.generation) {
          return;
        }

        if (!group.ackedChunkIds.has(nextChunk.id)) {
          group.ackedChunkIds.add(nextChunk.id);
          acknowledgeChunk(nextChunk.id);
        }

        group.nextChunkToPlay += 1;
      }
    } finally {
      if (generation === playback.generation) {
        playback.processing = false;
      }
    }
  }

  function clearSegmentDurationTimer(): void {
    if (state.segmentDurationTimer) {
      clearInterval(state.segmentDurationTimer);
      state.segmentDurationTimer = null;
    }
  }

  function reconcileSegmentDurationTimer(): void {
    if (!state.serverSpeechDetected) {
      clearSegmentDurationTimer();
      patchTelemetry((prev) => ({ ...prev, segmentDuration: 0 }));
      return;
    }

    if (state.segmentDurationTimer) {
      return;
    }

    state.segmentDurationTimer = setInterval(() => {
      const startedAt = state.serverSpeechStartedAt;
      patchTelemetry((prev) => ({
        ...prev,
        segmentDuration: startedAt ? Date.now() - startedAt : 0,
      }));
    }, 100);
  }

  function canPlayCue(): boolean {
    return (
      state.thinkingSoundEnabled &&
      state.snapshot.isVoiceMode &&
      state.snapshot.phase === "waiting" &&
      !state.telemetry.isSpeaking
    );
  }

  function stopCue(): void {
    cue.controller?.abort();
    cue.controller = null;
    if (cue.timeout) {
      clearTimeout(cue.timeout);
      cue.timeout = null;
    }
  }

  function resetCaptureTelemetry(): void {
    clearSegmentDurationTimer();
    state.serverSpeechStartedAt = null;
    patchTelemetry({ ...INITIAL_TELEMETRY });
  }

  function reconcileCue(): void {
    if (!canPlayCue()) {
      stopCue();
      return;
    }
    if (cue.controller) {
      return;
    }
    const controller = new AbortController();
    cue.controller = controller;

    const playNext = () => {
      if (controller.signal.aborted) {
        return;
      }
      let repeatDelayMs = THINKING_TONE_REPEAT_GAP_MS;
      void loadCue()
        .then((thinkingCue) => {
          repeatDelayMs += thinkingCue.durationMs;
          return deps.engine.play(thinkingCue.source, controller.signal);
        })
        .catch((error) => {
          if (controller.signal.aborted) {
            return;
          }
          console.warn(`[VoiceRuntime#${instanceId}] Cue playback failed:`, error);
        })
        .finally(() => {
          if (controller.signal.aborted) {
            return;
          }
          cue.timeout = setTimeout(playNext, repeatDelayMs);
        });
    };

    cue.timeout = setTimeout(playNext, THINKING_TONE_MIN_SILENCE_MS);
  }

  const uploader: ContinuousVoiceUploader = {
    reset() {},
    pushPcmChunk(chunk) {
      const activeSession = getActiveSession();
      if (
        !activeSession ||
        !state.transportReady ||
        !state.snapshot.isVoiceMode ||
        chunk.byteLength === 0
      ) {
        return;
      }

      const base64 = Buffer.from(chunk).toString("base64");

      void activeSession.adapter.sendVoiceAudioChunk(base64, PCM_MIME_TYPE).catch((error) => {
        console.error(`[VoiceRuntime#${instanceId}] Failed to send audio chunk:`, error);
      });
    },
  };

  function resetToDisabledState(): void {
    state.transportReady = false;
    state.turnInProgress = false;
    state.serverSpeechDetected = false;
    state.lastDisplayVolumePublishMs = 0;
    uploader.reset();
    resetCaptureTelemetry();
    patchSnapshot({ ...INITIAL_SNAPSHOT });
  }

  function publishDisplayVolume(level: number, nowMs: number): void {
    const previousVolume = state.telemetry.volume;
    const smoothing = level >= previousVolume ? DISPLAY_VOLUME_ATTACK : DISPLAY_VOLUME_RELEASE;
    const nextVolume = Math.max(
      0,
      Math.min(1, previousVolume + (level - previousVolume) * smoothing),
    );
    const enoughTimeElapsed =
      nowMs - state.lastDisplayVolumePublishMs >= DISPLAY_VOLUME_PUBLISH_INTERVAL_MS;
    const enoughChange = Math.abs(nextVolume - previousVolume) >= DISPLAY_VOLUME_CHANGE_EPSILON;

    if (!enoughTimeElapsed && !enoughChange) {
      return;
    }

    state.lastDisplayVolumePublishMs = nowMs;
    patchTelemetry((prev) => ({
      ...prev,
      volume: Number(nextVolume.toFixed(3)),
    }));
  }

  async function performLocalStop(): Promise<void> {
    stopCue();
    uploader.reset();
    resetPlaybackState();
    deps.engine.stop();
    deps.engine.clearQueue();
    await deps.engine.stopCapture().catch(() => undefined);
    await deps.deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => undefined);
    getActiveSession()?.adapter.setAssistantAudioPlaying(false);
    resetToDisabledState();
  }

  /** Once per voice start on a host: the trace then says which capture made each turn. */
  function reportCapture(adapter: VoiceSessionAdapter): void {
    const capture = deps.engine.captureInfo?.();
    if (!capture) return;
    adapter.reportCapture(capture).catch((error: unknown) => {
      console.warn("[VoiceRuntime] Failed to report the capture:", error);
    });
  }

  async function resyncVoiceMode(serverId: string): Promise<void> {
    if (!acceptsVoiceEvents(serverId) || !state.snapshot.activeAgentId) {
      return;
    }

    const activeSession = getActiveSession();
    if (!activeSession || !activeSession.connected) {
      return;
    }

    const generation = state.generation;
    patchSnapshot((prev) => ({ ...prev, isVoiceSwitching: true }));
    try {
      await activeSession.adapter.setVoiceMode(true, state.snapshot.activeAgentId);
      if (generation === state.generation) {
        state.transportReady = true;
        reportCapture(activeSession.adapter);
      }
    } finally {
      if (generation === state.generation) {
        patchSnapshot((prev) => ({ ...prev, isVoiceSwitching: false }));
      }
    }
  }

  function acceptsVoiceEvents(serverId: string): boolean {
    return (
      state.snapshot.isVoiceMode &&
      state.snapshot.activeServerId === serverId &&
      state.snapshot.phase !== "stopping" &&
      state.snapshot.phase !== "disabled"
    );
  }

  const api: VoiceRuntime = {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    getSnapshot() {
      return state.snapshot;
    },

    subscribeTelemetry(listener) {
      telemetryListeners.add(listener);
      return () => {
        telemetryListeners.delete(listener);
      };
    },

    getTelemetrySnapshot() {
      return state.telemetry;
    },

    registerSession(adapter) {
      sessions.set(adapter.serverId, {
        adapter,
        connected: true,
      });

      return () => {
        const activeServerId = state.snapshot.activeServerId;
        sessions.delete(adapter.serverId);
        if (activeServerId === adapter.serverId) {
          void performLocalStop();
        }
      };
    },

    updateSessionConnection(serverId, connected) {
      const session = sessions.get(serverId);
      if (!session) {
        return;
      }
      session.connected = connected;
      if (state.snapshot.activeServerId !== serverId) {
        return;
      }
      if (!connected) {
        state.transportReady = false;
        return;
      }
      void resyncVoiceMode(serverId);
    },

    handleCapturePcm(chunk) {
      if (!state.snapshot.isVoiceMode || state.snapshot.isMuted) {
        return;
      }
      if (wakeWord.handleCapture(chunk)) return;
      uploader.pushPcmChunk(chunk);
    },

    handleCaptureVolume(level) {
      if (state.snapshot.phase === "stopping") return;
      const nowMs = Date.now();
      const displayLevel = state.snapshot.isMuted ? 0 : level;
      publishDisplayVolume(displayLevel, nowMs);
      if (!state.snapshot.isVoiceMode || state.snapshot.isMuted) {
        patchTelemetry((prev) => ({
          ...prev,
          isSpeaking: false,
          segmentDuration: 0,
        }));
        return;
      }

      patchTelemetry((prev) => ({
        ...prev,
        isSpeaking: state.serverSpeechDetected,
      }));
      reconcileSegmentDurationTimer();
      reconcileCue();
    },

    handleAudioOutput(serverId, payload) {
      if (
        serverId !== state.snapshot.activeServerId ||
        !state.snapshot.isVoiceMode ||
        !payload.isVoiceMode
      ) {
        return;
      }

      if (state.snapshot.phase === "stopping") {
        acknowledgeChunk(payload.id);
        return;
      }

      const groupId = payload.groupId ?? payload.id;
      const chunkIndex = payload.chunkIndex ?? 0;
      const decoded = decodeAudioChunk(payload.audio);

      let group = playback.groups.get(groupId);
      if (!group) {
        group = {
          groupId,
          isVoiceMode: payload.isVoiceMode,
          shouldPlay: api.shouldPlayVoiceAudio(serverId),
          chunks: new Map(),
          nextChunkToPlay: 0,
          finalChunkIndex: null,
          started: false,
          ackedChunkIds: new Set(),
        };
        playback.groups.set(groupId, group);
        playback.orderedGroupIds.push(groupId);
        if (!playback.activeGroupId) {
          playback.activeGroupId = groupId;
        }
      }

      group.chunks.set(chunkIndex, {
        id: payload.id,
        chunkIndex,
        source: toPlaybackSource(decoded, payload.format),
      });
      if (payload.isLastChunk) {
        group.finalChunkIndex = chunkIndex;
      }

      void processPlaybackQueue(serverId);
    },

    async startVoice(serverId, agentId, options = {}) {
      const session = sessions.get(serverId);
      if (!session) {
        throw new Error(`Voice runtime is not ready for host ${serverId}`);
      }
      if (!session.connected) {
        throw new Error(`Host ${serverId} is not connected`);
      }

      const serverInfo = deps.getServerInfo(serverId);
      const unavailableMessage = resolveVoiceUnavailableMessage({
        serverInfo,
        mode: "voice",
      });
      if (unavailableMessage) {
        throw new Error(unavailableMessage);
      }

      const previousServerId = state.snapshot.activeServerId;
      const previousAgentId = state.snapshot.activeAgentId;
      const generation = state.generation + 1;
      let enabledCurrentVoiceMode = false;
      state.generation = generation;
      state.transportReady = false;
      patchSnapshot((prev) => ({
        ...prev,
        isVoiceSwitching: true,
        phase: "starting",
        activeServerId: serverId,
        activeAgentId: agentId,
        listenState: null,
        liveText: "",
        waitingForOver: false,
      }));

      try {
        let arrival: VoiceArrival | undefined;
        if (
          state.snapshot.isVoiceMode &&
          previousServerId &&
          (previousServerId !== serverId || previousAgentId !== agentId)
        ) {
          const previousSession = sessions.get(previousServerId);
          if (previousSession) {
            previousSession.adapter.setAssistantAudioPlaying(false);
            await previousSession.adapter.setVoiceMode(false);
          }
          // Voice changes host: the new host says where it arrived and "go back" returns here.
          if (previousServerId !== serverId && previousAgentId) {
            arrival = {
              previous: { serverId: previousServerId, agentId: previousAgentId },
              ...(options.arrivalSpeech ? { speech: options.arrivalSpeech } : {}),
            };
          }
        }

        await deps.activateKeepAwake(KEEP_AWAKE_TAG).catch((error) => {
          console.warn("[VoiceRuntime] Failed to activate keep-awake:", error);
        });

        await deps.engine.initialize();
        await session.adapter.setVoiceMode(true, agentId, arrival);
        enabledCurrentVoiceMode = true;
        await deps.engine.startCapture();
        if (state.generation !== generation) {
          return;
        }
        reportCapture(session.adapter);

        state.transportReady = true;
        state.turnInProgress = false;
        uploader.reset();
        resetCaptureTelemetry();
        patchSnapshot((prev) => ({
          ...prev,
          isVoiceMode: true,
          isVoiceSwitching: false,
          phase: "listening",
          isMuted: deps.engine.isMuted(),
        }));
      } catch (error) {
        if (enabledCurrentVoiceMode) {
          await session.adapter.setVoiceMode(false).catch(() => undefined);
        }
        await performLocalStop();
        throw error;
      }
    },

    async stopVoice() {
      const activeSession = getActiveSession();
      const generation = state.generation + 1;
      state.generation = generation;
      patchSnapshot((prev) => ({
        ...prev,
        isVoiceSwitching: true,
        phase: "stopping",
      }));

      try {
        stopCue();
        state.serverSpeechDetected = false;
        resetCaptureTelemetry();
        uploader.reset();
        state.transportReady = false;
        resetPlaybackState();
        deps.engine.stop();
        deps.engine.clearQueue();
        activeSession?.adapter.setAssistantAudioPlaying(false);
        try {
          if (activeSession) {
            await activeSession.adapter.setVoiceMode(false);
          }
        } finally {
          // An unreachable daemon must not keep the microphone or the screen wake lock held.
          await deps.engine.stopCapture().catch(() => undefined);
          await deps.deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => undefined);
        }
      } finally {
        if (state.generation === generation) {
          resetToDisabledState();
        }
      }
    },

    async destroy() {
      await this.stopVoice().catch(() => undefined);
      wakeWord.dispose();
      await deps.engine.destroy();
      listeners.clear();
      telemetryListeners.clear();
      sessions.clear();
    },

    toggleMute() {
      const nextMuted = deps.engine.toggleMute();
      if (nextMuted) {
        uploader.reset();
        resetCaptureTelemetry();
        patchSnapshot((prev) => ({
          ...prev,
          isMuted: true,
        }));
        reconcileCue();
        return;
      }

      patchSnapshot((prev) => ({ ...prev, isMuted: false }));
    },

    isVoiceModeForAgent(serverId, agentId) {
      return (
        state.snapshot.isVoiceMode &&
        state.snapshot.activeServerId === serverId &&
        state.snapshot.activeAgentId === agentId
      );
    },

    shouldPlayVoiceAudio: acceptsVoiceEvents,

    onAssistantAudioStarted(serverId) {
      if (!acceptsVoiceEvents(serverId)) {
        return;
      }
      stopCue();
      getActiveSession()?.adapter.setAssistantAudioPlaying(true);
      patchSnapshot((prev) => ({ ...prev, phase: "playing" }));
    },

    onAssistantAudioFinished(serverId) {
      if (state.snapshot.activeServerId !== serverId) {
        return;
      }

      getActiveSession()?.adapter.setAssistantAudioPlaying(false);
      if (!acceptsVoiceEvents(serverId)) {
        return;
      }

      if (state.turnInProgress) {
        patchSnapshot((prev) => ({ ...prev, phase: "waiting" }));
        reconcileCue();
        return;
      }

      patchSnapshot((prev) => ({ ...prev, phase: "listening" }));
      reconcileCue();
    },

    onTranscriptionResult(serverId, text) {
      if (!acceptsVoiceEvents(serverId)) {
        return;
      }

      patchSnapshot((prev) => ({ ...prev, liveText: "" }));
      if (text.trim()) {
        state.turnInProgress = true;
        patchSnapshot((prev) => ({ ...prev, phase: "waiting" }));
        reconcileCue();
        return;
      }

      state.turnInProgress = false;
      patchSnapshot((prev) => ({ ...prev, phase: "listening" }));
      stopCue();
    },

    onServerSpeechStateChanged(serverId, isSpeaking) {
      if (!acceptsVoiceEvents(serverId)) {
        return;
      }

      state.serverSpeechDetected = isSpeaking;
      state.serverSpeechStartedAt = isSpeaking ? (state.serverSpeechStartedAt ?? Date.now()) : null;
      if (isSpeaking) interruptPlayback();
      patchTelemetry((prev) => ({
        ...prev,
        isSpeaking,
      }));
      reconcileSegmentDurationTimer();
      reconcileCue();
    },

    onListenStateChanged(serverId, payload) {
      // Accepted while starting too: the host sends the first state before it answers.
      if (serverId !== state.snapshot.activeServerId || state.snapshot.phase === "disabled") {
        return;
      }
      patchSnapshot((prev) => ({ ...prev, listenState: toListenView(payload, Date.now()) }));
    },

    onLiveText(serverId, text) {
      if (serverId !== state.snapshot.activeServerId || !state.snapshot.isVoiceMode) return;
      patchSnapshot((prev) => ({ ...prev, liveText: text }));
    },

    onWaitingOver(serverId, waiting) {
      if (serverId !== state.snapshot.activeServerId || !state.snapshot.isVoiceMode) return;
      patchSnapshot((prev) => ({ ...prev, waitingForOver: waiting }));
    },

    wake(source) {
      if (!state.snapshot.isVoiceMode) return;
      // A wake while the agent speaks stops its voice here first; the host stops sending it.
      if (isPlaybackActive()) interruptPlayback();
      getActiveSession()
        ?.adapter.wake(source)
        .catch((error) => console.warn("[VoiceRuntime] Failed to wake the mic:", error));
    },

    setWakeWordSettings(serverId, settings) {
      if (settings) wakeWordSettings.set(serverId, settings);
      else wakeWordSettings.delete(serverId);
      if (serverId === state.snapshot.activeServerId) reconcileWakeWord();
    },

    onTurnEvent(serverId, agentId, eventType) {
      if (!acceptsVoiceEvents(serverId) || state.snapshot.activeAgentId !== agentId) {
        return;
      }

      if (eventType === "turn_started") {
        state.turnInProgress = true;
        if (state.snapshot.phase !== "playing") {
          patchSnapshot((prev) => ({ ...prev, phase: "waiting" }));
          reconcileCue();
        }
        return;
      }

      state.turnInProgress = false;
      if (state.snapshot.phase !== "playing") {
        patchSnapshot((prev) => ({ ...prev, phase: "listening" }));
      }
      stopCue();
    },

    setThinkingSoundEnabled(enabled) {
      if (state.thinkingSoundEnabled === enabled) {
        return;
      }
      state.thinkingSoundEnabled = enabled;
      reconcileCue();
    },
  };

  return api;
}
