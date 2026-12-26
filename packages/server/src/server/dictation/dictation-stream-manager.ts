import type pino from "pino";
import { v4 as uuidv4 } from "uuid";
import {
  createDictationDebugChunkWriter,
  maybePersistDictationDebugAudio,
  type DictationDebugChunkWriter,
} from "../agent/dictation-debug.js";
import { isPaseoDictationDebugEnabled } from "../agent/recordings-debug.js";
import { Pcm16MonoResampler } from "../agent/pcm16-resampler.js";
import type {
  SpeechToTextProvider,
  StreamingTranscriptionSession,
} from "../speech/speech-provider.js";
import { toResolver, type Resolvable } from "../speech/provider-resolver.js";
import { parsePcmRateFromFormat, pcm16lePeakAbs } from "../speech/audio.js";
import { MicLevelMeter, VoiceTrace, type VoiceTraceStore } from "../session/voice/voice-trace.js";
import { readTranscriptionPromptOverride } from "./transcription-prompt.js";

const PCM_CHANNELS = 1;
const PCM_BITS_PER_SAMPLE = 16;
const DEFAULT_DICTATION_FINAL_TIMEOUT_MS = 10000;
const DEFAULT_DICTATION_AUTO_COMMIT_SECONDS = 15;
const DICTATION_FINAL_TIMEOUT_MAX_MS = 5 * 60 * 1000;
const DICTATION_FINAL_TIMEOUT_PER_PENDING_SEGMENT_MS = 15 * 1000;
const DICTATION_FINAL_TIMEOUT_PER_PENDING_AUDIO_SECOND_MS = 1500;
const DICTATION_FINAL_TIMEOUT_PER_MISSING_SEQ_MS = 250;
const DICTATION_SILENCE_PEAK_THRESHOLD = Number.parseInt(
  process.env.PASEO_DICTATION_SILENCE_PEAK_THRESHOLD ?? "300",
  10,
);
/** A dictation this long that comes back with no words is an error, so its audio is kept. */
const DICTATION_EMPTY_IS_ERROR_SECONDS = 2;
/** The trace file for dictation in a draft box that has no agent yet. */
const DICTATION_TRACE_STEM = "dictation";

/**
 * The dictation's turn in the trace and its clip name. App ids are `msg_<time>_<random>`, so the
 * start (what `shortTurnId` keeps) is the same for every dictation over days; the end is not.
 */
function dictationTurnId(dictationId: string): string {
  return dictationId.slice(-8);
}

function parseNonNegativeNumber(value: string | undefined): number | null {
  if (value === undefined) {
    return null;
  }
  const parsed = Number.parseFloat(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return null;
  }
  return parsed;
}

function convertPCMToWavBuffer(
  pcmBuffer: Buffer,
  sampleRate: number,
  channels: number,
  bitsPerSample: number,
): Buffer {
  const headerSize = 44;
  const wavBuffer = Buffer.alloc(headerSize + pcmBuffer.length);
  const byteRate = (sampleRate * channels * bitsPerSample) / 8;
  const blockAlign = (channels * bitsPerSample) / 8;

  wavBuffer.write("RIFF", 0);
  wavBuffer.writeUInt32LE(36 + pcmBuffer.length, 4);
  wavBuffer.write("WAVE", 8);
  wavBuffer.write("fmt ", 12);
  wavBuffer.writeUInt32LE(16, 16);
  wavBuffer.writeUInt16LE(1, 20);
  wavBuffer.writeUInt16LE(channels, 22);
  wavBuffer.writeUInt32LE(sampleRate, 24);
  wavBuffer.writeUInt32LE(byteRate, 28);
  wavBuffer.writeUInt16LE(blockAlign, 32);
  wavBuffer.writeUInt16LE(bitsPerSample, 34);
  wavBuffer.write("data", 36);
  wavBuffer.writeUInt32LE(pcmBuffer.length, 40);
  pcmBuffer.copy(wavBuffer, 44);

  return wavBuffer;
}

