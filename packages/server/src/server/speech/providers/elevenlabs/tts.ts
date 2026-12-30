import type pino from "pino";
import { Readable } from "node:stream";
import type {
  SpeechStreamResult,
  SpeechSynthesisOptions,
  TextToSpeechProvider,
} from "../../speech-provider.js";
import type { ElevenLabsTtsConfig } from "./config.js";
import { timeStretchPcm16 } from "../cloud/time-stretch.js";

// `voice_settings.speed` accepts 0.7 to 1.2. A faster or slower read-back asks for the nearest
// edge and the rest is applied to the audio here (see ../cloud/time-stretch.ts).
export const ELEVENLABS_MIN_SPEED = 0.7;
export const ELEVENLABS_MAX_SPEED = 1.2;

const DIRECT_OUTPUT_FORMAT = "pcm_24000";
// Both routes return 24 kHz signed 16-bit mono PCM.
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
  readonly id = "elevenlabs" as const;
  private readonly logger: pino.Logger;
  private readonly fetchImpl: typeof fetch;
  private readonly firstByteTimeoutMs: number;
  private readonly stallTimeoutMs: number;
  // Names the service that failed in error messages and logs.
  private readonly source: string;

  constructor(
    private readonly config: ElevenLabsTtsConfig,
    parentLogger: pino.Logger,
    options: ElevenLabsTtsOptions = {},
  ) {
    this.logger = parentLogger.child({ module: "agent", provider: "elevenlabs", component: "tts" });
    this.fetchImpl = options.fetch ?? fetch;
    this.firstByteTimeoutMs = options.firstByteTimeoutMs ?? FIRST_BYTE_TIMEOUT_MS;
    this.stallTimeoutMs = options.stallTimeoutMs ?? STALL_TIMEOUT_MS;
    this.source = config.route === "openrouter" ? "OpenRouter" : "ElevenLabs";
    this.logger.info(
      { route: config.route, voice: config.voiceId, model: config.model },
      `TTS (ElevenLabs via ${config.route === "openrouter" ? "OpenRouter" : "direct"}) initialized`,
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
  // The same voice and model on either route: ElevenLabs' own streaming endpoint, or OpenRouter's
  // OpenAI-style `audio/speech`, which names the voice and takes `speed` at the top level.
  private buildRequest(
    text: string,
    speed: number | undefined,
  ): { url: URL; headers: Record<string, string>; body: string } {
    const { route, apiKey, voiceId, model, baseUrl } = this.config;
    const base = baseUrl.endsWith("/") ? baseUrl : `${baseUrl}/`;
    if (route === "openrouter") {
      return {
        url: new URL("audio/speech", base),
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          model,
          input: text,
          voice: voiceId,
          response_format: "pcm",
          ...(speed !== undefined ? { speed } : {}),
        }),
      };
    }
    const url = new URL(`/v1/text-to-speech/${encodeURIComponent(voiceId)}/stream`, base);
    url.searchParams.set("output_format", DIRECT_OUTPUT_FORMAT);
    return {
      url,
      headers: { "xi-api-key": apiKey, "content-type": "application/json" },
      body: JSON.stringify({
        text,
        model_id: model,
        ...(speed !== undefined ? { voice_settings: { speed } } : {}),
      }),
    };
  }

  private async requestAudio(text: string, speed: number | undefined): Promise<Buffer> {
    const request = this.buildRequest(text, speed);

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
      const response = await this.fetchImpl(request.url, {
        method: "POST",
        headers: request.headers,
        body: request.body,
        signal: controller.signal,
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new ElevenLabsRequestError(
          `${this.source} returned HTTP ${response.status}`,
          response.status,
        );
      }
      if (!response.body) {
        throw new ElevenLabsRequestError(`${this.source} returned no audio`);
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
        throw new ElevenLabsRequestError(`${this.source} returned empty audio`);
      }
      return whole;
    } catch (error) {
      if (error instanceof ElevenLabsRequestError) throw error;
      throw new ElevenLabsRequestError(
        timedOut
          ? `${this.source} timed out after ${timeoutMs} ms`
          : `${this.source} request failed: ${error instanceof Error ? error.message : String(error)}`,
        undefined,
        { cause: error },
      );
    } finally {
      clearTimeout(timer);
    }
  }
}
