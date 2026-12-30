import type pino from "pino";
import type {
  SpeechStreamResult,
  SpeechSynthesisOptions,
  TextToSpeechProvider,
} from "../../speech-provider.js";

// After a failure the cloud voice rests this long, so the rest of the turn is spoken by one
// voice and a dead service costs one slow sentence, not one per sentence.
export const CLOUD_TTS_RETRY_AFTER_MS = 30_000;

/**
 * Speaks with the cloud voice and falls back to the local one for any sentence the cloud voice
 * cannot deliver (no network, 401, 429, 5xx, a slow first byte). Nothing is spoken about the
 * failure. There is no permanent switch: the cloud voice is tried again after a short rest.
 * The failure is logged once per streak, and again only after the cloud voice worked. A sentence
 * the local voice spoke carries `fallbackReason`, for the voice trace.
 */
export class CloudWithLocalFallbackTts implements TextToSpeechProvider {
  readonly id: TextToSpeechProvider["id"];
  private retryAt = 0;
  private failing = false;
  private lastReason = "";

  constructor(
    private readonly cloud: TextToSpeechProvider,
    private readonly local: TextToSpeechProvider,
    private readonly logger: pino.Logger,
    private readonly now: () => number = Date.now,
  ) {
    this.id = cloud.id;
  }

  activeVoice(): string {
    return this.now() >= this.retryAt ? "cloud" : "local";
  }

  async synthesizeSpeech(
    text: string,
    options?: SpeechSynthesisOptions,
  ): Promise<SpeechStreamResult> {
    let fallbackReason = `cloud resting after ${this.lastReason}`;
    if (this.now() >= this.retryAt) {
      try {
        const result = await this.cloud.synthesizeSpeech(text, options);
        if (this.failing) {
          this.failing = false;
          this.logger.info("Cloud voice is reachable again; read-back uses it");
        }
        return result;
      } catch (error) {
        this.retryAt = this.now() + CLOUD_TTS_RETRY_AFTER_MS;
        this.lastReason = error instanceof Error ? error.message : String(error);
        fallbackReason = this.lastReason;
        if (!this.failing) {
          this.failing = true;
          this.logger.warn(
            { err: error, retryAfterMs: CLOUD_TTS_RETRY_AFTER_MS },
            "Cloud voice failed; read-back uses the local voice until it recovers",
          );
        }
      }
    }
    const result = await this.local.synthesizeSpeech(text, options);
    return { ...result, fallbackReason };
  }
}
