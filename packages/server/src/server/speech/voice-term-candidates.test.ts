import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import pino from "pino";
import { beforeEach, describe, expect, test } from "vitest";

import { createTempDir } from "../../test-utils/temp-dir.js";
import type { VoiceTraceRecord } from "../session/voice/voice-trace.js";
import { findDictationEdits, VoiceTermsService } from "./voice-term-candidates.js";
import { VoiceTermsStore } from "./voice-terms.js";

describe("findDictationEdits", () => {
  const runs = (heard: string, sent: string) => {
    const diff = findDictationEdits(heard, sent);
    if (diff.rewrite) throw new Error("read as a rewrite");
    return diff.runs.map((run) => [run.heard, run.sent]);
  };

  test("a swap keeps up to six words of the sent message on each side", () => {
    expect(
      findDictationEdits(
        "one two three four five six seven walt eight nine",
        "one two three four five six seven Quốc eight nine",
      ),
    ).toEqual({
      rewrite: false,
      runs: [
        {
          heard: "walt",
          sent: "Quốc",
          before: "two three four five six seven",
          after: "eight nine",
        },
      ],
    });
  });

  test.each([
    ["a common word", "open a file now", "open the file now", [["a", "the"]]],
    [
      "a long swap",
      "a b c d e one two three four f",
      "a b c d e 1234 f",
      [["one two three four", "1234"]],
    ],
    ["removed words", "please do not ship it", "please ship it", [["do not", ""]]],
    ["words added inside", "ship it on Friday", "ship it all on Friday", [["", "all"]]],
    [
      "two words added inside",
      "ship it on Friday",
      "ship it first thing on Friday",
      [["", "first thing"]],
    ],
    [
      "five words added inside",
      "ship it on Friday",
      "ship it again once more before lunch on Friday",
      [["", "again once more before lunch"]],
    ],
    ["a word removed at the end", "send it to walt now", "send it to walt", [["now", ""]]],
    [
      "a tail typed after a swap",
      "send it to peppy",
      "send it to Pepetools today",
      [["peppy", "Pepetools"]],
    ],
    [
      "text typed before a swap",
      "peppy is down again",
      "look, Pepetools is down again",
      [["peppy", "Pepetools"]],
    ],
    ["a split word at the end", "open Pepetools", "open pepe tools", [["Pepetools", "pepe tools"]]],
  ])("%s", (_name, heard, sent, expected) => {
    expect(runs(heard, sent)).toEqual(expected);
  });

  test.each([
    [
      "six words added inside",
      "tell him the plan is ready",
      "tell him yes second one works better thanks the plan is ready",
    ],
    [
      "six words removed",
      "tell him yes second one works better thanks the plan is ready",
      "tell him the plan is ready",
    ],
    ["text typed after it", "send it to walt", "send it to walt and Quốc"],
    ["text typed before it", "send it to walt", "hi there, send it to walt"],
    ["only punctuation and case", "hello paseo, run it", "Hello Paseo run it."],
  ])("nothing for %s", (_name, heard, sent) => {
    expect(runs(heard, sent)).toEqual([]);
  });

  test("less than half of the dictated words kept is a rewrite", () => {
    expect(
      findDictationEdits("can you check the build", "Maddisons wants the release tonight"),
    ).toEqual({ rewrite: true, heardWords: 5, keptWords: 1 });
  });
});

