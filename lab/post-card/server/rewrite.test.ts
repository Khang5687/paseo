// A note to the agent inside a post: it never goes out, and the agent's edit goes nowhere but back to the card.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import type { DecideInput, PostCard } from "../shared/post";
import type { OwnerEdit } from "./copied/owner-edits";
import { NoticeRunner } from "./notices";
import { Posts, type NewPost } from "./posts";
import { PostStore } from "./store";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const TEXT = "Thanks! They can.";
const NOTED = "Thanks! They can. {say from which version}";
const DONE = "Thanks! They can, from 2.1 on.";
const reply: NewPost = {
  ...{ site: "xda", to: "yaros1av", where: null, page: "https://xdaforums.com/t/a.1/post-2", title: null, theirWords: "Can they?" },
  ...{ liveText: null, text: TEXT, files: [], agentId: "agent-1", notBefore: null },
};

let dir: string;
let clock: number;
let kept: OwnerEdit[];
let posts: Posts;
let id: string;
const start = () => {
  posts = new Posts(new PostStore(dir), {
    ...{ readyMs: 2 * HOUR, postingMs: HOUR, lateMs: HOUR, keepMs: 720 * HOUR, now: () => clock },
    keepEdit: (edit) => kept.push(edit),
  });
};
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "post-notes-"));
  [clock, kept] = [1_800_000_000_000, []];
  start();
  id = posts.ask(reply).id;
});
afterEach(() => {
  posts.dispose();
  rmSync(dir, { recursive: true, force: true });
});
function card(): PostCard {
  const found = posts.cards().find((c) => c.id === id);
  assert.ok(found);
  return found;
}
const tap = (action: DecideInput["action"], extra: Partial<DecideInput> = {}) => posts.decide({ id, action, seen: card().digest, ...extra });
const handIn = (text: string, round = 1) => posts.edit(id, "agent-1", text, round);
const told = () => posts.find(id)?.notice?.text ?? "";
const later = (ms: number) => {
  clock += ms;
  posts.tick();
};

test("a note goes out by no button, not at its time, and not into his clipboard", () => {
  for (const text of [NOTED, "They can {not closed)\nBye", "{}"]) {
    assert.equal(tap("post", { text }), "notes");
    assert.equal(tap("post", { text, confirm: "old" }), "notes");
    assert.equal(tap("post", { text, confirm: "again" }), "notes");
  }
  assert.deepEqual([card().state, card().text], ["waiting", TEXT]);
  id = posts.ask({ ...reply, text: "Later", notBefore: clock + HOUR }).id;
  assert.equal(tap("post", { text: "Later {warmer}" }), "notes");
  later(2 * HOUR);
  assert.equal(card().state, "waiting");
  id = posts.ask({ ...reply, site: "github", page: "https://github.com/a" }).id;
  assert.equal(tap("copied", { text: NOTED }), "notes");
  assert.equal(card().state, "waiting");
});

test("nor when he tries again after a failure", () => {
  tap("post");
  posts.take(id, "agent-1");
  posts.failed(id, "agent-1", "XDA was down", false);
  assert.equal(tap("post", { text: NOTED }), "notes");
  assert.throws(() => posts.take(id, "agent-1"), /nothing to post/);
});

test("the agent's own braces are no note, and his need a second yes, for these words only", () => {
  id = posts.ask({ ...reply, text: "Run {a}" }).id;
  assert.equal(tap("post", { text: "Do run {a}" }), null);
  tap("cancel");
  assert.equal(tap("post", { text: "Do run {b}" }), "notes");
  assert.equal(tap("post", { text: "Do run {b}", confirm: "braces" }), null);
  assert.equal(posts.take(id, "agent-1").text, "Do run {b}");
  posts.failed(id, "agent-1", "down", false);
  assert.equal(tap("post", { text: "Run {b} now" }), "notes");
  assert.equal(tap("post"), null);
});

test("his note goes to the agent, the edit comes back marked, and only a new tap posts it", () => {
  const before = card().digest;
  assert.equal(tap("change", { text: NOTED }), null);
  assert.equal(card().state, "changing");
  assert.ok(told().includes(`${NOTED}\n\nThe notes:\n1. say from which version\n`));
  assert.ok(told().includes(`agent-home post edit ${id} --text-file <file>`));
  for (const action of ["post", "copied", "change"] as const) assert.equal(tap(action, { text: "x", confirm: "braces" }), "gone", action);
  assert.throws(() => posts.revise({ id, agentId: "agent-1", text: DONE, title: null, files: null, notBefore: null }), /post edit/);
  for (const text of [NOTED, "Hi {name", " "]) assert.throws(() => handIn(text), /still holds|empty/);
  assert.throws(() => handIn("a\u200fb"), /cannot see/);
  assert.throws(() => posts.edit(id, "agent-2", DONE, 1), /another chat/);

  handIn(`${DONE}\n`);
  const shown = card();
  assert.deepEqual([shown.state, shown.rewritten, shown.text, shown.against, shown.agentText, shown.version], ["waiting", "done", DONE, NOTED, TEXT, 2]);
  assert.throws(() => handIn("again"), /does not wait for an edit/);
  assert.throws(() => posts.take(id, "agent-1"), /waits for the owner/);
  assert.equal(tap("post", { seen: before }), "changed");
  assert.equal(tap("post"), null);
  assert.equal(posts.take(id, "agent-1").text, DONE);
  posts.done(id, "agent-1", "https://xdaforums.com/t/a.1/post-3", DONE, null);
  assert.deepEqual(kept.map(({ agentText, ownText, notes }) => [agentText, ownText, notes]), [[TEXT, DONE, ["say from which version"]]]);
});

