import type pino from "pino";
import type { Readable } from "node:stream";

import type { VoiceTerms } from "./voice-terms.js";

export interface LogprobToken {
  token: string;
  logprob: number;
  bytes?: number[];
}

export interface TranscriptionResult {
  text: string;
  language?: string;
  duration?: number;
  logprobs?: LogprobToken[];
  avgLogprob?: number;
  isLowConfidence?: boolean;
}

export interface StreamingTranscriptionCommittedEvent {
  segmentId: string;
  previousSegmentId: string | null;
}

export interface StreamingTranscriptionEvent {
  segmentId: string;
  transcript: string;
  isFinal: boolean;
  language?: string;
  logprobs?: LogprobToken[];
  avgLogprob?: number;
  isLowConfidence?: boolean;
  /** Which provider heard it, set by a session that can switch providers (a cloud with a fallback). */
  provider?: string;
  /** On a final the fallback produced: why the cloud provider was not used for this segment. */
  fallbackReason?: string;
}

export interface StreamingTranscriptionSession {
  /**
   * Required PCM16LE sample rate for `appendPcm16()`.
   * Callers are responsible for resampling before appending.
   */
  requiredSampleRate: number;

  /**
   * Preferred interval (in seconds) between automatic segment commits while streaming.
   * Defaults to 15s when omitted. Set to 0 to disable automatic commits.
   */
  preferredAutoCommitSeconds?: number;

  connect(): Promise<void>;
  appendPcm16(pcm16le: Buffer): void;
  commit(): void;
  clear(): void;
  close(): void;

  on(event: "committed", handler: (payload: StreamingTranscriptionCommittedEvent) => void): unknown;
  on(event: "transcript", handler: (payload: StreamingTranscriptionEvent) => void): unknown;
  on(event: "error", handler: (err: unknown) => void): unknown;
}

/** Hears a finished recording in one request, for a text better than the live pieces joined. */
export interface RecordingTranscriber {
  readonly model: string;
  /** The longest `transcribe` takes for this much audio before it rejects. */
  budgetMs(audioSeconds: number): number;
  /** Mono PCM16LE chunks in order. Resolves with words, never `""`; rejects otherwise. */
  transcribe(pcm16: Buffer[], sampleRate: number, terms?: VoiceTerms): Promise<string>;
}

export interface SpeechToTextProvider {
  id: "openai" | "local" | (string & {});
  /** The model its live sessions hear with, when it names one. */
  readonly model?: string;
  /** Only on a site that can also hear a whole recording (dictation on Scribe). */
  readonly recordingTranscriber?: RecordingTranscriber;
  /** The words a session for a chat with these word files is told to expect; absent: none. */
  keytermsFor?(terms: VoiceTerms): string[];
  createSession(params: {
    logger: pino.Logger;
    language?: string;
    prompt?: string;
    /** The chat's words, read whenever the provider opens a new stretch of speech. */
    terms?: () => VoiceTerms | undefined;
  }): StreamingTranscriptionSession;
}

export interface SpeechStreamResult {
  stream: Readable;
  format: string;
  /** Set when a cloud voice's fallback spoke the text: why the cloud voice did not. */
  fallbackReason?: string;
}

export interface SpeechSynthesisOptions {
  /** Playback speed, 1 = normal. Chosen per call so a setting change needs no new provider. */
  speed?: number;
}

export interface TextToSpeechProvider {
  readonly id: "openai" | "local" | (string & {});
  synthesizeSpeech(text: string, options?: SpeechSynthesisOptions): Promise<SpeechStreamResult>;
  /**
   * Which voice the next sentence would use, for a provider that switches voices by itself.
   * Clips cached by `TTSManager` are made again when it changes.
   */
  activeVoice?(): string;
}
