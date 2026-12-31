import type pino from "pino";

import type { SpeechToTextProvider, StreamingTranscriptionSession } from "../../speech-provider.js";
import type { VoiceTerms } from "../../voice-terms.js";
import { buildChatKeyterms } from "../cloud/keyterms.js";
import {
  CloudSttError,
  SegmentedSttSession,
  SttSegmentSocket,
  type SttSegmentEvents,
} from "../cloud/segmented-stt.js";
import { ElevenLabsRecordingTranscriber } from "./batch-stt.js";
import { limitElevenLabsKeyterms, type ElevenLabsSttConfig } from "./stt-config.js";

// Scribe's realtime API takes 16 kHz PCM16 (`pcm_16000`, its recommended format), the rate the
// voice turn detector already runs at, so voice audio needs no second resample.
const SAMPLE_RATE = 16_000;
/**
 * How long Scribe may stay silent: from opening a segment's socket to `session_started`, and from
 * the closing commit to its `committed_transcript`. Past it the segment fails, and with the local
 * fallback behind it the local model hears that turn.
 */
export const ELEVENLABS_STT_RESPONSE_TIMEOUT_MS = 3000;
/**
 * Scribe commits by itself after about 36 s of audio, and its docs advise committing every
 * 20-30 s for latency. Committing at 25 s keeps every commit ours, so each closing commit is
 * answered by exactly one `committed_transcript`.
 */
const INTERNAL_COMMIT_BYTES = 25 * SAMPLE_RATE * 2;

/** Messages that are not errors; every other message with an `error` field is one. */
const INFO_MESSAGE_TYPES: Record<string, true> = {
  session_started: true,
  partial_transcript: true,
  committed_transcript: true,
  committed_transcript_with_timestamps: true,
  warning: true,
  keyterms_updated: true,
  keyterms_update_rejected: true,
};

export class ElevenLabsSttError extends CloudSttError {
  constructor(message: string, reason: string, options?: ErrorOptions) {
    super(message, reason, options);
    this.name = "ElevenLabsSttError";
  }
}

export interface ElevenLabsRealtimeSttOptions {
  responseTimeoutMs?: number;
}

/** The realtime URL for one segment. The key goes in a header, never in the URL. */
export function buildScribeRealtimeUrl(config: ElevenLabsSttConfig): string {
  const url = new URL("/v1/speech-to-text/realtime", config.baseUrl);
  url.searchParams.set("model_id", config.model);
  url.searchParams.set("audio_format", `pcm_${SAMPLE_RATE}`);
  url.searchParams.set("commit_strategy", "manual");
  for (const term of config.keyterms) url.searchParams.append("keyterms", term);
  if (config.language) url.searchParams.set("language_code", config.language);
  // Only Scribe v3 Live has it (other models refuse the connection). Without a set language it
  // follows switches mid-sentence, such as Vietnamese words inside English.
  else if (config.model === "scribe_v3_live") url.searchParams.set("multilang_mode", "true");
  return url.toString();
}

/**
 * One segment on its own socket. Scribe closes a socket that gets no audio for 15 s, which a
 * socket per segment never does.
 */
class ScribeSegment extends SttSegmentSocket {
  private readonly committedTexts: string[] = [];
  private partial = "";
  private pendingCommits = 0;
  private bytesSinceCommit = 0;

  constructor(config: ElevenLabsSttConfig, responseTimeoutMs: number, events: SttSegmentEvents) {
    super({
      service: "Scribe",
      url: buildScribeRealtimeUrl(config),
      headers: { "xi-api-key": config.apiKey },
      readyMessage: "session_started",
      finalMessage: "committed_transcript",
      responseTimeoutMs,
      events,
    });
  }

  appendPcm16(pcm16: Buffer): void {
    if (this.isFinished) return;
    this.bytesSinceCommit += pcm16.length;
    const commit = this.bytesSinceCommit >= INTERNAL_COMMIT_BYTES;
    if (commit) {
      this.bytesSinceCommit = 0;
      this.pendingCommits += 1;
    }
    this.send({
      message_type: "input_audio_chunk",
      audio_base_64: pcm16.toString("base64"),
      commit,
      sample_rate: SAMPLE_RATE,
    });
  }

