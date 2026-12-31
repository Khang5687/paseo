import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import pino from "pino";
import { beforeEach, describe, expect, test } from "vitest";

import { createTempDir } from "../../test-utils/temp-dir.js";
import type { VoiceTraceRecord } from "../session/voice/voice-trace.js";
import { findNameSwaps, VoiceTermsService } from "./voice-term-candidates.js";
import { VoiceTermsStore } from "./voice-terms.js";

describe("findNameSwaps", () => {
  test("a name put in place of what was heard", () => {
    expect(findNameSwaps("Send it to walt today.", "Send it to Quốc today.")).toEqual([
      { heard: "walt", sent: "Quốc" },
    ]);
    expect(findNameSwaps("Open pepe tools for me", "open Pepetools for me")).toEqual([
      { heard: "pepe tools", sent: "Pepetools" },
    ]);
  });

  test.each([
    ["an everyday word", "open a file now", "open the file now"],
    ["a number", "set it to five minutes", "set it to 15 minutes"],
    ["a path", "open the settings file", "open the ~/.paseo/config.json file"],
    ["a URL", "read the docs page", "read the https://paseo.sh page"],
    ["a file name", "look at auth file", "look at auth.ts file"],
    ["only added words", "send it to walt", "send it to walt and Quốc"],
    ["a rewrite", "can you check the build", "Maddisons wants Pepetools shipped tonight"],
    [
      "more than three words",
      "tell alpha beta gamma delta to go now please thanks ok",
      "tell Quốc Maddisons Pepetools Fretz to go now please thanks ok",
    ],
    ["only punctuation and case", "hello paseo, run it", "Hello Paseo run it."],
  ])("nothing for %s", (_name, heard, sent) => {
    expect(findNameSwaps(heard, sent)).toEqual([]);
  });
});

describe("VoiceTermsService candidates", () => {
  let home: string;
  let repo: string;
  let now: number;
  let traced: VoiceTraceRecord[];
  let service: VoiceTermsService;

  const candidates = () =>
    readFile(path.join(home, "voice-terms", "candidates.jsonl"), "utf8").then(
      (text) =>
        text
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as Record<string, unknown>),
      () => [],
    );

  beforeEach(async () => {
    home = await createTempDir("voice-candidates-");
    repo = path.join(home, "repo");
    await mkdir(path.join(repo, ".git"), { recursive: true });
    await mkdir(path.join(repo, ".agents"), { recursive: true });
    await writeFile(path.join(repo, ".agents", "voice-terms.txt"), "!Jarvis\n");
    now = Date.parse("2026-12-31T10:00:00Z");
    traced = [];
    const logger = pino({ level: "silent" });
    service = new VoiceTermsService({
      store: new VoiceTermsStore({ settings: () => undefined, logger, homeDir: home }),
      paseoHome: home,
      trace: {
        append: (record) => traced.push(record),
        audioEnabled: () => false,
        saveTurnAudio: () => null,
      },
      logger,
      now: () => now,
    });
  });

  test("appends the swapped words, never the message, once per dictation", async () => {
    service.noteDictation("agent-1", "please send the secret plan to walt");
    await service.noteSent("agent-1", "please send the secret plan to Quốc", async () => repo);
    await service.noteSent("agent-1", "please send the secret plan to Quốc", async () => repo);

    expect(await candidates()).toEqual([
      {
        at: "2026-12-31T10:00:00.000Z",
        agentId: "agent-1",
        cwd: repo,
        heard: "walt",
        sent: "Quốc",
        project: repo,
      },
    ]);
    expect(traced).toEqual([
      expect.objectContaining({ event: "terms.candidate", heard: "walt", sent: "Quốc" }),
    ]);
  });

  test("notes nothing for a blocked word, a late send or another chat", async () => {
    service.noteDictation("agent-1", "say hello to travis");
    await service.noteSent("agent-1", "say hello to Jarvis", async () => repo);
    service.noteDictation("agent-1", "say hello to walt");
    await service.noteSent("agent-2", "say hello to Quốc", async () => repo);
    now += 11 * 60_000;
    await service.noteSent("agent-1", "say hello to Quốc", async () => repo);

    expect(await candidates()).toEqual([]);
    expect(traced).toEqual([]);
  });
});
