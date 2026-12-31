import { mkdir, rm, utimes, writeFile } from "node:fs/promises";
import path from "node:path";
import pino from "pino";
import { beforeEach, describe, expect, test } from "vitest";

import { createTempDir } from "../../test-utils/temp-dir.js";
import { buildChatKeyterms } from "./providers/cloud/keyterms.js";
import { limitElevenLabsKeyterms } from "./providers/elevenlabs/stt-config.js";
import {
  findMisheard,
  mergeVoiceTerms,
  NO_VOICE_TERMS,
  parseVoiceTerms,
  VoiceTermsStore,
  type VoiceTerms,
} from "./voice-terms.js";

function chat(text: string): VoiceTerms {
  return { ...NO_VOICE_TERMS, ...mergeVoiceTerms([parseVoiceTerms(text)]) };
}

describe("word file format", () => {
  test("reads pairs, bare words, blocked words and comments", () => {
    const file = parseVoiceTerms(
      [
        "# Right word: heard form, heard form",
        "",
        "Pepetools: peppy,  pepe  tools ,",
        "Maddisons   # the shop",
        "C#",
        "!Jarvis",
        "Quốc: walt\r",
      ].join("\n"),
    );

    expect(file).toEqual({
      terms: [
        { word: "Pepetools", heard: ["peppy", "pepe tools"] },
        { word: "Maddisons", heard: [] },
        { word: "C#", heard: [] },
        { word: "Quốc", heard: ["walt"] },
      ],
      blocked: ["Jarvis"],
    });
  });

  test("keeps the first file's order, joins repeats in any case and drops blocked words", () => {
    const merged = mergeVoiceTerms([
      parseVoiceTerms("Pepetools: peppy\nMaddisons\n"),
      parseVoiceTerms("Quốc: walt\npepetools: Peppy, pepe\n!maddisons\n"),
    ]);

    expect(merged.terms).toEqual([
      { word: "Pepetools", heard: ["peppy", "pepe"] },
      { word: "Quốc", heard: ["walt"] },
    ]);
    expect([...merged.blocked]).toEqual(["maddisons"]);
  });
});

describe("keyterms of a chat", () => {
  test("the send word, then the file words, then the built-in ones, without blocked words", () => {
    const terms = buildChatKeyterms(
      ["Paseo", "Jarvis", "pepetools", "over"],
      chat("Pepetools\n!jarvis\n!over\n"),
    );

    expect(terms).toEqual(["over", "Pepetools", "Paseo"]);
  });

  test("Scribe gets at most 100 terms and 1000 characters, and no term it would refuse", () => {
    const short = Array.from({ length: 150 }, (_, index) => `w${index}`);
    const long = Array.from({ length: 150 }, (_, index) => `${index}`.padStart(30, "x"));

    expect(limitElevenLabsKeyterms(short)).toHaveLength(100);
    expect(limitElevenLabsKeyterms(long)).toHaveLength(33);
    expect(
      limitElevenLabsKeyterms(["a [b]", "one two three four five six", "y".repeat(51), "ok"]),
    ).toEqual(["ok"]);
  });
});

describe("misheard pairs", () => {
  const words = chat("Quốc: walt\nPepetools: peppy, pepe tools\nPaseo: paseo\n");

  test("only pairs whose heard form is a whole word or phrase of the transcript", () => {
    expect(findMisheard("Tell WALT to open Pepe  tools.", words)).toEqual([
      { heard: "walt", word: "Quốc" },
      { heard: "pepe tools", word: "Pepetools" },
    ]);
    expect(findMisheard("the waltz is peppyish, Paseo", words)).toEqual([]);
  });
});

describe("VoiceTermsStore", () => {
  let home: string;
  let repo: string;
  let shared: string;
  let settings: { sharedFile?: string; projectFile?: string };
  let store: VoiceTermsStore;

  const words = (loaded: VoiceTerms) => loaded.terms.map((term) => term.word);

  beforeEach(async () => {
    home = await createTempDir("voice-terms-");
    repo = path.join(home, "repo");
    shared = path.join(home, "shared.txt");
    await mkdir(path.join(repo, ".git"), { recursive: true });
    await mkdir(path.join(repo, ".agents"), { recursive: true });
    await mkdir(path.join(repo, "packages", "deep"), { recursive: true });
    await writeFile(path.join(repo, ".agents", "voice-terms.txt"), "Pepetools: peppy\n");
    await writeFile(shared, "Maddisons\n");
    settings = { sharedFile: shared };
    store = new VoiceTermsStore({
      settings: () => settings,
      logger: pino({ level: "silent" }),
      homeDir: home,
    });
  });

  test("finds the repo's file from a folder inside it, project words first", async () => {
    const loaded = await store.load(path.join(repo, "packages", "deep"));

    expect(words(loaded)).toEqual(["Pepetools", "Maddisons"]);
    expect(loaded.files).toEqual([path.join(repo, ".agents", "voice-terms.txt"), shared]);
    expect(loaded.projectRoot).toBe(repo);
  });

  test("reads the shared file only with no chat, and never treats the home folder as a repo", async () => {
    await mkdir(path.join(home, ".git"));
    await mkdir(path.join(home, ".agents"));
    await writeFile(path.join(home, ".agents", "voice-terms.txt"), "Secret\n");
    await mkdir(path.join(home, "notes"));

    expect(words(await store.load(null))).toEqual(["Maddisons"]);
    expect(words(await store.load(path.join(home, "notes")))).toEqual(["Maddisons"]);
  });

  test("an edit, a deletion and another file name apply at the next load", async () => {
    const project = path.join(repo, ".agents", "voice-terms.txt");
    expect(words(await store.load(repo))).toEqual(["Pepetools", "Maddisons"]);

    await writeFile(project, "Quockatoo: peppy\n");
    await utimes(project, new Date(), new Date(Date.now() + 5000));
    expect(words(await store.load(repo))).toEqual(["Quockatoo", "Maddisons"]);

    await rm(project);
    expect(words(await store.load(repo))).toEqual(["Maddisons"]);

    await writeFile(path.join(repo, "words.txt"), "Fretz\n");
    settings = { projectFile: "words.txt" };
    expect(words(await store.load(repo))).toEqual(["Fretz"]);
  });
});
