import assert from "node:assert/strict";
import { test } from "node:test";
import { changedWords, hiddenCharacters, isSamePost } from "./words";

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

const same = (text: string, page: string, files = 0, to: string | null = "yaros1av") => isSamePost({ text, to, files }, page);
const QUOTE = '[QUOTE="yaros1av, post: 1, member: 2"]\nhis words\n[/QUOTE]\n';
const CLIP = '[ATTACH type="full"]6427932[/ATTACH]';

test("what the forum adds by itself is no other word", () => {
  const approved = "It needs /sdcard/armbat, see https://xdaforums.com/t/a.1/\n\n[B]Two[/B]  things\n[VIDEO]\nBye @yaros1av";
  const page = `${QUOTE}It needs /sdcard/armbat, see [URL unfurl="true"]https://xdaforums.com/t/a.1/[/URL]\r\n\r\n[B]Two[/B] things \r\n${CLIP}\r\nBye [USER=12]@yaros1av[/USER]`;
  assert.equal(same(approved, page, 1), true);
  assert.equal(same("Look", `${QUOTE}Look\n\n${CLIP}\n${CLIP}`, 2), true);
  assert.equal(same("Look", `${QUOTE}Look`, 0, "Yaros1av"), true);
  assert.equal(same("Look\n[IMAGE]", `Look\n${CLIP}\n${CLIP}`, 2), true);
  assert.equal(same('[QUOTE="a"]x[/QUOTE] yes', `${QUOTE}[QUOTE="a"]x[/QUOTE] yes`), true);
  assert.equal(same("[URL='https://a.org']here[/URL]", '[URL="https://a.org"]here[/URL]'), true);
  // A change to a live post keeps the files that are there.
  assert.equal(same(`Look\n${CLIP}\nmore`, `Look\n${CLIP}\nmore`), true);
});

test("anything else on the page is not what he approved", () => {
  const other: Record<string, [string, string, number?]> = {
    "another word": ["It works", "It works now"],
    "another address behind a link": ["[URL=https://a.org]here[/URL]", "[URL=https://b.org]here[/URL]"],
    "lost bold": ["[B]Two[/B]", "Two"],
    "a quote in the middle": ["One\nTwo", `One\n${QUOTE}Two`],
    "a quote at the end": ["One", `${QUOTE}One\n${QUOTE}`],
    "two quotes on top": ["One", `${QUOTE}${QUOTE}One`],
    "a quote of somebody else": ["One", '[QUOTE="mallory, post: 1"]x[/QUOTE]\nOne'],
    "another word in his own quote": ['[QUOTE="a"]x[/QUOTE] yes', '[QUOTE="a"]y[/QUOTE] yes'],
    "a picture nobody approved": ["One", `One\n${CLIP}`],
    "a picture by address": ["One", "One\n[IMG]https://a.org/x.png[/IMG]"],
    "another picture address": ["[IMG]https://a.org/x.png[/IMG]", "[IMG]https://b.org/x.png[/IMG]"],
    "a player with other words in it": ["One", "One [MEDIA=youtube]buy now[/MEDIA]"],
    "the mark still there": ["One\n[VIDEO]", "One\n[VIDEO]", 1],
    "the video missing": ["One\n[VIDEO]", "One", 1],
    "the file without a mark missing": ["One", "One", 1],
    "the video in another place": ["One\n[VIDEO]\nTwo", `One\nTwo\n${CLIP}`, 1],
    "words in square brackets lost": ["One [video quality is bad]", "One"],
    "line breaks lost": ["One\n\nTwo\nThree", "One Two Three"],
    "another file in a live post": [`Look\n${CLIP}`, 'Look\n[ATTACH type="full"]1[/ATTACH]'],
  };
  for (const [what, [text, page, files]] of Object.entries(other)) assert.equal(same(text, page, files), false, what);
  assert.equal(same("One", `${QUOTE}One`, 0, null), false, "a quote on a post that answers nobody");
});

test("what he cannot see on the card is named, and an emoji is not", () => {
  assert.deepEqual(hiddenCharacters("Tab\tand\r\nlines, ế, “quotes”, 👩🏽‍💻 ❤️‍🔥 🎮"), []);
  assert.deepEqual(hiddenCharacters("a\u202eb\u200bc\u0007\rd\u200de"), ["U+202E", "U+200B", "U+0007", "U+000D", "U+200D"]);
});