interface DictationStreamState {
  dictationId: string;
  sessionId: string;
  inputFormat: string;
  stt: StreamingTranscriptionSession;
  inputRate: number;
  outputRate: number;
  resampler: Pcm16MonoResampler | null;
  debugAudioChunks: Buffer[];
  debugRecordingPath: string | null;
  debugChunkWriter: DictationDebugChunkWriter | null;
  receivedChunks: Map<number, Buffer>;
  nextSeqToForward: number;
  ackSeq: number;
  autoCommitBytes: number;
  bytesSinceCommit: number;
  peakSinceCommit: number;
  committedSegmentIds: string[];
  transcriptsBySegmentId: Map<string, string>;
  finalTranscriptSegmentIds: Set<string>;
  inFlightCommitCount: number;
  awaitingFinalCommit: boolean;
  finishRequested: boolean;
  finishSealed: boolean;
  finalSeq: number | null;
  finalTimeout: ReturnType<typeof setTimeout> | null;
  /** The agent the message box belongs to; null for a draft with no agent yet. */
  agentId: string | null;
  trace: VoiceTrace;
  /** The dictation's id, short, as the trace's turn. */
  turn: string;
  micLevel: MicLevelMeter;
  /** All audio sent to speech-to-text, at `outputRate`. */
  audioBytes: number;
  /** Loudest sample of the whole dictation. */
  maxPeak: number;
  finishRequestedAt: number | null;
  /** The provider that heard the newest final segment ("local" after a cloud fallback). */
  sttProvider: string;
}

export type DictationStreamOutboundMessage =
  | { type: "dictation_stream_ack"; payload: { dictationId: string; ackSeq: number } }
  | {
      type: "dictation_stream_finish_accepted";
      payload: { dictationId: string; timeoutMs: number };
    }
  | { type: "dictation_stream_partial"; payload: { dictationId: string; text: string } }
  | {
      type: "dictation_stream_final";
      payload: { dictationId: string; text: string; debugRecordingPath?: string };
    }
  | {
      type: "dictation_stream_error";
      payload: {
        dictationId: string;
        error: string;
        retryable: boolean;
        debugRecordingPath?: string;
      };
    }
  | {
      type: "activity_log";
      payload: {
        id: string;
        timestamp: Date;
        type: "system";
        content: string;
        metadata: Record<string, unknown>;
      };
    };

/** "Clean up my words" for the final text (`session/voice/voice-cleanup.ts`). */
export interface DictationCleanup {
  /** The cleaned text, the raw text when cleanup is off or fails, `""` for filler only. */
  clean(text: string, agentId: string | null, trace: VoiceTrace): Promise<string>;
  /** How long a clean can take now; the finish timeout the app waits on includes it. */
  budgetMs(): number;
}

export class DictationStreamManager {
  private readonly logger: pino.Logger;
  private readonly emit: (msg: DictationStreamOutboundMessage) => void;
  private readonly sessionId: string;
  private readonly resolveStt: () => SpeechToTextProvider | null;
  private readonly language: string | undefined;
  private readonly finalTimeoutMs: number;
  private readonly autoCommitSeconds: number;
  private readonly onIdle: (() => void) | undefined;
  private readonly traceStore: VoiceTraceStore | undefined;
  private readonly cleanup: DictationCleanup | undefined;
  private readonly streams = new Map<string, DictationStreamState>();

  constructor(params: {
    logger: pino.Logger;
    emit: (msg: DictationStreamOutboundMessage) => void;
    sessionId: string;
    stt: Resolvable<SpeechToTextProvider | null>;
    language?: string;
    finalTimeoutMs?: number;
    autoCommitSeconds?: number;
    onIdle?: () => void;
    /** The voice trace (`voice-trace.ts`); dictation writes there too. None: nothing is traced. */
    trace?: VoiceTraceStore;
    /** Cleans the final text before the app gets it. None: the raw text goes. */
    cleanup?: DictationCleanup;
  }) {
    this.onIdle = params.onIdle;
    this.cleanup = params.cleanup;
    this.logger = params.logger.child({ component: "dictation-stream-manager" });
    this.emit = params.emit;
    this.sessionId = params.sessionId;
    this.resolveStt = toResolver(params.stt);
    this.language = params.language;
    this.finalTimeoutMs = params.finalTimeoutMs ?? DEFAULT_DICTATION_FINAL_TIMEOUT_MS;
    this.traceStore = params.trace;
    this.autoCommitSeconds =
      params.autoCommitSeconds ??
      parseNonNegativeNumber(process.env.PASEO_DICTATION_AUTO_COMMIT_SECONDS) ??
      DEFAULT_DICTATION_AUTO_COMMIT_SECONDS;
  }

