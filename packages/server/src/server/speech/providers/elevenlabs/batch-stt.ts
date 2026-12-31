import { buildChatKeyterms } from "../cloud/keyterms.js";
import { CloudSttError } from "../cloud/segmented-stt.js";
import type { RecordingTranscriber } from "../../speech-provider.js";
import type { VoiceTerms } from "../../voice-terms.js";
import { limitElevenLabsKeyterms, type ElevenLabsSttConfig } from "./stt-config.js";

/** Scribe's non-live model: it hears a recording whole, so no word is cut at a segment's edge. */
export const ELEVENLABS_BATCH_STT_MODEL = "scribe_v3";

/** How long the whole-recording request may take before the live text is used instead. */
export function scribeBatchTimeoutMs(audioSeconds: number): number {
  return Math.round(Math.min(20_000, 6_000 + audioSeconds * 100));
}

/**
 * ElevenLabs Scribe over `POST /v1/speech-to-text`, for one finished recording: 16 kHz mono PCM16,
 * the rate the live session takes, sent raw (`pcm_s16le_16`, the lowest-latency format).
 */
export class ElevenLabsRecordingTranscriber implements RecordingTranscriber {
  readonly model = ELEVENLABS_BATCH_STT_MODEL;

  constructor(
    private readonly url: string,
    private readonly config: ElevenLabsSttConfig,
    private readonly timeoutMs: (audioSeconds: number) => number = scribeBatchTimeoutMs,
  ) {}

  budgetMs(audioSeconds: number): number {
    return this.timeoutMs(audioSeconds);
  }

  async transcribe(pcm16: Buffer[], sampleRate: number, chat?: VoiceTerms): Promise<string> {
    if (sampleRate !== 16_000) {
      throw new CloudSttError(`Scribe takes 16 kHz audio, not ${sampleRate}`, "sample rate");
    }
    const form = new FormData();
    form.set("model_id", this.model);
    form.set("file_format", "pcm_s16le_16");
    form.set("tag_audio_events", "false");
    const keyterms = chat
      ? limitElevenLabsKeyterms(buildChatKeyterms(this.config.keyterms, chat))
      : this.config.keyterms;
    for (const term of keyterms) form.append("keyterms", term);
    // As the live session: only a site that sets a language sends one, else Scribe detects it.
    if (this.config.language) form.set("language_code", this.config.language);
    // The chunks are never backed by shared memory, which is all `BlobPart` rules out.
    form.set("file", new Blob(pcm16 as Uint8Array<ArrayBuffer>[]), "dictation.pcm");

    const bytes = pcm16.reduce((total, chunk) => total + chunk.length, 0);
    const signal = AbortSignal.timeout(this.budgetMs(bytes / (sampleRate * 2)));
    let response: Response;
    let body: unknown;
    try {
      response = await fetch(this.url, {
        method: "POST",
        headers: { "xi-api-key": this.config.apiKey },
        body: form,
        signal,
      });
      body = response.ok ? await response.json() : await response.body?.cancel();
    } catch (error) {
      const reason = signal.aborted ? "timeout" : "request failed";
      throw new CloudSttError(`Scribe recording ${reason}`, reason, { cause: error });
    }
    if (!response.ok) {
      throw new CloudSttError(
        `Scribe recording: HTTP ${response.status}`,
        `HTTP ${response.status}`,
      );
    }
    const text = (body as { text?: unknown } | null)?.text;
    const trimmed = typeof text === "string" ? text.trim() : "";
    if (!trimmed) throw new CloudSttError("Scribe recording: no words", "empty result");
    return trimmed;
  }
}
