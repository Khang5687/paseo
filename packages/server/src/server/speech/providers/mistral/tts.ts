import type pino from "pino";
import { Readable } from "node:stream";

import { parsePcm16MonoWav } from "../../audio.js";
import type {
  SpeechStreamResult,
  SpeechSynthesisOptions,
  TextToSpeechProvider,
} from "../../speech-provider.js";
import { timeStretchPcm16 } from "../cloud/time-stretch.js";
import type { MistralTtsConfig } from "./tts-config.js";

// From the Omen the first audio came after 0.8 s (1 s at worst) and a 190-character sentence was
// whole in under 2 s. Past three times that, the local voice is the faster one.
const FIRST_AUDIO_TIMEOUT_MS = 3000;
const STALL_TIMEOUT_MS = 3000;
const STRETCH_EPSILON = 0.01;

export class MistralTtsError extends Error {
  constructor(
    message: string,
    readonly status?: number,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "MistralTtsError";
  }
}

export interface MistralTtsOptions {
  fetch?: typeof fetch;
  firstAudioTimeoutMs?: number;
  stallTimeoutMs?: number;
}

/**
 * Speaks with Voxtral over `audio/speech` with `stream: true`, which delivers the whole sentence
 * sooner than a request without it. No `language` is sent: Voxtral reads it off the text, and
 * forcing one did not make Vietnamese come out better (docs/voice-readback.md).
 */
export class MistralTTS implements TextToSpeechProvider {
  readonly id = "mistral" as const;
  private readonly logger: pino.Logger;
  private readonly fetchImpl: typeof fetch;
  private readonly firstAudioTimeoutMs: number;
  private readonly stallTimeoutMs: number;

  constructor(
    private readonly config: MistralTtsConfig,
    parentLogger: pino.Logger,
    options: MistralTtsOptions = {},
  ) {
    this.logger = parentLogger.child({ module: "agent", provider: "mistral", component: "tts" });
    this.fetchImpl = options.fetch ?? fetch;
    this.firstAudioTimeoutMs = options.firstAudioTimeoutMs ?? FIRST_AUDIO_TIMEOUT_MS;
    this.stallTimeoutMs = options.stallTimeoutMs ?? STALL_TIMEOUT_MS;
    this.logger.info(
      { voice: config.voiceId, model: config.model },
      "TTS (Mistral Voxtral) initialized",
    );
  }

  public async synthesizeSpeech(
    text: string,
    options?: SpeechSynthesisOptions,
  ): Promise<SpeechStreamResult> {
    if (!text || text.trim().length === 0) {
      throw new Error("Cannot synthesize empty text");
    }
    const startedAt = Date.now();
    const { sampleRate, pcm16 } = decodeStreamedWav(await this.requestAudio(text));
    // Voxtral has no speed setting, so all of it is applied to the audio here.
    const speed = options?.speed ?? 1;
    const output =
      Math.abs(speed - 1) > STRETCH_EPSILON ? timeStretchPcm16(pcm16, sampleRate, speed) : pcm16;
    this.logger.debug({ duration: Date.now() - startedAt, bytes: output.length }, "Speech ready");
    // The whole sentence is read before returning, as for the other cloud voice: prefetched speech
    // waits through the sentence before it, and a half-read body cannot fall back to local.
    return { stream: Readable.from([output]), format: `pcm;rate=${sampleRate}` };
  }

  /** The WAV file the `speech.audio.delta` events add up to. */
  private async requestAudio(text: string): Promise<Buffer> {
    const controller = new AbortController();
    let timeoutMs = this.firstAudioTimeoutMs;
    let timedOut = false;
    let timer: NodeJS.Timeout | undefined;
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs);
    };

    try {
      arm();
      const response = await this.fetchImpl(new URL("audio/speech", this.config.baseUrl), {
        method: "POST",
        headers: {
          authorization: `Bearer ${this.config.apiKey}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: this.config.model,
          input: text,
          voice_id: this.config.voiceId,
          // WAV names its sample format; Mistral's bare `pcm` is 32-bit float.
          response_format: "wav",
          stream: true,
        }),
        signal: controller.signal,
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new MistralTtsError(`Mistral returned HTTP ${response.status}`, response.status);
      }
      if (!response.body) throw new MistralTtsError("Mistral returned no audio");

      const chunks: Buffer[] = [];
      const decoder = new TextDecoder();
      const reader = response.body.getReader();
      let pending = "";
      let complete = false;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const lines = (pending + decoder.decode(value, { stream: true })).split("\n");
        pending = lines.pop() ?? "";
        for (const line of lines) {
          if (!line.startsWith("data:")) continue;
          const event = JSON.parse(line.slice("data:".length)) as {
            type?: string;
            audio_data?: string;
          };
          if (event.type === "speech.audio.done") complete = true;
          if (!event.audio_data) continue;
          chunks.push(Buffer.from(event.audio_data, "base64"));
          timeoutMs = this.stallTimeoutMs;
          arm();
        }
      }
      // A stream cut short would be half a sentence; the local voice says all of it instead.
      if (!complete) throw new MistralTtsError("Mistral ended the audio early");
      return Buffer.concat(chunks);
    } catch (error) {
      if (error instanceof MistralTtsError) throw error;
      throw new MistralTtsError(
        timedOut
          ? `Mistral timed out after ${timeoutMs} ms`
          : `Mistral request failed: ${error instanceof Error ? error.message : String(error)}`,
        undefined,
        { cause: error },
      );
    } finally {
      clearTimeout(timer);
    }
  }
}

/** A streamed WAV is written before its length is known, so its header claims 4 GB of samples. */
function decodeStreamedWav(wav: Buffer): { sampleRate: number; pcm16: Buffer } {
  const data = wav.indexOf("data", 12, "ascii");
  if (data >= 0 && data + 8 <= wav.length) {
    wav.writeUInt32LE((wav.length - data - 8) & ~1, data + 4);
  }
  const decoded = parsePcm16MonoWav(wav);
  if (decoded.pcm16.length === 0) throw new MistralTtsError("Mistral returned empty audio");
  return decoded;
}
