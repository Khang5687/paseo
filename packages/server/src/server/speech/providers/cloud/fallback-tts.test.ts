import { Readable } from "node:stream";
import { describe, expect, test, vi } from "vitest";
import type pino from "pino";
import type { TextToSpeechProvider } from "../../speech-provider.js";
import { CLOUD_TTS_RETRY_AFTER_MS, CloudWithLocalFallbackTts } from "./fallback-tts.js";
import { ElevenLabsRequestError } from "../elevenlabs/tts.js";

function voice(name: string) {
  return {
    id: "fake",
    synthesizeSpeech: vi.fn(async (text: string) => ({
      stream: Readable.from([Buffer.from(`${name}:${text}`)]),
      format: name,
    })),
  } satisfies TextToSpeechProvider;
}

function setup() {
  const cloud = voice("cloud");
  const local = voice("local");
  const logger = { warn: vi.fn(), info: vi.fn() };
  let clock = 1_000;
  const tts = new CloudWithLocalFallbackTts(
    cloud,
    local,
    logger as unknown as pino.Logger,
    () => clock,
  );
  return {
    cloud,
    local,
    logger,
    tts,
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

const failures: [string, Error][] = [
  ["401", new ElevenLabsRequestError("HTTP 401", 401)],
  ["429", new ElevenLabsRequestError("HTTP 429", 429)],
  ["500", new ElevenLabsRequestError("HTTP 500", 500)],
  ["timeout", new ElevenLabsRequestError("timed out")],
  ["no network", new TypeError("fetch failed")],
];

describe("CloudWithLocalFallbackTts", () => {
  test("speaks with the cloud voice while it works", async () => {
    const { tts, cloud, local } = setup();

    const result = await tts.synthesizeSpeech("One.", { speed: 1.2 });

    expect(result.format).toBe("cloud");
    expect(cloud.synthesizeSpeech).toHaveBeenCalledWith("One.", { speed: 1.2 });
    expect(local.synthesizeSpeech).not.toHaveBeenCalled();
  });

  test.each(failures)(
    "on %s that sentence and the rest of the turn use the local voice, with no error",
    async (_name, error) => {
      const { tts, cloud, local, logger } = setup();
      cloud.synthesizeSpeech.mockRejectedValueOnce(error);

      const first = await tts.synthesizeSpeech("One.");
      const second = await tts.synthesizeSpeech("Two.");
      const third = await tts.synthesizeSpeech("Three.");

      expect([first.format, second.format, third.format]).toEqual(["local", "local", "local"]);
      expect(cloud.synthesizeSpeech).toHaveBeenCalledTimes(1);
      expect(local.synthesizeSpeech).toHaveBeenCalledTimes(3);
      expect(logger.warn).toHaveBeenCalledTimes(1);
    },
  );

  test("tries the cloud voice again once it has rested, then keeps using it", async () => {
    const { tts, cloud, advance, logger } = setup();
    cloud.synthesizeSpeech.mockRejectedValueOnce(new ElevenLabsRequestError("HTTP 503", 503));

    await tts.synthesizeSpeech("One.");
    advance(CLOUD_TTS_RETRY_AFTER_MS - 1);
    expect((await tts.synthesizeSpeech("Two.")).format).toBe("local");
    advance(1);
    expect((await tts.synthesizeSpeech("Three.")).format).toBe("cloud");
    expect((await tts.synthesizeSpeech("Four.")).format).toBe("cloud");
    expect(logger.info).toHaveBeenCalledTimes(1);
  });

  test("logs a streak once: a retry that fails again stays quiet, a new streak logs again", async () => {
    const { tts, cloud, advance, logger } = setup();
    cloud.synthesizeSpeech
      .mockRejectedValueOnce(new Error("down"))
      .mockRejectedValueOnce(new Error("still down"));

    await tts.synthesizeSpeech("One.");
    advance(CLOUD_TTS_RETRY_AFTER_MS);
    await tts.synthesizeSpeech("Two.");
    expect(logger.warn).toHaveBeenCalledTimes(1);

    advance(CLOUD_TTS_RETRY_AFTER_MS);
    await tts.synthesizeSpeech("Three.");
    cloud.synthesizeSpeech.mockRejectedValueOnce(new Error("down again"));
    await tts.synthesizeSpeech("Four.");
    expect(logger.warn).toHaveBeenCalledTimes(2);
  });

  test("reports the voice the next sentence would use, so cached clips can be made again", async () => {
    const { tts, cloud, advance } = setup();
    expect(tts.activeVoice()).toBe("cloud");

    cloud.synthesizeSpeech.mockRejectedValueOnce(new Error("down"));
    await tts.synthesizeSpeech("One.");
    expect(tts.activeVoice()).toBe("local");

    advance(CLOUD_TTS_RETRY_AFTER_MS);
    expect(tts.activeVoice()).toBe("cloud");
  });

  test("an error from the local voice is not hidden", async () => {
    const { tts, cloud, local } = setup();
    cloud.synthesizeSpeech.mockRejectedValueOnce(new Error("down"));
    local.synthesizeSpeech.mockRejectedValueOnce(new Error("model missing"));

    await expect(tts.synthesizeSpeech("One.")).rejects.toThrow("model missing");
  });
});
