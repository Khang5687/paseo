import type pino from "pino";
import { Readable } from "node:stream";
import type {
  SpeechStreamResult,
  SpeechSynthesisOptions,
  TextToSpeechProvider,
} from "../../speech-provider.js";
import type { ElevenLabsTtsConfig } from "./config.js";
import { timeStretchPcm16 } from "./time-stretch.js";

// `voice_settings.speed` accepts 0.7 to 1.2. A faster or slower read-back asks for the nearest
// edge and the rest is applied to the audio here (see time-stretch.ts).
export const ELEVENLABS_MIN_SPEED = 0.7;
export const ELEVENLABS_MAX_SPEED = 1.2;

const OUTPUT_FORMAT = "pcm_24000";
const SAMPLE_RATE = 24_000;
// Past this, a cloud voice is slower than the local one it falls back to.
const FIRST_BYTE_TIMEOUT_MS = 2000;
const STALL_TIMEOUT_MS = 5000;
const STRETCH_EPSILON = 0.01;

export class ElevenLabsRequestError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "ElevenLabsRequestError";
  }
}

export interface ElevenLabsTtsOptions {
  fetch?: typeof fetch;
  firstByteTimeoutMs?: number;
  stallTimeoutMs?: number;
}

export class ElevenLabsTTS implements TextToSpeechProvider {
  private readonly logger: pino.Logger;
  private readonly fetchImpl: typeof fetch;
  private readonly firstByteTimeoutMs: number;
  private readonly stallTimeoutMs: number;

  constructor(
    private readonly config: ElevenLabsTtsConfig,
    parentLogger: pino.Logger,
    options: ElevenLabsTtsOptions = {},
  ) {
    this.logger = parentLogger.child({ module: "agent", provider: "elevenlabs", component: "tts" });
    this.fetchImpl = options.fetch ?? fetch;
    this.firstByteTimeoutMs = options.firstByteTimeoutMs ?? FIRST_BYTE_TIMEOUT_MS;
    this.stallTimeoutMs = options.stallTimeoutMs ?? STALL_TIMEOUT_MS;
    this.logger.info(
      { voice: config.voiceId, model: config.model, format: OUTPUT_FORMAT },
      "TTS (ElevenLabs) initialized",
    );
  }

  public async synthesizeSpeech(
    text: string,
    options?: SpeechSynthesisOptions,
  ): Promise<SpeechStreamResult> {
    if (!text || text.trim().length === 0) {
      throw new Error("Cannot synthesize empty text");
    }

    const requested = options?.speed;
    const speed =
      requested === undefined
        ? undefined
        : Math.min(ELEVENLABS_MAX_SPEED, Math.max(ELEVENLABS_MIN_SPEED, requested));
    const startedAt = Date.now();
    const audio = await this.requestAudio(text, speed);
    const residual = requested !== undefined && speed !== undefined ? requested / speed : 1;
    const output =
      Math.abs(residual - 1) > STRETCH_EPSILON
        ? timeStretchPcm16(audio, SAMPLE_RATE, residual)
        : audio;
    this.logger.debug({ duration: Date.now() - startedAt, bytes: output.length }, "Speech ready");
    return {
      // Prefetched speech can wait through playback of an earlier sentence, so the whole
      // sentence is read here rather than leaving an unread body for fetch to cancel.
      stream: Readable.from([output]),
      format: `pcm;rate=${SAMPLE_RATE}`,
    };
  }

  private async requestAudio(text: string, speed: number | undefined): Promise<Buffer> {
    const { apiKey, voiceId, model, baseUrl } = this.config;
    const url = new URL(
      `/v1/text-to-speech/${encodeURIComponent(voiceId)}/stream`,
      baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`,
    );
    url.searchParams.set("output_format", OUTPUT_FORMAT);

    const controller = new AbortController();
    let timeoutMs = this.firstByteTimeoutMs;
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
    };

    try {
      arm();
      const response = await this.fetchImpl(url, {
        method: "POST",
        headers: { "xi-api-key": apiKey, "content-type": "application/json" },
        body: JSON.stringify({
          text,
          model_id: model,
          ...(speed !== undefined ? { voice_settings: { speed } } : {}),
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new ElevenLabsRequestError(
          `ElevenLabs returned HTTP ${response.status}`,
          response.status,
        );
      }
      if (!response.body) {
        throw new ElevenLabsRequestError("ElevenLabs returned no audio");
      }

      const chunks: Buffer[] = [];
      const reader = response.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(Buffer.from(value));
        timeoutMs = this.stallTimeoutMs;
        arm();
      }
      const audio = Buffer.concat(chunks);
      // PCM16 is two bytes a sample; a cut-off body can end mid-sample.
      const whole = audio.subarray(0, audio.length & ~1);
      if (whole.length === 0) {
        throw new ElevenLabsRequestError("ElevenLabs returned empty audio");
      }
      return whole;
    } catch (error) {
      if (error instanceof ElevenLabsRequestError) throw error;
      throw new ElevenLabsRequestError(
        timedOut
          ? `ElevenLabs timed out after ${timeoutMs} ms`
          : `ElevenLabs request failed: ${error instanceof Error ? error.message : String(error)}`,
        undefined,
        { cause: error },
      );
    } finally {
      clearTimeout(timer);
    }
  }
}
