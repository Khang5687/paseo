import { EventEmitter } from "node:events";
import { v4 as uuidv4 } from "uuid";
import type pino from "pino";

import type {
  LogprobToken,
  SpeechToTextProvider,
  StreamingTranscriptionSession,
  TranscriptionResult,
} from "../../../speech-provider.js";
import { Pcm16MonoResampler } from "../../../../agent/pcm16-resampler.js";
import {
  DEFAULT_SILENCE_PEAK_THRESHOLD,
  computePeakGain,
  decodePcm16AudioInput,
  pcm16lePeakAbs,
  pcm16leToFloat32,
} from "../../../audio.js";
import { LIVE_STT_PIECE_MAX_SECONDS, LOCAL_STT_AUTO_COMMIT_SECONDS } from "../config.js";
import { SherpaOfflineRecognizerEngine } from "./sherpa-offline-recognizer.js";

export type SherpaParakeetEngine = Pick<
  SherpaOfflineRecognizerEngine,
  "sampleRate" | "createStream" | "acceptWaveform" | "recognizer"
>;

export interface SherpaParakeetSttConfig {
  engine: SherpaParakeetEngine;
  silencePeakThreshold?: number;
  /** False decodes once per commit, with no text while the talk goes on. Default true. */
  liveText?: boolean;
  /** One per live session; without it pieces are cut only by length. */
  createPauseDetector?: (params: { sampleRate: number; pauseSeconds: number }) => PauseDetector;
}

/** Finds the short pauses in talk, so each stretch between them is decoded as soon as it ends. */
export interface PauseDetector {
  /** Takes the next audio (PCM16 at the session rate); true when a pause began in it. */
  accept(pcm16: Buffer): boolean;
  /** Forgets the audio so far: the next utterance starts fresh. */
  reset(): void;
}

/**
 * Live sessions decode the opening of each utterance again every so often and send it as a
 * partial transcript. A stop word must open what was said (`session/voice/stop-words.ts`), so this
 * is what lets one stop the agent's voice while the owner is still talking.
 */
const OPENING_PARTIAL_MIN_SECONDS = 0.4;
const OPENING_PARTIAL_MAX_SECONDS = 2.5;
const OPENING_PARTIAL_INTERVAL_MS = 300;
/**
 * A long utterance is decoded in pieces while it is spoken, and the text so far goes out as a
 * partial after each piece. A piece ends at each pause of `PAUSE_SECONDS` once it holds
 * `PAUSE_PIECE_MIN_SECONDS` of audio, so live text grows about every 3 s. Talk with no pause
 * falls back to a length cut: once 20 s are buffered, the audio up to the quietest 100 ms after
 * the first 15 s is decoded. The decode time grows faster than the audio (on the Omen, 21 s took
 * 2 s and 3 min took 27 s); one long decode blocks the speech worker past its request timeout,
 * and nothing shows while the owner talks.
 */
const PAUSE_SECONDS = 0.3;
const PAUSE_PIECE_MIN_SECONDS = 1;
const PIECE_MIN_SECONDS = 15;
const QUIET_FRAME_SECONDS = 0.1;
/**
 * A turn of 20 s or more is low confidence when the mean log probability of its words is under
 * this. Decoded whole, nonsense mostly gave no text at all; decoded in pieces it gives made-up
 * words. Parakeet on the Omen, pieces cut at pauses: the owner's real turns of 22-136 s scored
 * -0.11 to -0.23 (TTS talk -0.015 to -0.03), the same audio played backwards -0.57 to -0.77
 * (with 15 s pieces: real -0.11 to -0.18, backwards -0.62 to -0.88, Vietnamese -0.62). Short
 * commands score lower (-0.06 to -0.47), so a shorter turn keeps the old rule: low confidence
 * only when there is no text.
 */
const LONG_TURN_SECONDS = LIVE_STT_PIECE_MAX_SECONDS;
const LONG_TURN_MIN_AVG_LOGPROB = -0.4;

