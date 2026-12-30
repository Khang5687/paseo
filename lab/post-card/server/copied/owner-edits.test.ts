import assert from "node:assert/strict";
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { EditBook, type OwnerEdit } from "./owner-edits";

function setUp(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "owner-edits-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const dir = join(root, "share", "owner-edits");
  const file = join(dir, "edits.jsonl");
  const lines = () => readFileSync(file, "utf8").split("\n").slice(0, -1).map((line) => JSON.parse(line) as OwnerEdit);
  return { root, dir, file, lines, book: new EditBook(dir) };
}
const edit: OwnerEdit = {
  id: "s1-1",
  at: Date.UTC(2027, 0, 14, 5),
  source: "whatsapp",
  to: "Jordan",
  agentText: "Dear Jordan,\nthe crates left.",
  ownText: 'hey, crates are out 🎉 "finally"',
};

test("one private line per message, both texts whole", (t) => {
  const { book, dir, file, lines } = setUp(t);
  assert.equal(book.count(), 0);
  book.add(edit);
  book.add({ ...edit, id: "s1-2" });
  assert.deepEqual(lines(), [
    { ...edit, at: "2027-01-14T05:00:00.000Z" },
    { ...edit, id: "s1-2", at: "2027-01-14T05:00:00.000Z" },
  ]);
  assert.equal(book.count(), 2);
  assert.deepEqual([statSync(dir).mode & 0o777, statSync(file).mode & 0o777], [0o700, 0o600]);
});

test("a folder and a file that others could read are closed", (t) => {
  const { book, dir, file } = setUp(t);
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, "");
  chmodSync(dir, 0o755);
  chmodSync(file, 0o644);
  book.add(edit);
  assert.deepEqual([statSync(dir).mode & 0o777, statSync(file).mode & 0o777], [0o700, 0o600]);
});

test("an id once, also from another plugin's or a later book; words that look like an id are none", (t) => {
  const { book, dir, lines } = setUp(t);
  book.add({ ...edit, id: "s0-1", ownText: '\n{"id":"s1-1","at"' });
  book.add(edit);
  book.add(edit);
  new EditBook(dir).add({ ...edit, ownText: "other words" });
  assert.deepEqual(lines().map(({ id }) => id), ["s0-1", "s1-1"]);
  book.add({ ...edit, id: "s1-11" });
  assert.equal(book.count(), 3);
});

test("half a line from a crash does not take the next one with it", (t) => {
  const { book, file } = setUp(t);
  book.add(edit);
  appendFileSync(file, '{"id":"s2-1","at":"20');
  book.add({ ...edit, id: "s3-1" });
  assert.equal(book.count(), 2);
  assert.equal(JSON.parse(readFileSync(file, "utf8").split("\n")[2] ?? "").id, "s3-1");
});

test("a text whose line a crash tore is saved when it comes again", (t) => {
  const { book, dir, file } = setUp(t);
  mkdirSync(dir, { recursive: true });
  // Torn in the middle of his words, right after a brace of theirs.
  writeFileSync(file, '{"id":"s1-1","at":"2027-01-14T05:00:00.000Z","source":"zalo","to":"Jordan","agentText":"{total}');
  assert.equal(book.count(), 0);
  book.add(edit);
  book.add(edit);
  assert.equal(book.count(), 1);
  const [, line, ...rest] = readFileSync(file, "utf8").split("\n");
  assert.equal(JSON.parse(line ?? "").ownText, edit.ownText);
  assert.deepEqual(rest, [""]);
});

test("a failure is one line in the log without a word of the message", (t) => {
  const { root, book } = setUp(t);
  writeFileSync(join(root, "share"), "a file where the folder should be");
  const log = t.mock.method(console, "error", () => {});
  book.add(edit);
  assert.equal(log.mock.callCount(), 1);
  const said = log.mock.calls[0]?.arguments.map(String).join(" ") ?? "";
  assert.match(said, /s1-1 are not saved \(E\w+\)$/);
  assert.doesNotMatch(said, /Jordan|crates/);
});

test("Delete all leaves nothing, and the next one starts anew", (t) => {
  const { book, file } = setUp(t);
  book.clear();
  book.add(edit);
  book.clear();
  assert.deepEqual([existsSync(file), book.count()], [false, 0]);
  book.add(edit);
  assert.equal(book.count(), 1);
});