  get hasDemand(): boolean {
    return this.streams.size > 0;
  }

  public cleanupAll(): void {
    const failures: unknown[] = [];
    for (const dictationId of this.streams.keys()) {
      try {
        this.cleanupDictationStream(dictationId);
      } catch (error) {
        failures.push(error);
      }
    }
    if (failures.length) throw new AggregateError(failures, "Dictation cleanup failed");
  }

  public async handleStart(
    dictationId: string,
    format: string,
    options: { agentId?: string } = {},
  ): Promise<void> {
    this.cleanupDictationStream(dictationId);

    const sttProvider = this.resolveStt();
    if (!sttProvider) {
      this.failDictationStream(dictationId, "Dictation STT not configured", false);
      return;
    }

    // Whisper uses the prompt as transcript context, not silence instructions.
    // Keep context opt-in so it does not bias speech or introduce unspoken text.
    const transcriptionPrompt = readTranscriptionPromptOverride(process.env);

    let stt: ReturnType<SpeechToTextProvider["createSession"]>;
    try {
      stt = sttProvider.createSession({
        logger: this.logger.child({ dictationId }),
        language: this.language,
        ...(transcriptionPrompt ? { prompt: transcriptionPrompt } : {}),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.failDictationStream(dictationId, message, false);
      return;
    }

    const inputRate = parsePcmRateFromFormat(format, 16000) ?? 16000;
    if (!Number.isFinite(inputRate) || inputRate <= 0) {
      this.failDictationStream(
        dictationId,
        `Invalid dictation input rate in format: ${format}`,
        false,
      );
      try {
        stt.close();
      } catch {
        // no-op
      }
      return;
    }

    const debugChunkWriter = createDictationDebugChunkWriter(
      { sessionId: this.sessionId, dictationId },
      this.logger,
    );

    const outputRate = stt.requiredSampleRate;
    const autoCommitBytes =
      this.autoCommitSeconds > 0
        ? Math.max(1, Math.round(this.autoCommitSeconds * outputRate * 2))
        : 0;
    // Under the agent the box belongs to, or "dictation" for a draft with no agent yet.
    const traceAgentId = options.agentId ?? DICTATION_TRACE_STEM;
    const trace = new VoiceTrace(this.traceStore, () => traceAgentId);
    // Every event joins the dictation's turn, so `paseo voice trace` shows it as one row.
    const turn = dictationTurnId(dictationId);
    trace.turn = turn;

    this.streams.set(dictationId, {
      dictationId,
      sessionId: this.sessionId,
      inputFormat: format,
      stt,
      inputRate,
      outputRate,
      resampler:
        inputRate === outputRate
          ? null
          : new Pcm16MonoResampler({
              inputRate,
              outputRate,
            }),
      debugAudioChunks: [],
      debugRecordingPath: null,
      debugChunkWriter,
      receivedChunks: new Map(),
      nextSeqToForward: 0,
      ackSeq: -1,
      autoCommitBytes,
      bytesSinceCommit: 0,
      peakSinceCommit: 0,
      committedSegmentIds: [],
      transcriptsBySegmentId: new Map(),
      finalTranscriptSegmentIds: new Set(),
      inFlightCommitCount: 0,
      awaitingFinalCommit: false,
      finishRequested: false,
      finishSealed: false,
      finalSeq: null,
      finalTimeout: null,
      agentId: options.agentId ?? null,
      trace,
      turn,
      sttProvider: sttProvider.id,
      micLevel: new MicLevelMeter(),
      audioBytes: 0,
      maxPeak: 0,
      finishRequestedAt: null,
    });

    stt.on("committed", ({ segmentId }) => {
      const state = this.streams.get(dictationId);
      if (state?.stt !== stt) {
        return;
      }
      if (state.inFlightCommitCount > 0) {
        state.inFlightCommitCount -= 1;
      }
      state.committedSegmentIds.push(segmentId);

      if (state.finishRequested && state.awaitingFinalCommit) {
        state.awaitingFinalCommit = false;
      }

      this.maybeFinalizeDictationStream(dictationId);
    });

    stt.on("transcript", ({ segmentId, transcript, isFinal, provider, fallbackReason }) => {
      const state = this.streams.get(dictationId);
      if (state?.stt !== stt) {
        return;
      }
      state.transcriptsBySegmentId.set(segmentId, transcript);
      if (isFinal) {
        state.finalTranscriptSegmentIds.add(segmentId);
        if (provider) state.sttProvider = provider;
        if (fallbackReason) state.trace.event("stt.fallback", { reason: fallbackReason });
      }

      if (state.finishRequested && state.awaitingFinalCommit && isFinal) {
        state.awaitingFinalCommit = false;
      }

      const orderedIds = state.committedSegmentIds.includes(segmentId)
        ? state.committedSegmentIds
        : [...state.committedSegmentIds, segmentId];
      const partialText = orderedIds
        .map((id) => state.transcriptsBySegmentId.get(id) ?? "")
        .join(" ")
        .trim();
      this.emitDictationPartial(dictationId, partialText);

      this.maybeSealDictationStreamFinish(dictationId);
      this.maybeFinalizeDictationStream(dictationId);
    });

    stt.on("error", (err) => {
      const message = err instanceof Error ? err.message : String(err);
      const state = this.streams.get(dictationId);
      if (state?.stt !== stt) return;
      if (state.finishRequested && isBufferTooSmallError(message)) {
        if (state.inFlightCommitCount > 0) {
          state.inFlightCommitCount -= 1;
        }
        if (state.awaitingFinalCommit) {
          state.awaitingFinalCommit = false;
        }
        this.maybeFinalizeDictationStream(dictationId);
        return;
      }
      void this.failAndCleanupDictationStream(dictationId, message, true);
    });

    try {
      await stt.connect();
    } catch (error) {
      if (this.streams.get(dictationId)?.stt !== stt) return;
      const message = error instanceof Error ? error.message : String(error);
      this.failDictationStream(dictationId, message, true);
      this.cleanupDictationStream(dictationId);
      return;
    }
    if (this.streams.get(dictationId)?.stt !== stt) return;

    trace.event("dictation.start", { dictationId, format });
    this.emitDictationAck(dictationId, -1);
  }

  public async handleChunk(params: {
    dictationId: string;
    seq: number;
    audioBase64: string;
    format: string;
  }): Promise<void> {
    const state = this.streams.get(params.dictationId);
    if (!state) {
      this.emitUnknownStreamError(params.dictationId);
      return;
    }

    if (params.format !== state.inputFormat) {
      void this.failAndCleanupDictationStream(
        params.dictationId,
        `Mismatched dictation stream format: ${params.format}`,
        false,
      );
      return;
    }

    if (params.seq < state.nextSeqToForward) {
      this.emitDictationAck(params.dictationId, state.ackSeq);
      return;
    }

    if (!state.receivedChunks.has(params.seq)) {
      state.receivedChunks.set(params.seq, Buffer.from(params.audioBase64, "base64"));
    }

    while (state.receivedChunks.has(state.nextSeqToForward)) {
      const seq = state.nextSeqToForward;
      const pcm16 = state.receivedChunks.get(seq)!;
      state.receivedChunks.delete(seq);

      const level = state.micLevel.add(pcm16, state.inputRate);
      if (level) state.trace.event("mic.level", { ...level });
      const resampled = state.resampler ? state.resampler.processChunk(pcm16) : pcm16;
      if (resampled.length > 0) {
        state.stt.appendPcm16(resampled);
        state.debugAudioChunks.push(resampled);
        state.audioBytes += resampled.length;
        state.bytesSinceCommit += resampled.length;
        const peak = pcm16lePeakAbs(resampled);
        state.peakSinceCommit = Math.max(state.peakSinceCommit, peak);
        state.maxPeak = Math.max(state.maxPeak, peak);
        try {
          this.maybeAutoCommitDictationSegment(state);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          void this.failAndCleanupDictationStream(params.dictationId, message, true);
          return;
        }

        if (state.debugChunkWriter) {
          void state.debugChunkWriter.writeChunk(seq, resampled).catch((err) => {
            this.logger.warn(
              { dictationId: params.dictationId, seq, err },
              "Failed to write debug chunk",
            );
          });
        }
      }

      state.nextSeqToForward += 1;
      state.ackSeq = state.nextSeqToForward - 1;
    }

    this.emitDictationAck(params.dictationId, state.ackSeq);
    this.maybeSealDictationStreamFinish(params.dictationId);
    this.maybeFinalizeDictationStream(params.dictationId);
  }

  public async handleFinish(dictationId: string, finalSeq: number): Promise<void> {
    const state = this.streams.get(dictationId);
    if (!state) {
      this.failDictationStream(dictationId, "Dictation stream not started", true);
      return;
    }

    state.finishRequested = true;
    state.finalSeq = finalSeq;
    state.finishRequestedAt ??= Date.now();

    if (
      finalSeq >= 0 &&
      state.ackSeq < 0 &&
      state.nextSeqToForward === 0 &&
      state.receivedChunks.size === 0
    ) {
      this.logger.debug(
        {
          dictationId,
          finalSeq,
          ackSeq: state.ackSeq,
          nextSeqToForward: state.nextSeqToForward,
          receivedChunks: state.receivedChunks.size,
          bytesSinceCommit: state.bytesSinceCommit,
        },
        "Dictation finish: no chunks received (failing fast)",
      );
      this.failDictationStream(
        dictationId,
        `Dictation finished (finalSeq=${finalSeq}) but no audio chunks were received`,
        true,
      );
      this.cleanupDictationStream(dictationId);
      return;
    }

    this.maybeSealDictationStreamFinish(dictationId);
    this.maybeFinalizeDictationStream(dictationId);

    const updatedState = this.streams.get(dictationId);
    if (!updatedState) {
      return;
    }

    const timeoutEstimate = this.estimateFinalizationTimeout(updatedState);
    if (updatedState.finalTimeout) {
      clearTimeout(updatedState.finalTimeout);
    }
    updatedState.finalTimeout = setTimeout(() => {
      void this.failAndCleanupDictationStream(
        dictationId,
        "Timed out waiting for final transcription",
        true,
      );
    }, timeoutEstimate.timeoutMs);

    this.emit({
      type: "dictation_stream_finish_accepted",
      payload: {
        dictationId,
        timeoutMs: timeoutEstimate.timeoutMs,
      },
    });

    this.logger.debug(
      {
        dictationId,
        finalSeq,
        ackSeq: updatedState.ackSeq,
        pendingSegments: timeoutEstimate.pendingSegments,
        pendingAudioSeconds: timeoutEstimate.pendingAudioSeconds,
        missingSeqCount: timeoutEstimate.missingSeqCount,
        timeoutMs: timeoutEstimate.timeoutMs,
      },
      "Accepted dictation finish request with adaptive timeout budget",
    );
  }

  public handleCancel(dictationId: string): void {
    const state = this.streams.get(dictationId);
    state?.trace.event("dictation.cancel", {
      audioMs: Math.round((state.audioBytes / (state.outputRate * 2)) * 1000),
    });
    this.cleanupDictationStream(dictationId);
  }

  private emitDictationAck(dictationId: string, ackSeq: number): void {
    this.emit({ type: "dictation_stream_ack", payload: { dictationId, ackSeq } });
  }

  private emitDictationPartial(dictationId: string, text: string): void {
    this.emit({ type: "dictation_stream_partial", payload: { dictationId, text } });
  }

  private async maybePersistDictationStreamAudio(dictationId: string): Promise<string | null> {
    if (!isPaseoDictationDebugEnabled()) {
      return null;
    }

    const state = this.streams.get(dictationId);
    if (!state) {
      return null;
    }
    if (state.debugRecordingPath) {
      return state.debugRecordingPath;
    }
    if (state.debugAudioChunks.length === 0) {
      return null;
    }

    const pcmBuffer = Buffer.concat(state.debugAudioChunks);
    const wavBuffer = convertPCMToWavBuffer(
      pcmBuffer,
      state.outputRate,
      PCM_CHANNELS,
      PCM_BITS_PER_SAMPLE,
    );
    const path = await maybePersistDictationDebugAudio(
      wavBuffer,
      { sessionId: state.sessionId, dictationId: state.dictationId, format: "audio/wav" },
      this.logger,
      state.debugChunkWriter?.folder,
    );
    state.debugRecordingPath = path;
    return path;
  }

  // Chunks keep arriving for a stream the daemon already dropped, one error
  // per chunk; the failure that dropped it is logged where it happened.
  private emitUnknownStreamError(dictationId: string): void {
    this.emit({
      type: "dictation_stream_error",
      payload: { dictationId, error: "Dictation stream not started", retryable: true },
    });
  }

  private failDictationStream(dictationId: string, error: string, retryable: boolean): void {
    this.logger.warn({ dictationId, error, retryable }, "Dictation stream failed");
    this.emit({
      type: "dictation_stream_error",
      payload: { dictationId, error, retryable },
    });
  }

  private async failAndCleanupDictationStream(
    dictationId: string,
    error: string,
    retryable: boolean,
  ): Promise<void> {
    const state = this.streams.get(dictationId);
    const debugRecordingPath = await this.maybePersistDictationStreamAudio(dictationId);
    if (!state || this.streams.get(dictationId) !== state) return;
    this.logger.warn(
      { dictationId, error, retryable, ackSeq: state.ackSeq },
      "Dictation stream failed",
    );
    // Kept for `paseo voice recover`: the words so far and the audio.
    state.trace.event("turn.lost", {
      reason: error,
      audioMs: Math.round((state.audioBytes / (state.outputRate * 2)) * 1000),
      text: [...state.transcriptsBySegmentId.values()].join(" ").trim(),
      audio: state.trace.saveTurnAudio(state.turn, state.debugAudioChunks, state.outputRate),
    });
    this.emit({
      type: "dictation_stream_error",
      payload: {
        dictationId,
        error,
        retryable,
        ...(debugRecordingPath ? { debugRecordingPath } : {}),
      },
    });
    if (debugRecordingPath) {
      this.emit({
        type: "activity_log",
        payload: {
          id: uuidv4(),
          timestamp: new Date(),
          type: "system",
          content: `Saved dictation audio: ${debugRecordingPath}`,
          metadata: { recordingPath: debugRecordingPath, dictationId },
        },
      });
    }
    this.cleanupDictationStream(dictationId);
  }

  private cleanupDictationStream(dictationId: string): void {
    const state = this.streams.get(dictationId) ?? null;
    if (!state) {
      return;
    }
    if (state.finalTimeout) {
      clearTimeout(state.finalTimeout);
    }
    this.streams.delete(dictationId);
    try {
      state.stt.close();
    } finally {
      if (this.streams.size === 0) this.onIdle?.();
    }
  }

  private estimateFinalizationTimeout(state: DictationStreamState): {
    timeoutMs: number;
    pendingSegments: number;
    pendingAudioSeconds: number;
    missingSeqCount: number;
  } {
    const bytesPerSecond = Math.max(1, state.outputRate * PCM_CHANNELS * (PCM_BITS_PER_SAMPLE / 8));
    const pendingCommittedSegments = state.committedSegmentIds.reduce((count, segmentId) => {
      return state.finalTranscriptSegmentIds.has(segmentId) ? count : count + 1;
    }, 0);
    const pendingSegments = pendingCommittedSegments + state.inFlightCommitCount;
    const pendingAudioSeconds = Math.ceil(Math.max(0, state.bytesSinceCommit) / bytesPerSecond);
    const missingSeqCount =
      state.finalSeq === null ? 0 : Math.max(0, state.finalSeq - state.ackSeq);

    const extraMs =
      pendingSegments * DICTATION_FINAL_TIMEOUT_PER_PENDING_SEGMENT_MS +
      pendingAudioSeconds * DICTATION_FINAL_TIMEOUT_PER_PENDING_AUDIO_SECOND_MS +
      missingSeqCount * DICTATION_FINAL_TIMEOUT_PER_MISSING_SEQ_MS;

    // Cleanup runs after the last transcript, so its time comes on top.
    const timeoutMs =
      Math.max(
        this.finalTimeoutMs,
        Math.min(DICTATION_FINAL_TIMEOUT_MAX_MS, this.finalTimeoutMs + extraMs),
      ) + (this.cleanup?.budgetMs() ?? 0);

    return {
      timeoutMs,
      pendingSegments,
      pendingAudioSeconds,
      missingSeqCount,
    };
  }

  private maybeAutoCommitDictationSegment(state: DictationStreamState): void {
    if (state.finishRequested) {
      return;
    }
    if (state.autoCommitBytes <= 0 || state.bytesSinceCommit < state.autoCommitBytes) {
      return;
    }
    const seconds = Math.round(state.bytesSinceCommit / (state.outputRate * 2));
    if (state.peakSinceCommit < DICTATION_SILENCE_PEAK_THRESHOLD) {
      state.trace.event("dictation.silence_cleared", { seconds, peak: state.peakSinceCommit });
      state.stt.clear();
      state.bytesSinceCommit = 0;
      state.peakSinceCommit = 0;
      return;
    }

    state.trace.event("dictation.segment", { seconds, peak: state.peakSinceCommit });
    this.requestDictationCommit(state);
  }

  private requestDictationCommit(state: DictationStreamState): void {
    state.bytesSinceCommit = 0;
    state.peakSinceCommit = 0;
    state.inFlightCommitCount += 1;
    try {
      state.stt.commit();
    } catch (error) {
      state.inFlightCommitCount -= 1;
      throw error;
    }
  }

  private maybeSealDictationStreamFinish(dictationId: string): void {
    const state = this.streams.get(dictationId);
    if (!state) {
      return;
    }
    if (!state.finishRequested || state.finalSeq === null) {
      return;
    }
    if (state.ackSeq < state.finalSeq) {
      return;
    }
    if (state.finishSealed) {
      return;
    }

    if (state.bytesSinceCommit > 0) {
      if (state.peakSinceCommit < DICTATION_SILENCE_PEAK_THRESHOLD) {
        this.logger.debug(
          {
            dictationId,
            bytesSinceCommit: state.bytesSinceCommit,
            peakSinceCommit: state.peakSinceCommit,
          },
          "Dictation finish: clearing silence-only tail (skip final commit)",
        );
        state.stt.clear();
        state.bytesSinceCommit = 0;
        state.peakSinceCommit = 0;
        state.awaitingFinalCommit = false;
      } else {
        state.awaitingFinalCommit = true;
        try {
          this.requestDictationCommit(state);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          void this.failAndCleanupDictationStream(dictationId, message, true);
          return;
        }
      }
    } else {
      state.awaitingFinalCommit = false;
    }

    state.finishSealed = true;
  }

  private dropUncommittedNonFinalTranscripts(state: DictationStreamState): number {
    const committedSet = new Set(state.committedSegmentIds);
    let droppedCount = 0;
    for (const segmentId of state.transcriptsBySegmentId.keys()) {
      if (committedSet.has(segmentId)) {
        continue;
      }
      if (state.finalTranscriptSegmentIds.has(segmentId)) {
        continue;
      }
      state.transcriptsBySegmentId.delete(segmentId);
      droppedCount += 1;
    }
    return droppedCount;
  }

  private maybeFinalizeDictationStream(dictationId: string): void {
    const state = this.streams.get(dictationId);
    if (!state) {
      return;
    }

    if (!state.finishRequested || state.finalSeq === null) {
      return;
    }
    if (state.ackSeq < state.finalSeq) {
      return;
    }
    if (state.awaitingFinalCommit) {
      return;
    }
    if (state.inFlightCommitCount > 0) {
      return;
    }

    const droppedSegments = this.dropUncommittedNonFinalTranscripts(state);
    if (droppedSegments > 0) {
      this.logger.debug(
        { dictationId, droppedSegments },
        "Dropped abandoned non-final dictation transcript segments before finalization",
      );
    }

    const committedSet = new Set(state.committedSegmentIds);
    const orderedSegmentIds: string[] = [...state.committedSegmentIds];
    for (const segmentId of state.transcriptsBySegmentId.keys()) {
      if (!committedSet.has(segmentId)) {
        orderedSegmentIds.push(segmentId);
      }
    }

    const orderedText = orderedSegmentIds
      .map((segmentId) => state.transcriptsBySegmentId.get(segmentId) ?? "")
      .join(" ")
      .trim();
    if (orderedSegmentIds.length > 0) {
      const allTranscriptsReady = orderedSegmentIds.every((segmentId) =>
        state.finalTranscriptSegmentIds.has(segmentId),
      );
      if (!allTranscriptsReady) {
        return;
      }
    }

    // Seconds of talk that came back as nothing is a failure the owner must see, not an empty box:
    // the app keeps the audio of a failed dictation for Retry.
    const audioSeconds = state.audioBytes / (state.outputRate * 2);
    if (!orderedText && audioSeconds >= DICTATION_EMPTY_IS_ERROR_SECONDS) {
      const seconds = Math.round(audioSeconds);
      const error =
        state.maxPeak < DICTATION_SILENCE_PEAK_THRESHOLD
          ? `The mic sent only silence for ${seconds} s. Check the mic or headset.`
          : `Speech-to-text heard no words in ${seconds} s of audio.`;
      void this.failAndCleanupDictationStream(dictationId, error, true);
      return;
    }

    void (async () => {
      const debugRecordingPath = await this.maybePersistDictationStreamAudio(dictationId);
      if (this.streams.get(dictationId) !== state) return;
      state.trace.event("stt.final", {
        text: orderedText,
        provider: state.sttProvider,
        audioMs: Math.round(audioSeconds * 1000),
        waitMs: state.finishRequestedAt === null ? null : Date.now() - state.finishRequestedAt,
        segments: orderedSegmentIds.length,
        audio: state.trace.saveTurnAudio(state.turn, state.debugAudioChunks, state.outputRate),
      });
      let text = orderedText;
      if (text && this.cleanup) {
        // Every transcript is in: the wait for them is over, and cleanup has its own time limit.
        clearTimeout(state.finalTimeout ?? undefined);
        state.finalTimeout = null;
        text = await this.cleanup.clean(text, state.agentId, state.trace);
        if (this.streams.get(dictationId) !== state) return;
      }
      this.emit({
        type: "dictation_stream_final",
        payload: {
          dictationId,
          text,
          ...(debugRecordingPath ? { debugRecordingPath } : {}),
        },
      });
      if (debugRecordingPath) {
        this.emit({
          type: "activity_log",
          payload: {
            id: uuidv4(),
            timestamp: new Date(),
            type: "system",
            content: `Saved dictation audio: ${debugRecordingPath}`,
            metadata: { recordingPath: debugRecordingPath, dictationId },
          },
        });
      }
      this.cleanupDictationStream(dictationId);
    })();
  }
}

function isBufferTooSmallError(message: string): boolean {
  return /buffer too small/i.test(message);
}