/** Byte offset of the quietest frame (lowest energy) between `fromSeconds` and `toSeconds`. */
export function findQuietCut(
  pcm16: Buffer,
  sampleRate: number,
  fromSeconds: number,
  toSeconds: number,
): number {
  const frameSamples = Math.max(1, Math.round(sampleRate * QUIET_FRAME_SECONDS));
  const totalSamples = Math.floor(pcm16.length / 2);
  const firstSample = Math.min(totalSamples, Math.round(sampleRate * fromSeconds));
  const lastSample = Math.min(totalSamples, Math.round(sampleRate * toSeconds));
  let bestStart = lastSample;
  let bestEnergy = Number.POSITIVE_INFINITY;
  for (let start = firstSample; start + frameSamples <= lastSample; start += frameSamples) {
    let energy = 0;
    for (let index = start; index < start + frameSamples; index += 1) {
      const sample = pcm16.readInt16LE(index * 2);
      energy += sample * sample;
    }
    if (energy < bestEnergy) {
      bestEnergy = energy;
      bestStart = start;
    }
  }
  // Cut in the middle of the quiet frame, so neither piece starts or ends on a word.
  const cutSample = Math.min(lastSample, bestStart + Math.floor(frameSamples / 2));
  return cutSample * 2;
}

/** One utterance: the audio not yet decoded and the text of the pieces decoded so far. */
interface ParakeetSegment {
  id: string;
  chunks: Buffer[];
  bytes: number;
  /** All the audio of the utterance, decoded or not. */
  spokenBytes: number;
  pieceTexts: string[];
  /** The word scores of the pieces decoded so far. */
  wordScores: WordScores;
  /** Pieces decode one after another; the final waits for every piece. */
  decoding: Promise<void>;
  openingDecodedAt: number;
  openingPartial: string;
}

function createSegment(): ParakeetSegment {
  return {
    id: uuidv4(),
    chunks: [],
    bytes: 0,
    spokenBytes: 0,
    pieceTexts: [],
    wordScores: { sum: 0, count: 0 },
    decoding: Promise.resolve(),
    openingDecodedAt: 0,
    openingPartial: "",
  };
}

function takeAudio(segment: ParakeetSegment): Buffer {
  const audio =
    segment.chunks.length === 1 ? segment.chunks[0]! : Buffer.concat(segment.chunks, segment.bytes);
  segment.chunks = [];
  segment.bytes = 0;
  return audio;
}

function joinPieces(texts: string[]): string {
  return texts
    .map((text) => text.trim())
    .filter((text) => text.length > 0)
    .join(" ");
}

interface WordScores {
  sum: number;
  count: number;
}

function addWordScores(scores: WordScores, logprobs: readonly LogprobToken[] | undefined): void {
  for (const word of logprobs ?? []) {
    scores.sum += word.logprob;
    scores.count += 1;
  }
}

/** Parakeet's word pieces and their log probabilities (`tokens`, `ys_log_probs`), when given. */
function readWordScores(result: unknown): LogprobToken[] {
  if (typeof result !== "object" || result === null) return [];
  const { tokens, ys_log_probs: logprobs } = result as {
    tokens?: ArrayLike<string>;
    ys_log_probs?: ArrayLike<number>;
  };
  if (!tokens || !logprobs || tokens.length !== logprobs.length) return [];
  return Array.from(logprobs, (logprob, index) => ({ token: tokens[index] ?? "", logprob }));
}

/**
 * Judges a turn decoded in pieces by the words of every piece and the tail. A short turn is only
 * low confidence without text, as when it was decoded whole.
 */
function piecedTurnConfidence(
  transcript: string,
  pieceScores: WordScores,
  tailLogprobs: readonly LogprobToken[] | undefined,
  isLongTurn: boolean,
): { isLowConfidence: boolean; avgLogprob?: number } {
  const scores = { ...pieceScores };
  addWordScores(scores, tailLogprobs);
  if (scores.count === 0) return { isLowConfidence: transcript.length === 0 };
  const avgLogprob = scores.sum / scores.count;
  return {
    isLowConfidence:
      transcript.length === 0 || (isLongTurn && avgLogprob < LONG_TURN_MIN_AVG_LOGPROB),
    avgLogprob,
  };
}

// The decode itself blocks the thread it runs on (the speech worker): let the request that
// queued it be answered first.
function nextTurn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

export class SherpaOnnxParakeetSTT implements SpeechToTextProvider {
  private readonly engine: SherpaParakeetEngine;
  private readonly silencePeakThreshold: number;
  private readonly liveText: boolean;
  private readonly createPauseDetector: SherpaParakeetSttConfig["createPauseDetector"];
  private readonly logger: pino.Logger;
  public readonly id = "local" as const;

  constructor(config: SherpaParakeetSttConfig, logger: pino.Logger) {
    this.engine = config.engine;
    this.silencePeakThreshold = config.silencePeakThreshold ?? DEFAULT_SILENCE_PEAK_THRESHOLD;
    this.liveText = config.liveText ?? true;
    this.createPauseDetector = config.createPauseDetector;
    this.logger = logger.child({ module: "speech", provider: "local", component: "parakeet-stt" });
  }

