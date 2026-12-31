import { Buffer } from "node:buffer";
import type { Logger } from "pino";
import { v4 as uuidv4 } from "uuid";

import { Pcm16MonoResampler } from "../../agent/pcm16-resampler.js";
import { parsePcmRateFromFormat } from "../../speech/audio.js";
import type {
  SpeechToTextProvider,
  StreamingTranscriptionEvent,
  StreamingTranscriptionSession,
} from "../../speech/speech-provider.js";
import type { VoiceTerms } from "../../speech/voice-terms.js";
import type {
  SmartEndVerdict,
  TurnDetectionProvider,
} from "../../speech/turn-detection-provider.js";

// The final transcript of a turn can take a while: local STT decodes long turns in pieces while
// they are spoken (`sherpa-parakeet-stt.ts`), but the last piece and a slow provider still take
// time. The timeout is a safety net for a stuck provider, not the expected path.
const VOICE_FINAL_TRANSCRIPT_BASE_TIMEOUT_MS = 10_000;
const VOICE_FINAL_TRANSCRIPT_TIMEOUT_PER_SPEECH_MS = 0.5;
const VOICE_FINAL_TRANSCRIPT_MAX_TIMEOUT_MS = 120_000;
// Longer than the slowest VAD confirm window (800 ms) plus its frame latency.
const STT_PREROLL_MS = 1500;
// Speech-to-text sends the opening of a turn within about a second; none after this long means
// it is not hearing words (a dead mic, a stuck worker).
export const VOICE_NO_TEXT_WARNING_MS = 10_000;

function finalTranscriptTimeoutMs(speechMs: number): number {
  return Math.min(
    VOICE_FINAL_TRANSCRIPT_MAX_TIMEOUT_MS,
    VOICE_FINAL_TRANSCRIPT_BASE_TIMEOUT_MS +
      Math.round(Math.max(0, speechMs) * VOICE_FINAL_TRANSCRIPT_TIMEOUT_PER_SPEECH_MS),
  );
}

const FILLER_PARTIAL_WORDS = new Set([
  "uh",
  "um",
  "ah",
  "eh",
  "er",
  "hmm",
  "mm",
  "mmm",
  "mhm",
  "huh",
  "uhhuh",
  "uh-huh",
  "oh",
]);

function isFillerOnlyPartial(transcript: string): boolean {
  const tokens = transcript
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s'-]/gu, "")
    .split(/\s+/)
    .filter(Boolean);
  if (tokens.length === 0) {
    return true;
  }
  return tokens.every((token) => FILLER_PARTIAL_WORDS.has(token));
}

type VoiceInputState =
  | { status: "idle" }
  | { status: "listening" }
  | {
      status: "capturing";
      utteranceId: string;
      startedAt: number;
    };

export interface VoiceTurnControllerCallbacks {
  onSpeechStarted(input: { turnId: string }): Promise<void>;
  onSpeechStopped(input: { turnId: string; speechMs: number }): Promise<void>;
  onPartialTranscript(input: { segmentId: string; transcript: string }): Promise<void>;
  onFinalTranscript(input: VoiceFinalTranscript): Promise<void>;
  /** The end-of-talk model's call on a pause (smart end only). */
  onSmartEndVerdict?(input: { turnId: string | null } & SmartEndVerdict): void;
  onError(error: Error): void;
  /** Voice went off while a turn was spoken or waiting for its text. */
  onTurnLost?(input: VoiceLostTurn): void;
  /** A turn has been spoken for `VOICE_NO_TEXT_WARNING_MS` and speech-to-text gave no text yet. */
  onNoText?(input: { turnId: string; speechMs: number }): void;
}

export interface VoiceTurnController {
  start(): Promise<void>;
  stop(): Promise<void>;
  appendClientChunk(input: { audioBase64: string; format: string }): Promise<void>;
  /** Shorter confirm window while a short command word is expected; `null` restores the default. */
  setSpeechConfirmMs(ms: number | null): void;
  /** Smart end-of-talk on or off for the turns that follow. */
  setSmartEnd(enabled: boolean): void;
  /**
   * The mic flow closed the mic: forget listening audio (the STT pre-roll and the VAD's
   * unconfirmed speech) so it never joins the turn after the next wake. A turn being captured
   * is kept.
   */
  dropListeningAudio(): void;
}