describe("VoiceTermsService dictation edits", () => {
  let home: string;
  let editsDir: string;
  let repo: string;
  let now: number;
  let traceOn: boolean;
  let traced: VoiceTraceRecord[];
  let service: VoiceTermsService;

  const lines = () =>
    readFile(path.join(editsDir, "2026-12-31.jsonl"), "utf8").then(
      (text) =>
        text
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line) as Record<string, unknown>),
      () => [],
    );
  const dictate = (text: string, cleaned = false) =>
    service.noteDictation("agent-1", { text, model: "scribe_v3", cleaned });
  const send = (text: string) => service.noteSent("agent-1", text, async () => repo);

  beforeEach(async () => {
    home = await createTempDir("voice-edits-");
    editsDir = path.join(home, "voice-edits");
    repo = path.join(home, "repo");
    await mkdir(path.join(repo, ".git"), { recursive: true });
    await mkdir(path.join(repo, ".agents"), { recursive: true });
    await writeFile(path.join(repo, ".agents", "voice-terms.txt"), "!Jarvis\n");
    now = new Date(2026, 11, 31, 10).getTime();
    traceOn = true;
    traced = [];
    const logger = pino({ level: "silent" });
    service = new VoiceTermsService({
      store: new VoiceTermsStore({ settings: () => undefined, logger, homeDir: home }),
      editsDir,
      trace: {
        append: (record) => traced.push(record),
        audioEnabled: () => traceOn,
        saveTurnAudio: () => null,
      },
      logger,
      now: () => now,
    });
  });

  test("a send whose only change is a long added run writes no line", async () => {
    dictate("tell him the plan is ready");
    await send("tell him yes second one works better thanks the plan is ready");

    await expect(readdir(editsDir)).rejects.toMatchObject({ code: "ENOENT" });
    expect(traced).toEqual([]);
  });

  test("several dictations are compared as one, and only the changes are written", async () => {
    dictate("please send the plan to walt");
    now += 8 * 60_000;
    dictate("and tell him it is urgent", true);
    now += 8 * 60_000;
    await send("please send the plan to Quốc and tell him it is very urgent");
    await send("please send the plan to Quốc and tell him it is very urgent");

    expect(await lines()).toEqual([
      {
        at: new Date(now).toISOString(),
        agentId: "agent-1",
        cwd: repo,
        project: repo,
        model: "scribe_v3",
        cleaned: true,
        runs: [
          {
            heard: "walt",
            sent: "Quốc",
            before: "please send the plan to",
            after: "and tell him it is very",
          },
          { heard: "", sent: "very", before: "Quốc and tell him it is", after: "urgent" },
        ],
      },
    ]);
    expect(traced).toEqual([expect.objectContaining({ event: "terms.edit", runs: 2 })]);
    expect(JSON.stringify(traced)).not.toContain("Quốc");
  });

  test("a rewrite is counted, without its words", async () => {
    dictate("can you check the build");
    await send("Maddisons wants the release tonight");

    expect(await lines()).toEqual([
      {
        at: new Date(now).toISOString(),
        agentId: "agent-1",
        cwd: repo,
        project: repo,
        model: "scribe_v3",
        cleaned: false,
        rewrite: true,
        heardWords: 5,
        keptWords: 1,
      },
    ]);
    expect(traced).toEqual([]);
  });

  test("a blocked word is left out", async () => {
    dictate("say hello to travis");
    await send("say hello to Jarvis");
    expect(await lines()).toEqual([]);

    dictate("say hello to travis and walt today");
    await send("say hello to Jarvis and Quốc today");
    expect(await lines()).toEqual([
      expect.objectContaining({ runs: [expect.objectContaining({ sent: "Quốc" })] }),
    ]);
  });

  test("nothing for a late send, another chat or an old unsent dictation", async () => {
    dictate("say hello to walt");
    await service.noteSent("agent-2", "say hello to Quốc", async () => repo);
    now += 11 * 60_000;
    await send("say hello to Quốc");
    expect(await lines()).toEqual([]);

    dictate("this one was thrown away");
    now += 11 * 60_000;
    dictate("say hello to walt");
    await send("say hello to Quốc");
    expect(await lines()).toEqual([
      expect.objectContaining({ runs: [expect.objectContaining({ heard: "walt" })] }),
    ]);
  });

  test("the voice trace switch off writes nothing", async () => {
    traceOn = false;
    dictate("say hello to walt");
    await send("say hello to Quốc");

    await expect(readdir(editsDir)).rejects.toMatchObject({ code: "ENOENT" });
    expect(traced).toEqual([]);
  });

  test("a write deletes the day files past 14 days", async () => {
    await mkdir(editsDir, { recursive: true });
    for (const name of ["2026-12-17.jsonl", "2026-12-18.jsonl", "notes.txt"]) {
      await writeFile(path.join(editsDir, name), "");
    }
    dictate("say hello to walt");
    await send("say hello to Quốc");

    expect((await readdir(editsDir)).toSorted()).toEqual([
      "2026-12-18.jsonl",
      "2026-12-31.jsonl",
      "notes.txt",
    ]);
  });
});