  public createSession(params: {
    logger: pino.Logger;
    language?: string;
    prompt?: string;
  }): StreamingTranscriptionSession {
    const emitter = new EventEmitter();
    const logger = params.logger.child({ provider: "local", component: "parakeet-stt-session" });
    const requiredSampleRate = this.engine.sampleRate;
    const format = `audio/pcm;rate=${requiredSampleRate}`;
    const pieceMaxBytes = LIVE_STT_PIECE_MAX_SECONDS * requiredSampleRate * 2;
    const pausePieceMinBytes = PAUSE_PIECE_MIN_SECONDS * requiredSampleRate * 2;
    const longTurnBytes = LONG_TURN_SECONDS * requiredSampleRate * 2;
    const pauseDetector = this.openPauseDetector(requiredSampleRate, logger);
    let connected = false;
    let segment = createSegment();
    let previousSegmentId: string | null = null;
    // Pieces and finals decode one at a time, in the order they were cut.
    let decoding: Promise<void> = Promise.resolve();

    const queueDecode = (work: () => Promise<void>) => {
      if (!this.liveText) {
        // Decoded inside the commit request, whose time limit grows with the audio.
        decoding = work();
        return;
      }
      decoding = decoding.then(nextTurn).then(work);
    };

    const decodeOpening = async () => {
      const current = segment;
      if (current.pieceTexts.length > 0) return;
      const seconds = current.bytes / 2 / requiredSampleRate;
      if (seconds < OPENING_PARTIAL_MIN_SECONDS || seconds > OPENING_PARTIAL_MAX_SECONDS) return;
      const now = Date.now();
      if (now - current.openingDecodedAt < OPENING_PARTIAL_INTERVAL_MS) return;
      current.openingDecodedAt = now;
      try {
        const rt = await this.transcribeAudio(Buffer.concat(current.chunks, current.bytes), format);
        // The utterance ended or a piece was decoded meanwhile: newer text is on the way.
        if (segment !== current || current.pieceTexts.length > 0) return;
        if (!rt.text || rt.text === current.openingPartial) return;
        current.openingPartial = rt.text;
        emitter.emit("transcript", { segmentId: current.id, transcript: rt.text, isFinal: false });
      } catch (error) {
        logger.debug({ err: error }, "Parakeet opening decode failed");
      }
    };

    /** Decodes the audio so far: all of it at a pause, else up to the quietest spot after 15 s. */
    const cutPiece = (atPause: boolean) => {
      const current = segment;
      const audio = takeAudio(current);
      const cut = atPause
        ? audio.length
        : findQuietCut(audio, requiredSampleRate, PIECE_MIN_SECONDS, LIVE_STT_PIECE_MAX_SECONDS);
      const rest = audio.subarray(cut);
      if (rest.length > 0) {
        current.chunks.push(rest);
        current.bytes = rest.length;
      }
      const piece = audio.subarray(0, cut);
      const index = current.pieceTexts.push("") - 1;
      queueDecode(async () => {
        const startedAt = Date.now();
        try {
          const rt = await this.transcribeAudio(piece, format);
          current.pieceTexts[index] = rt.text;
          addWordScores(current.wordScores, rt.logprobs);
        } catch (error) {
          // The audio is kept by the caller (voice trace); the other pieces still count.
          logger.warn({ err: error, piece: index }, "Parakeet piece decode failed");
          return;
        }
        logger.debug(
          {
            piece: index,
            atPause,
            seconds: piece.length / 2 / requiredSampleRate,
            ms: Date.now() - startedAt,
          },
          "Parakeet piece decoded",
        );
        // After the commit the final carries every piece.
        if (segment !== current) return;
        const transcript = joinPieces(current.pieceTexts);
        if (transcript) {
          emitter.emit("transcript", { segmentId: current.id, transcript, isFinal: false });
        }
      });
    };

    return {
      requiredSampleRate,
      preferredAutoCommitSeconds: LOCAL_STT_AUTO_COMMIT_SECONDS,
      async connect() {
        connected = true;
      },
      appendPcm16: (chunk: Buffer) => {
        if (!connected) {
          emitter.emit("error", new Error("STT session not connected"));
          return;
        }
        if (chunk.length === 0) return;
        segment.chunks.push(chunk);
        segment.bytes += chunk.length;
        segment.spokenBytes += chunk.length;
        if (!this.liveText) return;
        const paused = pauseDetector?.accept(chunk) ?? false;
        if (segment.bytes >= pieceMaxBytes) {
          cutPiece(false);
          return;
        }
        if (paused && segment.bytes >= pausePieceMinBytes) {
          cutPiece(true);
          return;
        }
        void decodeOpening();
      },
      commit: () => {
        if (!connected) {
          emitter.emit("error", new Error("STT session not connected"));
          return;
        }

        const committed = segment;
        const prev = previousSegmentId;
        const tail = takeAudio(committed);
        previousSegmentId = committed.id;
        segment = createSegment();
        pauseDetector?.reset();
        emitter.emit("committed", { segmentId: committed.id, previousSegmentId: prev });

        queueDecode(async () => {
          try {
            const hasPieces = committed.pieceTexts.length > 0;
            const rt: TranscriptionResult =
              tail.length > 0 || !hasPieces
                ? await this.transcribeAudio(tail, format)
                : { text: "", duration: 0 };
            if (!connected) {
              return;
            }
            const transcript = joinPieces([...committed.pieceTexts, rt.text]);
            emitter.emit("transcript", {
              segmentId: committed.id,
              transcript,
              isFinal: true,
              language: rt.language,
              ...(hasPieces
                ? piecedTurnConfidence(
                    transcript,
                    committed.wordScores,
                    rt.logprobs,
                    committed.spokenBytes >= longTurnBytes,
                  )
                : {
                    logprobs: rt.logprobs,
                    avgLogprob: rt.avgLogprob,
                    isLowConfidence: rt.isLowConfidence,
                  }),
            });
          } catch (err) {
            if (!connected) {
              return;
            }
            emitter.emit("error", err);
          } finally {
            logger.debug(
              { bytes: tail.length, pieces: committed.pieceTexts.length },
              "Parakeet session reset",
            );
          }
        });
      },
      clear() {
        segment = createSegment();
        pauseDetector?.reset();
      },
      close() {
        connected = false;
        segment = createSegment();
        pauseDetector?.reset();
      },
      on(event: "committed" | "transcript" | "error", handler: (payload: never) => void) {
        emitter.on(event, handler as (...args: unknown[]) => void);
        return undefined;
      },
    };
  }

