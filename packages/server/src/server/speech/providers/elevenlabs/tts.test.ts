import pino from "pino";
import { Readable } from "node:stream";
import { describe, expect, test, vi } from "vitest";
import type { ElevenLabsTtsConfig } from "./config.js";
import { CLOUD_TTS_RETRY_AFTER_MS, CloudWithLocalFallbackTts } from "../cloud/fallback-tts.js";
import { ElevenLabsRequestError, ElevenLabsTTS } from "./tts.js";

const CONFIG: ElevenLabsTtsConfig = {
  route: "direct",
  apiKey: "xi-test",
  voiceId: "voice/1",
  model: "eleven_flash_v2_5",
  baseUrl: "https://eleven.example.com",
};
const logger = pino({ level: "silent" });

function tone(seconds: number, hz = 220): Buffer {
  const samples = Math.round(24_000 * seconds);
  const pcm = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) {
    pcm.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * hz * i) / 24_000)), i * 2);
  }
  return pcm;
}

function audioResponse(chunks: Buffer[]): Response {
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(new Uint8Array(chunk));
        controller.close();
      },
    }),
    { status: 200 },
  );
}

async function read(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const parts: Buffer[] = [];
  for await (const part of stream) parts.push(Buffer.from(part));
  return Buffer.concat(parts);
}

