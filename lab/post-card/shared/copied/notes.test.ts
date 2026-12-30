import assert from "node:assert/strict";
import { test } from "node:test";
import { notesIn, noteWords } from "./notes";

const AGENT = "Hi Jordan, the crates left.";
const words = (text: string, agentText: string | null = AGENT, blanks: string[] = []) => notesIn({ text, agentText }, blanks).map(noteWords);

test("a note is of any length, over lines too, and there can be several", () => {
  const long = "say that the second truck comes on Friday, and ask whether the gate is open before seven";
  assert.deepEqual(words(`Hi {${long}} Jordan, {two\nlines} bye`), [long, "two\nlines"]);
  assert.deepEqual(words("Hi {} Jordan"), [""]);
  const [note] = notesIn({ text: "Hi {shorter} bye", agentText: AGENT });
  assert.deepEqual(note, { start: 3, end: 12, text: "{shorter}" });
});

test("one that he did not close, or closed with another sign, ends with its line", () => {
  assert.deepEqual(words("I'll send it {or not)\nHow many pieces?"), ["or not)"]);
  assert.deepEqual(words("I'll send it {or not"), ["or not"]);
  // The brace of the one under it is not its end.
  assert.deepEqual(words("Hi {one\nand {two}"), ["one", "two"]);
});

test("a blank of the job is no note, also inside one", () => {
  const agent = "Total {total}.";
  assert.deepEqual(words("In all {total}!", agent, ["total"]), []);
  assert.deepEqual(words("In all {total}! {make {total} stand out} ok", agent, ["total"]), ["make {total} stand out"]);
  assert.deepEqual(words("In all {sum}", agent, ["total"]), ["sum"]);
});

test("the agent's own braces are no note until he changes them", () => {
  const agent = "Run {a: 1} and { b }";
  assert.deepEqual(words("Please run {a: 1} and { b }", agent), []);
  assert.deepEqual(words("Run {a: 1, say why} and { b }", agent), ["a: 1, say why"]);
  assert.deepEqual(words(agent, null), []);
});

test("sixty thousand open braces take no time", () => {
  const started = performance.now();
  assert.equal(words("{\n".repeat(32_000)).length, 32_000);
  assert.ok(performance.now() - started < 1000);
});