interface TranscriptSegmentMeta {
  language?: string;
  avgLogprob?: number;
  isLowConfidence?: boolean;
  provider?: string;
  fallbackReason?: string;
}

export interface VoiceFinalTranscript {
  segmentId: string;
  transcript: string;
  language?: string;
  avgLogprob?: number;
  isLowConfidence?: boolean;
  /** The speech-to-text provider that heard the turn ("local" after a cloud fallback). */
  provider: string;
  /** Set when the cloud provider was skipped or failed and the local model heard the turn. */
  fallbackReason?: string;
  durationMs: number;
  turnId: string;
  speechMs: number;
  /** From the end of speech to delivery. */
  waitMs: number;
  partialCount: number;
  /** "timeout": delivered without every final transcript. */
  outcome: "complete" | "timeout";
  usedPartial: boolean;
  /** What speech-to-text heard for this turn, when `captureAudio` was on at its start. */
  audio?: { pcm16: Buffer[]; sampleRate: number };
}

/** A turn that ended without text reaching the agent. */
export interface VoiceLostTurn {
  turnId: string;
  reason: string;
  speechMs: number;
  /** The newest partial text, which may be the start of what was said. */
  partialText: string;
  audio: { pcm16: Buffer[]; sampleRate: number } | null;
}

function joinPartials(partialsBySegmentId: Map<string, string>): string {
  return [...partialsBySegmentId.values()]
    .map((text) => text.trim())
    .filter(Boolean)
    .join(" ");
}

// A turn whose speech has stopped and whose final transcript is still on its way. Several can be
// pending at once when the user starts speaking again before STT finishes the previous turn; they
// are delivered in the order they were spoken.
interface FinalizingVoiceTurn {
  turnId: string;
  startedAt: number;
  endedAt: number;
  // The segment partials came from while capturing, before any commit was acknowledged.
  activeSegmentId: string | null;
  committedSegmentIds: string[];
  transcriptsBySegmentId: Map<string, string>;
  finalTranscriptSegmentIds: Set<string>;
  transcriptMetaBySegmentId: Map<string, TranscriptSegmentMeta>;
  partialsBySegmentId: Map<string, string>;
  partialCount: number;
  audio: { pcm16: Buffer[]; sampleRate: number } | null;
  timeoutMs: number;
  timeout: ReturnType<typeof setTimeout>;
  // Set once the turn may be delivered; delivery still waits for every older turn.
  outcome: "complete" | "timeout" | null;
}