describe("ElevenLabsTTS", () => {
  test("posts the sentence to the stream endpoint as 24 kHz PCM with the flash model", async () => {
    const pcm = tone(0.5);
    const fetchMock = vi.fn(async (_url: URL, _init: RequestInit) => audioResponse([pcm]));
    const tts = new ElevenLabsTTS(CONFIG, logger, { fetch: fetchMock as unknown as typeof fetch });

    const result = await tts.synthesizeSpeech("Hello there.");

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url.toString()).toBe(
      "https://eleven.example.com/v1/text-to-speech/voice%2F1/stream?output_format=pcm_24000",
    );
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({ "xi-api-key": "xi-test" });
    expect(JSON.parse(init.body as string)).toEqual({
      text: "Hello there.",
      model_id: "eleven_flash_v2_5",
    });
    expect(result.format).toBe("pcm;rate=24000");
    expect((await read(result.stream)).equals(pcm)).toBe(true);
  });

  test("sends the read-back speed in voice_settings, kept inside 0.7 to 1.2", async () => {
    const fetchMock = vi.fn(async (_url: URL, _init: RequestInit) => audioResponse([tone(1)]));
    const tts = new ElevenLabsTTS(CONFIG, logger, { fetch: fetchMock as unknown as typeof fetch });

    await tts.synthesizeSpeech("a", { speed: 1.2 });
    await tts.synthesizeSpeech("a", { speed: 1.4 });
    await tts.synthesizeSpeech("a", { speed: 0.5 });

    const speeds = fetchMock.mock.calls.map(
      ([, init]) => JSON.parse(init.body as string).voice_settings.speed,
    );
    expect(speeds).toEqual([1.2, 1.2, 0.7]);
  });

  test("applies the part of the speed ElevenLabs cannot, so 1.4x still sounds 1.4x as fast", async () => {
    const tts = new ElevenLabsTTS(CONFIG, logger, {
      fetch: (async () => audioResponse([tone(2)])) as unknown as typeof fetch,
    });

    const atLimit = await read((await tts.synthesizeSpeech("a", { speed: 1.2 })).stream);
    const faster = await read((await tts.synthesizeSpeech("a", { speed: 1.4 })).stream);

    expect(atLimit.length).toBe(tone(2).length);
    expect(faster.length / atLimit.length).toBeCloseTo(1.2 / 1.4, 1);
  });

  test("leaves voice_settings out when no speed is asked for", async () => {
    const fetchMock = vi.fn(async (_url: URL, _init: RequestInit) => audioResponse([tone(0.2)]));
    const tts = new ElevenLabsTTS(CONFIG, logger, { fetch: fetchMock as unknown as typeof fetch });

    await tts.synthesizeSpeech("a");

    expect(JSON.parse(fetchMock.mock.calls[0]![1].body as string)).not.toHaveProperty(
      "voice_settings",
    );
  });

  test("drops a trailing half sample from a cut-off body", async () => {
    const pcm = tone(0.1);
    const tts = new ElevenLabsTTS(CONFIG, logger, {
      fetch: (async () =>
        audioResponse([pcm.subarray(0, 101), pcm.subarray(101)])) as unknown as typeof fetch,
    });
    const odd = Buffer.concat([pcm, Buffer.from([7])]);
    const fetchOdd = (async () => audioResponse([odd])) as unknown as typeof fetch;

    const joined = await read((await tts.synthesizeSpeech("a")).stream);
    const trimmed = await read(
      (await new ElevenLabsTTS(CONFIG, logger, { fetch: fetchOdd }).synthesizeSpeech("a")).stream,
    );

    expect(joined.equals(pcm)).toBe(true);
    expect(trimmed.equals(pcm)).toBe(true);
  });

  test.each([401, 429, 500, 503])("fails with the status on HTTP %i", async (status) => {
    const tts = new ElevenLabsTTS(CONFIG, logger, {
      fetch: (async () => new Response("no", { status })) as unknown as typeof fetch,
    });

    await expect(tts.synthesizeSpeech("a")).rejects.toMatchObject({
      name: "ElevenLabsRequestError",
      status,
    });
  });

  test("fails when the network is down", async () => {
    const tts = new ElevenLabsTTS(CONFIG, logger, {
      fetch: (async () => {
        throw new TypeError("fetch failed");
      }) as unknown as typeof fetch,
    });

    await expect(tts.synthesizeSpeech("a")).rejects.toBeInstanceOf(ElevenLabsRequestError);
  });

  test("fails when no audio arrives before the first-byte timeout", async () => {
    const hangingFetch = ((_url: URL, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal!.addEventListener("abort", () => reject(new Error("aborted")));
      })) as unknown as typeof fetch;
    const tts = new ElevenLabsTTS(CONFIG, logger, { fetch: hangingFetch, firstByteTimeoutMs: 30 });

    await expect(tts.synthesizeSpeech("a")).rejects.toThrow(/timed out/);
  });

  test("fails when headers arrive but the audio never does", async () => {
    const stalledFetch = (async (_url: URL, init: RequestInit) =>
      new Response(
        new ReadableStream({
          start(controller) {
            init.signal!.addEventListener("abort", () => controller.error(new Error("aborted")));
          },
        }),
        { status: 200 },
      )) as unknown as typeof fetch;
    const tts = new ElevenLabsTTS(CONFIG, logger, { fetch: stalledFetch, firstByteTimeoutMs: 30 });

    await expect(tts.synthesizeSpeech("a")).rejects.toThrow(/timed out/);
  });

  test("rejects an empty body", async () => {
    const tts = new ElevenLabsTTS(CONFIG, logger, {
      fetch: (async () => audioResponse([])) as unknown as typeof fetch,
    });

    await expect(tts.synthesizeSpeech("a")).rejects.toThrow(/empty audio/);
  });
});

const OPENROUTER_CONFIG: ElevenLabsTtsConfig = {
  route: "openrouter",
  apiKey: "or-test",
  voiceId: "sarah",
  model: "elevenlabs/eleven-flash-v2.5",
  baseUrl: "https://openrouter.example.com/api/v1",
};

