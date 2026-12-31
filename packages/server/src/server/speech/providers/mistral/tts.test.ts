import pino from "pino";
import { once } from "node:events";
import { Readable } from "node:stream";
import { describe, expect, test, vi } from "vitest";
import { CloudWithLocalFallbackTts } from "../cloud/fallback-tts.js";
import type { MistralTtsConfig } from "./tts-config.js";
import { MistralTTS } from "./tts.js";

const CONFIG: MistralTtsConfig = {
  apiKey: "mi-test",
  voiceId: "voice_485",
  model: "voxtral-mini-tts-3-1",
  baseUrl: "https://mistral.example.com/v1/",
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

// As Mistral streams it: the header is written before the length is known.
function streamedWav(pcm: Buffer): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(0xffffffff, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(24_000, 24);
  header.writeUInt32LE(48_000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(0xffffffff, 40);
  return Buffer.concat([header, pcm]);
}

/** The server-sent events for `wav` in two deltas, cut into network reads of 100 bytes. */
function speechResponse(wav: Buffer, options: { done?: boolean } = {}): Response {
  const events = [wav.subarray(0, 1000), wav.subarray(1000)].map((part) => ({
    type: "speech.audio.delta",
    audio_data: part.toString("base64"),
  }));
  const all = options.done === false ? events : [...events, { type: "speech.audio.done" }];
  const body = Buffer.from(
    all.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
  );
  return new Response(
    new ReadableStream({
      start(controller) {
        for (let at = 0; at < body.length; at += 100) {
          controller.enqueue(new Uint8Array(body.subarray(at, at + 100)));
        }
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

function voxtral(respond: () => Response) {
  const fetchMock = vi.fn(async (_url: URL, _init: RequestInit) => respond());
  const tts = new MistralTTS(CONFIG, logger, { fetch: fetchMock as unknown as typeof fetch });
  return { tts, fetchMock };
}

describe("MistralTTS", () => {
  test.each([
    ["English", "The tests pass."],
    ["Vietnamese", "Tôi đã sửa xong lỗi đăng nhập."],
  ])(
    "asks for %s speech as a streamed WAV in the chosen voice, naming no language",
    async (_l, text) => {
      const pcm = tone(0.2);
      const { tts, fetchMock } = voxtral(() => speechResponse(streamedWav(pcm)));

      const result = await tts.synthesizeSpeech(text);

      const [url, init] = fetchMock.mock.calls[0]!;
      expect(url.toString()).toBe("https://mistral.example.com/v1/audio/speech");
      expect(init.headers).toMatchObject({ authorization: "Bearer mi-test" });
      expect(JSON.parse(init.body as string)).toEqual({
        model: "voxtral-mini-tts-3-1",
        input: text,
        voice_id: "voice_485",
        response_format: "wav",
        stream: true,
      });
      expect(result.format).toBe("pcm;rate=24000");
      expect((await read(result.stream)).equals(pcm)).toBe(true);
    },
  );

  test("speeds the audio up itself, since Voxtral takes no speed", async () => {
    const { tts } = voxtral(() => speechResponse(streamedWav(tone(1.5))));

    const result = await tts.synthesizeSpeech("a", { speed: 1.5 });

    const seconds = (await read(result.stream)).length / 48_000;
    expect(seconds).toBeGreaterThan(0.95);
    expect(seconds).toBeLessThan(1.05);
  });

  test.each([
    ["an HTTP error", () => new Response("no", { status: 401 }), "Mistral returned HTTP 401"],
    [
      "a stream that stops before the end",
      () => speechResponse(streamedWav(tone(0.2)), { done: false }),
      "Mistral ended the audio early",
    ],
  ])("behind the fallback, %s gives the sentence to the local voice", async (_n, respond, why) => {
    const { tts } = voxtral(respond);
    const local = {
      id: "fake",
      synthesizeSpeech: vi.fn(async () => ({ stream: Readable.from([]), format: "local" })),
    };

    const result = await new CloudWithLocalFallbackTts(tts, local, logger).synthesizeSpeech("One.");

    expect(result).toMatchObject({ format: "local", fallbackReason: why });
  });

  test("gives up on audio that does not start in time", async () => {
    const tts = new MistralTTS(CONFIG, logger, {
      firstAudioTimeoutMs: 20,
      fetch: (async (_url: URL, init: RequestInit) => {
        await once(init.signal!, "abort");
        throw new Error("aborted");
      }) as unknown as typeof fetch,
    });

    await expect(tts.synthesizeSpeech("One.")).rejects.toThrow("Mistral timed out after 20 ms");
  });
});