test("a second round, and an edit for the first one is refused then", () => {
  tap("change", { text: NOTED });
  handIn(DONE);
  assert.equal(tap("change", { text: `${DONE} {warmer}` }), null);
  assert.ok(told().includes(`post edit ${id} --round 2 --text-file`));
  assert.throws(() => handIn("late"), /older notes/);
  handIn(`${DONE} Cheers!`, 2);
  assert.deepEqual([card().text, posts.find(id)?.notes], [`${DONE} Cheers!`, ["say from which version", "warmer"]]);
});

test("he takes it back: his words with the note stand there, and no late text writes over them", () => {
  tap("change", { text: NOTED });
  assert.equal(tap("take-back"), null);
  assert.deepEqual([card().state, card().text], ["waiting", NOTED]);
  assert.throws(() => handIn(DONE), /does not wait for an edit/);
  assert.throws(() => posts.revise({ id, agentId: "agent-1", text: DONE, title: null, files: null, notBefore: null }), /words of his own/);
  assert.equal(tap("post"), "notes");
  assert.equal(tap("change"), null);
});

test("after 15 minutes the card is his again, over a restart too, and a late edit is refused", () => {
  tap("change", { text: NOTED });
  posts.dispose();
  start();
  later(15 * MINUTE - 1);
  assert.equal(card().state, "changing");
  later(1);
  assert.deepEqual([card().state, card().error, card().text], ["waiting", "the agent did not edit it within 15 minutes", NOTED]);
  assert.throws(() => handIn(DONE), /too late/);
});

test("nobody is in the chat any more: at once", async () => {
  tap("change", { text: NOTED });
  await new NoticeRunner(posts, { tell: async () => false }, () => clock).flush();
  assert.match(card().error ?? "", /chat that wrote it is gone/);
  assert.equal(card().text, NOTED);
});

test("a wish in words still takes its time, and nothing without a note or a wish goes to the agent", () => {
  assert.equal(tap("change", { text: "No note" }), "empty");
  tap("change", { wish: "shorter" });
  assert.throws(() => handIn(DONE), /does not wait for an edit/);
  later(HOUR);
  assert.equal(card().state, "changing");
  posts.revise({ id, agentId: "agent-1", text: "They can.", title: null, files: null, notBefore: null });
  assert.equal(card().state, "waiting");
  id = posts.ask({ ...reply, text: "Nobody", site: "github", page: "https://github.com/a", agentId: null }).id;
  assert.equal(tap("change", { text: "Nobody {warmer}" }), "no-agent");
});

test("a wish with braces in his text as well never locks the card", () => {
  assert.equal(tap("change", { text: NOTED, wish: "shorter" }), null);
  posts.revise({ id, agentId: "agent-1", text: "They can.", title: null, files: null, notBefore: null });
  assert.deepEqual([card().state, card().text], ["waiting", "They can."]);
  assert.equal(tap("post"), null);
});

test("the wish of a card from before the update, with braces in it, is answered as well", () => {
  posts.dispose();
  const path = join(dir, "posts", id, "post.json");
  const json = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  for (const field of ["asIs", "rewritten", "rounds", "notes"]) delete json[field];
  writeFileSync(path, JSON.stringify({ ...json, state: "changing", wish: "shorter", text: NOTED, agentText: TEXT }));
  start();
  posts.revise({ id, agentId: "agent-1", text: "They can.", title: null, files: null, notBefore: null });
  assert.equal(card().state, "waiting");
});

test("a note he wrote after a try that turned up later is not kept as his words", () => {
  tap("post", { text: "They can!" });
  posts.take(id, "agent-1");
  posts.failed(id, "agent-1", "down", false);
  tap("change", { text: "They can! {say which}" });
  tap("take-back");
  posts.done(id, "agent-1", "https://xdaforums.com/t/a.1/post-3", "They can!", null);
  assert.deepEqual(kept, []);
});

test("a card from the plugin before notes loads and can be answered", () => {
  posts.dispose();
  const path = join(dir, "posts", id, "post.json");
  const json = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  for (const field of ["asIs", "rewritten", "rounds", "notes"]) delete json[field];
  writeFileSync(path, JSON.stringify(json));
  start();
  assert.equal(tap("change", { text: NOTED }), null);
  handIn(DONE);
  assert.equal(tap("post"), null);
});