describe("ElevenLabsTTS through OpenRouter", () => {
  test("posts the sentence to audio/speech with the model, the voice name and pcm", async () => {
    const pcm = tone(0.5);
    const fetchMock = vi.fn(async (_url: URL, _init: RequestInit) => audioResponse([pcm]));
    const tts = new ElevenLabsTTS(OPENROUTER_CONFIG, logger, {
      fetch: fetchMock as unknown as typeof fetch,
    });

    const result = await tts.synthesizeSpeech("Xin chào.");

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url.toString()).toBe("https://openrouter.example.com/api/v1/audio/speech");
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({ authorization: "Bearer or-test" });
    expect(init.headers).not.toHaveProperty("xi-api-key");
    expect(JSON.parse(init.body as string)).toEqual({
      model: "elevenlabs/eleven-flash-v2.5",
      input: "Xin chào.",
      voice: "sarah",
      response_format: "pcm",
    });
    expect(result.format).toBe("pcm;rate=24000");
    expect((await read(result.stream)).equals(pcm)).toBe(true);
  });

  test("sends speed at the top level, kept inside 0.7 to 1.2, and stretches the rest", async () => {
    const fetchMock = vi.fn(async (_url: URL, _init: RequestInit) => audioResponse([tone(2)]));
    const tts = new ElevenLabsTTS(OPENROUTER_CONFIG, logger, {
      fetch: fetchMock as unknown as typeof fetch,
    });

    const atLimit = await read((await tts.synthesizeSpeech("a", { speed: 1.2 })).stream);
    const faster = await read((await tts.synthesizeSpeech("a", { speed: 1.4 })).stream);
    await tts.synthesizeSpeech("a", { speed: 0.5 });
    await tts.synthesizeSpeech("a");

    const bodies = fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body as string));
    expect(bodies.map((body) => body.speed)).toEqual([1.2, 1.2, 0.7, undefined]);
    expect(bodies[0]).not.toHaveProperty("voice_settings");
    expect(faster.length / atLimit.length).toBeCloseTo(1.2 / 1.4, 1);
  });

  test.each([401, 429, 500, 503])("fails with the status on HTTP %i", async (status) => {
    const tts = new ElevenLabsTTS(OPENROUTER_CONFIG, logger, {
      fetch: (async () => new Response("no", { status })) as unknown as typeof fetch,
    });

    await expect(tts.synthesizeSpeech("a")).rejects.toMatchObject({
      name: "ElevenLabsRequestError",
      status,
      message: `OpenRouter returned HTTP ${status}`,
    });
  });

  test("fails when no audio arrives before the first-byte timeout", async () => {
    const hangingFetch = ((_url: URL, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal!.addEventListener("abort", () => reject(new Error("aborted")));
      })) as unknown as typeof fetch;
    const tts = new ElevenLabsTTS(OPENROUTER_CONFIG, logger, {
      fetch: hangingFetch,
      firstByteTimeoutMs: 30,
    });

    await expect(tts.synthesizeSpeech("a")).rejects.toThrow(/OpenRouter timed out/);
  });

  test.each([
    ["401", () => new Response("no", { status: 401 })],
    ["429", () => new Response("no", { status: 429 })],
    ["500", () => new Response("no", { status: 500 })],
  ])(
    "behind the fallback, an HTTP %s speaks that sentence and the next with the local voice, then retries",
    async (_name, failure) => {
      const pcm = tone(0.1);
      let working = false;
      const fetchMock = vi.fn(async () => (working ? audioResponse([pcm]) : failure()));
      let clock = 0;
      const local = {
        id: "fake",
        synthesizeSpeech: vi.fn(async () => ({ stream: Readable.from([]), format: "local" })),
      };
      const tts = new CloudWithLocalFallbackTts(
        new ElevenLabsTTS(OPENROUTER_CONFIG, logger, {
          fetch: fetchMock as unknown as typeof fetch,
        }),
        local,
        logger,
        () => clock,
      );

      expect((await tts.synthesizeSpeech("One.")).format).toBe("local");
      expect((await tts.synthesizeSpeech("Two.")).format).toBe("local");
      expect(fetchMock).toHaveBeenCalledTimes(1);

      working = true;
      clock += CLOUD_TTS_RETRY_AFTER_MS;
      expect((await tts.synthesizeSpeech("Three.")).format).toBe("pcm;rate=24000");
      expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );
});