export function createVoiceTurnController(params: {
  logger: Logger;
  turnDetection: TurnDetectionProvider;
  stt: SpeechToTextProvider;
  sttLanguage?: string;
  /** The voice chat's words for speech-to-text (`speech/voice-terms.ts`). */
  terms?: () => VoiceTerms | undefined;
  /** Keep each turn's speech-to-text audio for the voice trace; read at every speech start. */
  captureAudio?: () => boolean;
  callbacks: VoiceTurnControllerCallbacks;
}): VoiceTurnController {
  const detector = params.turnDetection.createSession({
    logger: params.logger.child({ component: "turn-detection" }),
  });

  let state: VoiceInputState = { status: "idle" };
  let resampler: Pcm16MonoResampler | null = null;
  let sttSession: StreamingTranscriptionSession | null = null;
  let sttResampler: Pcm16MonoResampler | null = null;
  let inputRate = detector.requiredSampleRate;
  let sttInputRate = 0;
  let queued = Promise.resolve();
  let activeTranscriptSegmentId: string | null = null;
  // Every new partial of the turn is passed on: stop words while the agent speaks are matched on
  // them (`stop-words.ts`).
  let lastPartialTranscript: string | null = null;
  let reconnectAttemptedForTurn = false;
  const sealedTranscriptSegmentIds = new Set<string>();
  // Newest partial per segment for the turn being captured, handed to its finalizing turn.
  let capturingPartialsBySegmentId = new Map<string, string>();
  let capturingPartialCount = 0;
  // The turn's speech-to-text audio, kept for the voice trace when `captureAudio` is on.
  let capturingAudio: Buffer[] | null = null;
  let finalizingTurns: FinalizingVoiceTurn[] = [];
  // Segments of turns delivered on timeout; a final that shows up later is logged, not lost silently.
  const timedOutSegmentIds = new Set<string>();
  // Fires once a turn has been spoken for VOICE_NO_TEXT_WARNING_MS with no text at all.
  let noTextTimer: ReturnType<typeof setTimeout> | undefined;

  function clearNoTextTimer(): void {
    clearTimeout(noTextTimer);
    noTextTimer = undefined;
  }

  // Listening audio waits here instead of streaming to STT. It covers the VAD confirm delay, so
  // the first syllable of a confirmed turn is kept; older audio is dropped, so a sound the VAD
  // rejected (a lone short word, a cough) never joins the next transcript.
  let sttPreroll: Buffer[] = [];
  let sttPrerollBytes = 0;

  function fail(error: unknown): void {
    params.callbacks.onError(error instanceof Error ? error : new Error(String(error)));
  }

  function firePartialTranscript(segmentId: string, transcript: string): void {
    if (transcript === lastPartialTranscript || state.status !== "capturing") {
      return;
    }

    lastPartialTranscript = transcript;
    void runSerial(async () => {
      await params.callbacks.onPartialTranscript({ segmentId, transcript });
    });
  }

  function clearFinalizingTurns(): void {
    for (const turn of finalizingTurns) {
      clearTimeout(turn.timeout);
    }
    finalizingTurns = [];
  }

  function getFinalizingTurnForSegment(segmentId: string): FinalizingVoiceTurn | null {
    const pending = finalizingTurns.filter((turn) => turn.outcome === null);
    const owner = pending.find((turn) => turn.committedSegmentIds.includes(segmentId));
    if (owner) {
      return owner;
    }

    return (
      pending.find(
        (turn) =>
          turn.committedSegmentIds.length === 0 &&
          (turn.activeSegmentId === null || turn.activeSegmentId === segmentId),
      ) ?? null
    );
  }

  // Each turn commits once, so the oldest pending turn without a committed segment owns the next
  // commit. A provider that commits several segments for one turn appends them to the newest turn.
  function getFinalizingTurnForCommit(): FinalizingVoiceTurn | null {
    const pending = finalizingTurns.filter((turn) => turn.outcome === null);
    return pending.find((turn) => turn.committedSegmentIds.length === 0) ?? pending.at(-1) ?? null;
  }

  function getOrderedSegmentIds(turn: FinalizingVoiceTurn): string[] {
    if (turn.committedSegmentIds.length > 0) {
      return turn.committedSegmentIds;
    }

    return [...new Set([...turn.finalTranscriptSegmentIds, ...turn.partialsBySegmentId.keys()])];
  }

  function assembleFinalTranscript(turn: FinalizingVoiceTurn): VoiceFinalTranscript {
    const orderedSegmentIds = getOrderedSegmentIds(turn);
    const orderedFinalSegmentIds = orderedSegmentIds.filter((segmentId) =>
      turn.finalTranscriptSegmentIds.has(segmentId),
    );
    let usedPartial = false;
    const transcript = orderedSegmentIds
      .map((segmentId) => {
        if (turn.finalTranscriptSegmentIds.has(segmentId)) {
          return turn.transcriptsBySegmentId.get(segmentId)?.trim() ?? "";
        }
        // No final arrived (timeout): the newest partial beats dropping what the user said.
        const partial = turn.partialsBySegmentId.get(segmentId)?.trim() ?? "";
        if (partial) {
          usedPartial = true;
        }
        return partial;
      })
      .filter((segment) => segment.length > 0)
      .join(" ")
      .trim();
    const orderedFinalMeta = orderedFinalSegmentIds
      .map((segmentId) => turn.transcriptMetaBySegmentId.get(segmentId))
      .filter((meta): meta is TranscriptSegmentMeta => Boolean(meta));
    const language = orderedFinalMeta.find((meta) => meta.language)?.language;
    // A fallback in any segment is what the trace should show for the turn.
    const fallbackMeta = orderedFinalMeta.find((meta) => meta.fallbackReason);
    const fallbackReason = fallbackMeta?.fallbackReason;
    const provider = (fallbackMeta ?? orderedFinalMeta.at(-1))?.provider ?? params.stt.id;
    const singleSegmentMeta = orderedFinalMeta.length === 1 ? orderedFinalMeta[0] : null;
    const allLowConfidence =
      !usedPartial &&
      orderedFinalMeta.length > 0 &&
      orderedFinalMeta.every((meta) => meta.isLowConfidence === true);

    const now = Date.now();
    return {
      segmentId: turn.committedSegmentIds[0] ?? orderedSegmentIds[0] ?? turn.turnId,
      transcript,
      ...(language ? { language } : {}),
      ...(singleSegmentMeta?.avgLogprob !== undefined
        ? { avgLogprob: singleSegmentMeta.avgLogprob }
        : {}),
      ...(allLowConfidence ? { isLowConfidence: true } : {}),
      provider,
      ...(fallbackReason ? { fallbackReason } : {}),
      durationMs: Math.max(0, now - turn.startedAt),
      turnId: turn.turnId,
      speechMs: Math.max(0, turn.endedAt - turn.startedAt),
      waitMs: Math.max(0, now - turn.endedAt),
      partialCount: turn.partialCount,
      outcome: turn.outcome === "timeout" ? "timeout" : "complete",
      usedPartial,
      ...(turn.audio ? { audio: turn.audio } : {}),
    };
  }

  function deliverFinalTranscript(turn: FinalizingVoiceTurn): void {
    const finalTranscript = assembleFinalTranscript(turn);
    if (turn.outcome === "timeout") {
      for (const segmentId of turn.committedSegmentIds) {
        if (!turn.finalTranscriptSegmentIds.has(segmentId)) {
          timedOutSegmentIds.add(segmentId);
        }
      }
      params.logger.warn(
        {
          turnId: turn.turnId,
          committedSegments: turn.committedSegmentIds.length,
          receivedFinals: turn.finalTranscriptSegmentIds.size,
          timeoutMs: turn.timeoutMs,
          usedPartial: finalTranscript.usedPartial,
          transcriptLength: finalTranscript.transcript.length,
        },
        "voice_turn.final_transcript_timeout",
      );
    }

    void runSerial(async () => {
      await params.callbacks.onFinalTranscript(finalTranscript);
    });
  }

  function markTurnReady(turn: FinalizingVoiceTurn, outcome: "complete" | "timeout"): void {
    if (turn.outcome !== null) {
      return;
    }

    turn.outcome = outcome;
    clearTimeout(turn.timeout);
    let next = finalizingTurns[0];
    while (next?.outcome) {
      finalizingTurns.shift();
      deliverFinalTranscript(next);
      next = finalizingTurns[0];
    }
  }

  function maybeCompleteTurn(turn: FinalizingVoiceTurn): void {
    if (turn.outcome !== null || turn.committedSegmentIds.length === 0) {
      return;
    }

    const allCommittedSegmentsFinal = turn.committedSegmentIds.every((segmentId) =>
      turn.finalTranscriptSegmentIds.has(segmentId),
    );
    if (allCommittedSegmentsFinal) {
      markTurnReady(turn, "complete");
    }
  }

  async function reconnectSttSession(): Promise<void> {
    const previousSession = sttSession;
    sttSession = null;
    sttResampler = null;
    sttInputRate = 0;
    previousSession?.close();

    try {
      const nextSession = createSttSession();
      await nextSession.connect();
      sttSession = nextSession;
      params.logger.info("voice_turn.stt_reconnected");
    } catch (error) {
      fail(error);
      params.logger.warn({ err: error }, "voice_turn.stt_reconnect_failed");
    }
  }

  function handleSttError(error: unknown): void {
    fail(error);
    params.logger.warn({ err: error }, "voice_turn.stt_error");
    if (reconnectAttemptedForTurn) {
      sttSession?.close();
      sttSession = null;
      return;
    }

    reconnectAttemptedForTurn = true;
    void runSerial(reconnectSttSession);
  }

  // Voice went off before these turns got their text: what was heard so far, for the trace.
  function collectTurnsLostOnStop(): VoiceLostTurn[] {
    const now = Date.now();
    const lost: VoiceLostTurn[] = finalizingTurns
      .filter((turn) => turn.outcome === null)
      .map((turn) => ({
        turnId: turn.turnId,
        reason: "voice turned off before the text came",
        speechMs: Math.max(0, turn.endedAt - turn.startedAt),
        partialText: joinPartials(turn.partialsBySegmentId),
        audio: turn.audio,
      }));
    if (state.status === "capturing") {
      lost.push({
        turnId: state.utteranceId,
        reason: "voice turned off mid-turn",
        speechMs: Math.max(0, now - state.startedAt),
        partialText: joinPartials(capturingPartialsBySegmentId),
        audio:
          capturingAudio && sttSession
            ? { pcm16: capturingAudio, sampleRate: sttSession.requiredSampleRate }
            : null,
      });
    }
    return lost;
  }

  function handleFinalSttTranscript(event: StreamingTranscriptionEvent): void {
    const turn = getFinalizingTurnForSegment(event.segmentId);
    if (!turn) {
      if (timedOutSegmentIds.delete(event.segmentId)) {
        params.logger.warn(
          { segmentId: event.segmentId, transcriptLength: event.transcript.trim().length },
          "voice_turn.late_final_transcript",
        );
      }
      return;
    }

    turn.transcriptsBySegmentId.set(event.segmentId, event.transcript);
    turn.finalTranscriptSegmentIds.add(event.segmentId);
    turn.transcriptMetaBySegmentId.set(event.segmentId, {
      ...(event.language ? { language: event.language } : {}),
      ...(event.avgLogprob !== undefined ? { avgLogprob: event.avgLogprob } : {}),
      ...(event.isLowConfidence !== undefined ? { isLowConfidence: event.isLowConfidence } : {}),
      ...(event.provider ? { provider: event.provider } : {}),
      ...(event.fallbackReason ? { fallbackReason: event.fallbackReason } : {}),
    });
    maybeCompleteTurn(turn);
  }

  function handlePartialSttTranscript(event: StreamingTranscriptionEvent): void {
    const transcript = event.transcript.trim();
    if (!transcript) {
      return;
    }

    if (state.status !== "capturing" || sealedTranscriptSegmentIds.has(event.segmentId)) {
      const turn = getFinalizingTurnForSegment(event.segmentId);
      if (turn) {
        turn.partialsBySegmentId.set(event.segmentId, transcript);
        turn.partialCount += 1;
      }
      return;
    }

    if (activeTranscriptSegmentId && event.segmentId !== activeTranscriptSegmentId) {
      return;
    }

    activeTranscriptSegmentId = event.segmentId;
    capturingPartialsBySegmentId.set(event.segmentId, transcript);
    capturingPartialCount += 1;

    if (isFillerOnlyPartial(transcript)) {
      return;
    }

    firePartialTranscript(event.segmentId, transcript);
  }

  function handleSttTranscript(event: StreamingTranscriptionEvent): void {
    if (event.isFinal) {
      handleFinalSttTranscript(event);
      return;
    }

    handlePartialSttTranscript(event);
  }

  function handleSttCommitted(segmentId: string): void {
    sealedTranscriptSegmentIds.add(segmentId);
    const turn = getFinalizingTurnForCommit();
    if (!turn) {
      if (state.status === "capturing" && !activeTranscriptSegmentId) {
        activeTranscriptSegmentId = segmentId;
      }
      return;
    }

    if (!turn.committedSegmentIds.includes(segmentId)) {
      turn.committedSegmentIds.push(segmentId);
      maybeCompleteTurn(turn);
    }
  }

  function createSttSession(): StreamingTranscriptionSession {
    const session = params.stt.createSession({
      logger: params.logger.child({ component: "stt" }),
      language: params.sttLanguage ?? "en",
      ...(params.terms ? { terms: params.terms } : {}),
    });
    session.on("transcript", handleSttTranscript);
    session.on("committed", ({ segmentId }) => {
      handleSttCommitted(segmentId);
    });
    session.on("error", handleSttError);
    return session;
  }

  function runSerial(task: () => Promise<void>): Promise<void> {
    queued = queued.then(task).catch((error) => {
      fail(error);
    });
    return queued;
  }

  function updateDetectorResampler(parsedInputRate: number): void {
    if (parsedInputRate === inputRate) {
      return;
    }

    inputRate = parsedInputRate;
    resampler =
      inputRate === detector.requiredSampleRate
        ? null
        : new Pcm16MonoResampler({
            inputRate,
            outputRate: detector.requiredSampleRate,
          });
  }

  function updateSttResampler(
    session: StreamingTranscriptionSession,
    parsedInputRate: number,
  ): void {
    if (parsedInputRate === sttInputRate) {
      return;
    }

    sttInputRate = parsedInputRate;
    sttResampler =
      sttInputRate === session.requiredSampleRate
        ? null
        : new Pcm16MonoResampler({
            inputRate: sttInputRate,
            outputRate: session.requiredSampleRate,
          });
  }

  function pcmForDetector(pcm16: Buffer): Buffer {
    return resampler === null ? pcm16 : resampler.processChunk(pcm16);
  }

  function pcmForStt(
    session: StreamingTranscriptionSession,
    pcm16: Buffer,
    detectorPcm16: Buffer,
  ): Buffer {
    if (session.requiredSampleRate === detector.requiredSampleRate) {
      return detectorPcm16;
    }

    if (sttResampler === null) {
      return pcm16;
    }

    return sttResampler.processChunk(pcm16);
  }

  function appendToStt(pcm16: Buffer): void {
    try {
      sttSession?.appendPcm16(pcm16);
    } catch (error) {
      handleSttError(error);
    }
  }

  async function handleSpeechStarted(): Promise<void> {
    if (state.status === "capturing") {
      return;
    }

    const turnId = uuidv4();
    await params.callbacks.onSpeechStarted({ turnId });

    const startedAt = Date.now();
    // A turn still waiting for its transcript keeps waiting: speaking again never discards it.
    activeTranscriptSegmentId = null;
    lastPartialTranscript = null;
    reconnectAttemptedForTurn = false;
    capturingPartialsBySegmentId = new Map();
    capturingPartialCount = 0;
    // Two errors in one turn close the session; the next turn opens a new one.
    if (!sttSession) {
      await reconnectSttSession();
    }
    capturingAudio = params.captureAudio?.() && sttSession ? [] : null;
    state = {
      status: "capturing",
      utteranceId: turnId,
      startedAt,
    };
    const preroll = sttPreroll;
    sttPreroll = [];
    sttPrerollBytes = 0;
    for (const pcm16 of preroll) {
      appendToStt(pcm16);
      capturingAudio?.push(pcm16);
    }
    clearNoTextTimer();
    noTextTimer = setTimeout(() => {
      noTextTimer = undefined;
      if (state.status !== "capturing" || state.utteranceId !== turnId) return;
      if (capturingPartialCount > 0) return;
      params.callbacks.onNoText?.({ turnId, speechMs: Date.now() - startedAt });
    }, VOICE_NO_TEXT_WARNING_MS);
    params.logger.info(
      {
        utteranceId: state.utteranceId,
      },
      "voice_turn.speech_started",
    );
  }

  async function handleSpeechStopped(): Promise<void> {
    if (state.status !== "capturing") {
      return;
    }

    const turnId = state.utteranceId;
    const startedAt = state.startedAt;
    const endedAt = Date.now();

    state = { status: "listening" };
    clearNoTextTimer();

    const timeoutMs = finalTranscriptTimeoutMs(endedAt - startedAt);
    const finalizingTurn: FinalizingVoiceTurn = {
      turnId,
      startedAt,
      endedAt,
      activeSegmentId: activeTranscriptSegmentId,
      committedSegmentIds: [],
      transcriptsBySegmentId: new Map(),
      finalTranscriptSegmentIds: new Set(),
      transcriptMetaBySegmentId: new Map(),
      partialsBySegmentId: capturingPartialsBySegmentId,
      partialCount: capturingPartialCount,
      audio:
        capturingAudio && sttSession
          ? { pcm16: capturingAudio, sampleRate: sttSession.requiredSampleRate }
          : null,
      timeoutMs,
      timeout: setTimeout(() => {
        markTurnReady(finalizingTurn, "timeout");
      }, timeoutMs),
      outcome: null,
    };
    capturingPartialsBySegmentId = new Map();
    capturingAudio = null;
    finalizingTurns.push(finalizingTurn);

    detector.reset();
    try {
      sttSession?.commit();
    } catch (error) {
      handleSttError(error);
    }

    await params.callbacks.onSpeechStopped({ turnId, speechMs: Math.max(0, endedAt - startedAt) });

    params.logger.info(
      {
        utteranceAgeMs: Math.max(0, endedAt - startedAt),
      },
      "voice_turn.speech_stopped",
    );
  }

  detector.on("speech_started", () => {
    void runSerial(handleSpeechStarted);
  });
  detector.on("speech_stopped", () => {
    void runSerial(handleSpeechStopped);
  });
  detector.on("error", fail);
  detector.on("smart_end_verdict", (verdict: SmartEndVerdict) => {
    params.callbacks.onSmartEndVerdict?.({
      turnId: state.status === "capturing" ? state.utteranceId : null,
      ...verdict,
    });
  });

  return {
    async start(): Promise<void> {
      sttSession = createSttSession();
      await sttSession.connect();
      await detector.connect();
      state = { status: "listening" };
    },

    async stop(): Promise<void> {
      await runSerial(async () => {
        const lost = collectTurnsLostOnStop();
        clearNoTextTimer();
        clearFinalizingTurns();
        detector.close();
        sttSession?.close();
        resampler?.reset();
        sttResampler?.reset();
        resampler = null;
        sttResampler = null;
        sttSession = null;
        timedOutSegmentIds.clear();
        capturingAudio = null;
        sttPreroll = [];
        sttPrerollBytes = 0;
        state = { status: "idle" };
        for (const turn of lost) {
          params.callbacks.onTurnLost?.(turn);
        }
      });
    },

    setSpeechConfirmMs(ms: number | null): void {
      detector.setSpeechConfirmMs?.(ms);
    },

    setSmartEnd(enabled: boolean): void {
      detector.setSmartEnd?.(enabled);
    },

    dropListeningAudio(): void {
      void runSerial(async () => {
        if (state.status !== "listening") return;
        sttPreroll = [];
        sttPrerollBytes = 0;
        detector.reset();
      });
    },

    async appendClientChunk(input): Promise<void> {
      await runSerial(async () => {
        if (state.status === "idle") {
          return;
        }

        const pcm16 = Buffer.from(input.audioBase64, "base64");
        if (pcm16.length === 0) {
          return;
        }

        const parsedInputRate =
          parsePcmRateFromFormat(input.format, detector.requiredSampleRate) ??
          detector.requiredSampleRate;

        updateDetectorResampler(parsedInputRate);
        const currentSttSession = sttSession;
        if (currentSttSession) {
          updateSttResampler(currentSttSession, parsedInputRate);
        }

        const detectorPcm16 = pcmForDetector(pcm16);
        const sttPcm16 = currentSttSession
          ? pcmForStt(currentSttSession, pcm16, detectorPcm16)
          : null;
        if (detectorPcm16.length === 0 && (!sttPcm16 || sttPcm16.length === 0)) {
          return;
        }

        if (detectorPcm16.length > 0) {
          detector.appendPcm16(detectorPcm16);
        }

        if (!currentSttSession || !sttPcm16 || sttPcm16.length === 0) {
          return;
        }
        if (state.status === "capturing") {
          appendToStt(sttPcm16);
          capturingAudio?.push(sttPcm16);
          return;
        }
        sttPreroll.push(sttPcm16);
        sttPrerollBytes += sttPcm16.length;
        const maxBytes = (currentSttSession.requiredSampleRate * 2 * STT_PREROLL_MS) / 1000;
        for (;;) {
          const [oldest] = sttPreroll;
          if (!oldest || sttPreroll.length === 1 || sttPrerollBytes - oldest.length < maxBytes) {
            break;
          }
          sttPreroll.shift();
          sttPrerollBytes -= oldest.length;
        }
      });
    },
  };
}
