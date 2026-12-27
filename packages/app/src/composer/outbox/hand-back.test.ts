import { array, assert, constantFrom, property } from "fast-check";
import { expect, it } from "vitest";
import { readBoxContent, splitReturned } from "./hand-back";
import type { OutboxEntry } from "./model";

const entry = (text: string, index: number): OutboxEntry => ({
  id: String(index),
  serverId: "host",
  agentId: "agent",
  text,
  spoken: false,
  attachments: [],
  attachmentSubmitFormat: "forge",
  activeTurnBehavior: null,
  uploads: [],
  sendStarted: false,
  since: null,
  createdAt: index,
  failure: "",
});

const COMMANDS = ["/compact", "/", "  /review the diff", "/plugin:run\nwords"];
const WORDS = [
  "fix the test",
  "/home/me/file is empty",
  "a /compact inside",
  "/ alone",
  "and / or",
];
const content = (text: string) => readBoxContent(text, false);

it("tells a command from words and from a path", () => {
  expect(COMMANDS.map(content)).toEqual(COMMANDS.map(() => "command"));
  expect(WORDS.map(content)).toEqual(WORDS.map(() => "words"));
  expect([content(" \n"), readBoxContent("", true)]).toEqual(["nothing", "words"]);
});

it("rule: all come back in order, and a command always stands alone in the box", () => {
  const text = constantFrom(...COMMANDS, ...WORDS);
  assert(
    property(
      array(text, { maxLength: 6 }),
      constantFrom("", ...COMMANDS, ...WORDS),
      (texts, box) => {
        let left = texts.map(entry);
        let held = box === "" ? [] : [box];
        const back: string[] = [];
        for (let round = 0; left.length > 0; round += 1) {
          expect(round).toBeLessThanOrEqual(texts.length);
          const split = splitReturned(left, content(held.join("\n\n")));
          const ready = split.ready.map((one) => one.text);
          held.unshift(...ready);
          if (held.some((shown) => COMMANDS.includes(shown))) expect(held).toHaveLength(1);
          back.push(...ready);
          left = left.filter((one) => !split.ready.includes(one));
          expect(split.held).toBe(left[0] ?? null);
          // He sends what the box holds.
          held = [];
        }
        expect(back).toEqual(texts);
      },
    ),
  );
});

it("answers never wait for the box: they are back on their cards", () => {
  const answers = { ...entry("Q1 yes", 1), questionIds: ["Q1"] };
  expect(splitReturned([entry("/compact", 0), answers], "words")).toEqual({
    ready: [answers],
    held: entry("/compact", 0),
  });
});