  /** The closing commit: the segment's text is final once every commit is answered. */
  commit(): void {
    if (this.isFinished || this.awaitingFinal) return;
    this.awaitingFinal = true;
    if (this.bytesSinceCommit > 0) {
      this.bytesSinceCommit = 0;
      this.pendingCommits += 1;
      this.send({
        message_type: "input_audio_chunk",
        audio_base_64: "",
        commit: true,
        sample_rate: SAMPLE_RATE,
      });
    }
    if (this.pendingCommits === 0) {
      this.finish(this.committedTexts.join(" "));
      return;
    }
    this.armFinalTimer();
  }

  protected createError(message: string, reason: string, options?: ErrorOptions): CloudSttError {
    return new ElevenLabsSttError(message, reason, options);
  }

  protected handleMessage(message: Record<string, unknown>): void {
    const type = typeof message.message_type === "string" ? message.message_type : "";
    const text = typeof message.text === "string" ? message.text.trim() : "";
    if (!INFO_MESSAGE_TYPES[type] && typeof message.error === "string") {
      this.fail(`Scribe ${type}: ${message.error}`, type || "error");
      return;
    }
    switch (type) {
      case "session_started":
        this.markReady();
        return;
      case "partial_transcript":
        // An empty partial is a keepalive or the start of a segment: nothing new to show.
        if (!text || text === this.partial) return;
        this.partial = text;
        this.events.onPartial(this.joined());
        return;
      case "committed_transcript":
        this.pendingCommits = Math.max(0, this.pendingCommits - 1);
        this.partial = "";
        if (text) this.committedTexts.push(text);
        if (this.awaitingFinal && this.pendingCommits === 0) {
          this.finish(this.committedTexts.join(" "));
          return;
        }
        if (text) this.events.onPartial(this.joined());
        return;
    }
  }

  private joined(): string {
    return [...this.committedTexts, this.partial].filter(Boolean).join(" ");
  }
}

/** ElevenLabs Scribe over its realtime WebSocket API, with live partial text. */
export class ElevenLabsRealtimeSTT implements SpeechToTextProvider {
  readonly id = "elevenlabs" as const;
  readonly model: string;
  readonly recordingTranscriber?: ElevenLabsRecordingTranscriber;
  private readonly logger: pino.Logger;
  private readonly responseTimeoutMs: number;

  constructor(
    private readonly config: ElevenLabsSttConfig,
    parentLogger: pino.Logger,
    options: ElevenLabsRealtimeSttOptions = {},
  ) {
    this.logger = parentLogger.child({
      module: "speech",
      provider: "elevenlabs",
      component: "stt",
    });
    this.responseTimeoutMs = options.responseTimeoutMs ?? ELEVENLABS_STT_RESPONSE_TIMEOUT_MS;
    this.model = config.model;
    if (config.recordingUrl) {
      this.recordingTranscriber = new ElevenLabsRecordingTranscriber(config.recordingUrl, config);
    }
    this.logger.info(
      { model: config.model, keyterms: config.keyterms.length, language: config.language },
      "STT (ElevenLabs Scribe realtime) initialized",
    );
  }

  keytermsFor(chat: VoiceTerms): string[] {
    return limitElevenLabsKeyterms(buildChatKeyterms(this.config.keyterms, chat));
  }

  createSession(params: {
    logger: pino.Logger;
    terms?: () => VoiceTerms | undefined;
  }): StreamingTranscriptionSession {
    return new SegmentedSttSession({
      provider: this.id,
      requiredSampleRate: SAMPLE_RATE,
      logger: params.logger.child({ provider: this.id, component: "stt-session" }),
      // Read at each segment, so an edited word file applies to the next utterance.
      openSegment: (events) => {
        const chat = params.terms?.();
        const config = chat ? { ...this.config, keyterms: this.keytermsFor(chat) } : this.config;
        return new ScribeSegment(config, this.responseTimeoutMs, events);
      },
    });
  }
}
