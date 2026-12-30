import assert from "node:assert/strict";
import { test } from "node:test";
import { changedWords } from "./changed-words";

const joined = (before: string, after: string, ...kinds: string[]): string =>
  changedWords(before, after)
    .filter((piece) => kinds.includes(piece.kind))
    .map((piece) => piece.text)
    .join("");

test("what stays and what is new are exactly the new text, what stays and what is old the old one", () => {
  const cases = [
    ["Thanks! It works.", "Thanks! It works on KernelSU."],
    ["one\n\ntwo  three", "one\ntwo three\n"],
    ["", "all new"],
    ["all gone", ""],
    ["a b c d e", "e d c b a"],
    ["x ".repeat(2000), "y ".repeat(2000)],
  ] as const;
  for (const [before, after] of cases) {
    assert.equal(joined(before, after, "same", "new"), after);
    assert.equal(joined(before, after, "same", "old"), before);
  }
  assert.equal(joined("I will hide it", "I may hide it", "new"), "may");
});