  private openPauseDetector(sampleRate: number, logger: pino.Logger): PauseDetector | null {
    if (!this.createPauseDetector) return null;
    try {
      return this.createPauseDetector({ sampleRate, pauseSeconds: PAUSE_SECONDS });
    } catch (error) {
      // Pieces are then cut by length only: live text is slower, nothing is lost.
      logger.warn({ err: error }, "Parakeet pause detector failed to start");
      return null;
    }
  }

  public async transcribeAudio(audioBuffer: Buffer, format: string): Promise<TranscriptionResult> {
    const start = Date.now();
    let { sampleRate: inputRate, pcm16 } = decodePcm16AudioInput(
      audioBuffer,
      format,
      this.engine.sampleRate,
    );

    if (pcm16.length === 0) {
      return { text: "", duration: Date.now() - start, isLowConfidence: true };
    }

    const peak = pcm16lePeakAbs(pcm16);
    if (peak < this.silencePeakThreshold) {
      return { text: "", duration: Date.now() - start, isLowConfidence: true };
    }

    let pcmForModel = pcm16;
    if (inputRate !== this.engine.sampleRate) {
      const resampler = new Pcm16MonoResampler({ inputRate, outputRate: this.engine.sampleRate });
      pcmForModel = resampler.processChunk(pcm16);
      inputRate = this.engine.sampleRate;
    }

    const gain = computePeakGain(pcmForModel, {
      silencePeakThreshold: this.silencePeakThreshold,
    });

    const stream = this.engine.createStream();
    try {
      const floatSamples = pcm16leToFloat32(pcmForModel, gain);
      this.engine.acceptWaveform(stream, inputRate, floatSamples);
      this.engine.recognizer.decode(stream);
      const result = this.engine.recognizer.getResult(stream);
      const text = String(
        (typeof result === "object" && result && "text" in result ? result.text : undefined) ??
          result ??
          "",
      ).trim();
      const duration = Date.now() - start;
      this.logger.debug({ duration, textLength: text.length }, "Parakeet transcription complete");
      const logprobs = readWordScores(result);
      return {
        text,
        duration,
        ...(logprobs.length > 0
          ? {
              logprobs,
              avgLogprob: logprobs.reduce((sum, word) => sum + word.logprob, 0) / logprobs.length,
            }
          : {}),
        ...(text.length === 0 ? { isLowConfidence: true } : {}),
      };
    } finally {
      try {
        stream.free?.();
      } catch {
        // ignore
      }
    }
  }
}
