import assert from "node:assert/strict";
import { it } from "node:test";
import { chooseOpen, type Candidate } from "./open-place";

const card = (id: string, over: Partial<Candidate> = {}): Candidate => ({ key: id, id, quiet: false, folded: undefined, typed: false, ...over });
const open = (cards: Candidate[], last?: string) => chooseOpen(cards, last)?.key ?? null;

it("an older card that starts to ask does not replace the one he reads", () => {
  assert.equal(open([card("S1", { quiet: true }), card("S2")]), "S2");
  assert.equal(open([card("S1", { key: "S1 holding" }), card("S2")], "S2"), "S2");
  // The same card keeps its place when it fails.
  assert.equal(open([card("S1", { key: "S1 holding" }), card("S2", { key: "S2 failed 5" })], "S2"), "S2 failed 5");
});

it("the oldest is next once the open one is folded, quiet or gone", () => {
  const first = card("S1", { key: "S1 holding" });
  assert.equal(open([first, card("S2", { folded: true })], "S2"), "S1 holding");
  assert.equal(open([first, card("S2", { quiet: true })], "S2"), "S1 holding");
  assert.equal(open([first], "S2"), "S1 holding");
  assert.equal(open([card("S2", { quiet: true })], "S2"), null);
});

it("his own pick comes first, then the card he types in", () => {
  const cards = [card("S1"), card("S2", { typed: true }), card("S3", { folded: false, quiet: true })];
  assert.equal(open(cards, "S1"), "S3");
  assert.equal(open(cards.slice(0, 2), "S1"), "S2");
});
