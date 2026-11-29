import { EventEmitter } from "node:events";
import { v4 as uuidv4 } from "uuid";
import type pino from "pino";

import type {
  SpeechToTextProvider,
  StreamingTranscriptionSession,
  TranscriptionResult,
} from "../../../speech-provider.js";
import { Pcm16MonoResampler } from "../../../../agent/pcm16-resampler.js";
import {
  parsePcm16MonoWav,
  parsePcmRateFromFormat,
  pcm16lePeakAbs,
  pcm16leToFloat32,
} from "../../../audio.js";
import { SherpaOfflineRecognizerEngine } from "./sherpa-offline-recognizer.js";

export interface SherpaParakeetSttConfig {
  engine: SherpaOfflineRecognizerEngine;
  silencePeakThreshold?: number;
}

/**
 * Live sessions decode the opening of each utterance again every so often and send it as a
 * partial transcript. A stop word must open what was said (`session/voice/stop-words.ts`), and the
 * whole utterance is only decoded at its end, so this is what lets one stop the agent's voice
 * while the owner is still talking. Only the opening: decoding a long utterance over and over
 * would hold the speech worker for nothing.
 */
const OPENING_PARTIAL_MIN_SECONDS = 0.4;
const OPENING_PARTIAL_MAX_SECONDS = 2.5;
const OPENING_PARTIAL_INTERVAL_MS = 300;

export class SherpaOnnxParakeetSTT implements SpeechToTextProvider {
  private readonly engine: SherpaOfflineRecognizerEngine;
  private readonly silencePeakThreshold: number;
  private readonly logger: pino.Logger;
  public readonly id = "local" as const;

  constructor(config: SherpaParakeetSttConfig, logger: pino.Logger) {
    this.engine = config.engine;
    this.silencePeakThreshold = config.silencePeakThreshold ?? 300;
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
    let connected = false;
    let segmentId = uuidv4();
    let previousSegmentId: string | null = null;
    let pcm16: Buffer = Buffer.alloc(0);
    let openingDecodedAt = 0;
    let openingPartial = "";

    const decodeOpening = async () => {
      const seconds = pcm16.length / 2 / requiredSampleRate;
      if (seconds < OPENING_PARTIAL_MIN_SECONDS || seconds > OPENING_PARTIAL_MAX_SECONDS) return;
      const now = Date.now();
      if (now - openingDecodedAt < OPENING_PARTIAL_INTERVAL_MS) return;
      openingDecodedAt = now;
      const decodedSegmentId = segmentId;
      try {
        const rt = await this.transcribeAudio(pcm16, `audio/pcm;rate=${requiredSampleRate}`);
        // The utterance ended meanwhile: its final transcript is on the way.
        if (segmentId !== decodedSegmentId || !rt.text || rt.text === openingPartial) return;
        openingPartial = rt.text;
        emitter.emit("transcript", {
          segmentId: decodedSegmentId,
          transcript: rt.text,
          isFinal: false,
        });
      } catch (error) {
        logger.debug({ err: error }, "Parakeet opening decode failed");
      }
    };
    const resetOpening = () => {
      openingDecodedAt = 0;
      openingPartial = "";
    };

    return {
      requiredSampleRate,
      async connect() {
        connected = true;
      },
      appendPcm16(chunk: Buffer) {
        if (!connected) {
          emitter.emit("error", new Error("STT session not connected"));
          return;
        }
        pcm16 = pcm16.length === 0 ? chunk : Buffer.concat([pcm16, chunk]);
        void decodeOpening();
      },
      commit: () => {
        if (!connected) {
          emitter.emit("error", new Error("STT session not connected"));
          return;
        }

        const committedId = segmentId;
        const prev = previousSegmentId;
        const committedPcm16 = pcm16;
        previousSegmentId = committedId;
        segmentId = uuidv4();
        pcm16 = Buffer.alloc(0);
        resetOpening();
        emitter.emit("committed", { segmentId: committedId, previousSegmentId: prev });

        void (async () => {
          try {
            const rt = await this.transcribeAudio(
              committedPcm16,
              `audio/pcm;rate=${requiredSampleRate}`,
            );
            emitter.emit("transcript", {
              segmentId: committedId,
              transcript: rt.text,
              isFinal: true,
              language: rt.language,
              logprobs: rt.logprobs,
              avgLogprob: rt.avgLogprob,
              isLowConfidence: rt.isLowConfidence,
            });
          } catch (err) {
            emitter.emit("error", err);
          } finally {
            logger.debug({ bytes: committedPcm16.length }, "Parakeet session reset");
          }
        })();
      },
      clear() {
        pcm16 = Buffer.alloc(0);
        segmentId = uuidv4();
        resetOpening();
      },
      close() {
        connected = false;
        pcm16 = Buffer.alloc(0);
      },
      on(event: "committed" | "transcript" | "error", handler: (payload: never) => void) {
        emitter.on(event, handler as (...args: unknown[]) => void);
        return undefined;
      },
    };
  }

  public async transcribeAudio(audioBuffer: Buffer, format: string): Promise<TranscriptionResult> {
    const start = Date.now();

    let inputRate: number;
    let pcm16: Buffer;

    if (format.toLowerCase().includes("audio/wav")) {
      const parsed = parsePcm16MonoWav(audioBuffer);
      inputRate = parsed.sampleRate;
      pcm16 = parsed.pcm16;
    } else if (format.toLowerCase().includes("audio/pcm")) {
      inputRate = parsePcmRateFromFormat(format, this.engine.sampleRate) ?? this.engine.sampleRate;
      pcm16 = audioBuffer;
    } else {
      throw new Error(`Unsupported audio format for sherpa Parakeet STT: ${format}`);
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

    const peakForModel = pcm16lePeakAbs(pcmForModel);
    const peakFloat = peakForModel / 32768.0;
    const targetPeak = 0.6;
    const maxGain = 50;
    const gain =
      peakFloat > 0 && peakFloat < targetPeak ? Math.min(maxGain, targetPeak / peakFloat) : 1;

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
      return { text, duration, ...(text.length === 0 ? { isLowConfidence: true } : {}) };
    } finally {
      try {
        stream.free?.();
      } catch {
        // ignore
      }
    }
  }
}
