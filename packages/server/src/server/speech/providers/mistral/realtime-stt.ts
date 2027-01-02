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
import { DEFAULT_MISTRAL_STT_LANGUAGES, type MistralSttConfig } from "./stt-config.js";

// The rate the voice turn detector already runs at, so voice audio needs no second resample.
const SAMPLE_RATE = 16_000;
/**
 * How long Voxtral may stay silent: from opening a segment's socket to `session.updated`, and from
 * the flush to the next text or `transcription.flush_done`. Measured 2026-12-23 from the Omen:
 * ready in 1.2 to 1.6 s, flush done in 0.3 s live and 1.2 s with 6 s of audio still queued.
 */
export const MISTRAL_STT_RESPONSE_TIMEOUT_MS = 4000;

export class MistralSttError extends CloudSttError {
  constructor(message: string, reason: string, options?: ErrorOptions) {
    super(message, reason, options);
    this.name = "MistralSttError";
  }
}

export interface MistralRealtimeSttOptions {
  responseTimeoutMs?: number;
}

/** The realtime URL. The key goes in a header, never in the URL. */
export function buildVoxtralRealtimeUrl(config: MistralSttConfig): string {
  const url = new URL("/v1/audio/transcriptions/realtime", config.baseUrl);
  url.searchParams.set("model", config.model);
  return url.toString();
}

/**
 * One segment on its own socket, ended with `input_audio.flush_now`: its `flush_done` comes about
 * 0.35 s before the `transcription.done` that `input_audio.end` would answer with, and with the
 * same text. No `turn_detection`: Paseo's turn detector ends turns.
 */
class VoxtralSegment extends SttSegmentSocket {
  private text = "";

  constructor(
    private readonly config: MistralSttConfig,
    responseTimeoutMs: number,
    events: SttSegmentEvents,
  ) {
    super({
      service: "Voxtral",
      url: buildVoxtralRealtimeUrl(config),
      headers: { authorization: `Bearer ${config.apiKey}` },
      readyMessage: "session.updated",
      finalMessage: "transcription.flush_done",
      responseTimeoutMs,
      events,
    });
  }

  appendPcm16(pcm16: Buffer): void {
    if (this.isFinished) return;
    this.send({ type: "input_audio.append", audio: pcm16.toString("base64") });
  }

  commit(): void {
    if (this.isFinished || this.awaitingFinal) return;
    this.awaitingFinal = true;
    this.send({ type: "input_audio.flush_now" });
    this.armFinalTimer();
  }

  protected createError(message: string, reason: string, options?: ErrorOptions): CloudSttError {
    return new MistralSttError(message, reason, options);
  }

  protected handleMessage(message: Record<string, unknown>): void {
    switch (message.type) {
      case "session.created":
        // Settings are fixed once audio starts, so they go first and the audio waits.
        this.sendNow({ type: "session.update", session: this.sessionSettings() });
        return;
      case "session.updated":
        this.markReady();
        return;
      case "transcription.text.delta":
        // Deltas only add to the text; they carry their own spaces.
        if (typeof message.text !== "string" || !message.text) return;
        this.text += message.text;
        if (this.awaitingFinal) this.armFinalTimer();
        if (this.text.trim()) this.events.onPartial(this.text.trim());
        return;
      case "transcription.flush_done":
        if (this.awaitingFinal) this.finish(this.text.trim());
        return;
      case "transcription.done":
        // Only after `input_audio.end`, which we never send: the service ended the session.
        if (this.awaitingFinal && typeof message.text === "string") {
          this.finish(message.text.trim());
          return;
        }
        this.fail("Voxtral ended the session", "session ended");
        return;
      case "error": {
        const error = message.error as { code?: unknown; message?: unknown } | undefined;
        const code = typeof error?.code === "number" ? `error ${error.code}` : "error";
        this.fail(`Voxtral ${code}: ${JSON.stringify(error?.message)}`, code);
        return;
      }
    }
  }

  private sessionSettings(): Record<string, unknown> {
    const { keyterms, language } = this.config;
    return {
      audio_format: { encoding: "pcm_s16le", sample_rate: SAMPLE_RATE },
      context_bias: keyterms,
      ...(language ? { language } : { languages: DEFAULT_MISTRAL_STT_LANGUAGES }),
    };
  }
}

/** Mistral Voxtral over its realtime WebSocket API, with live partial text. */
export class MistralRealtimeSTT implements SpeechToTextProvider {
  readonly id = "mistral" as const;
  private readonly logger: pino.Logger;
  private readonly responseTimeoutMs: number;

  constructor(
    private readonly config: MistralSttConfig,
    parentLogger: pino.Logger,
    options: MistralRealtimeSttOptions = {},
  ) {
    this.logger = parentLogger.child({ module: "speech", provider: "mistral", component: "stt" });
    this.responseTimeoutMs = options.responseTimeoutMs ?? MISTRAL_STT_RESPONSE_TIMEOUT_MS;
    this.logger.info(
      { model: config.model, keyterms: config.keyterms.length, language: config.language },
      "STT (Mistral Voxtral realtime) initialized",
    );
  }

  keytermsFor(chat: VoiceTerms): string[] {
    return buildChatKeyterms(this.config.keyterms, chat);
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
        return new VoxtralSegment(config, this.responseTimeoutMs, events);
      },
    });
  }
}
