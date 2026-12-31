import assert from "node:assert/strict";
import { test } from "node:test";
import type { CardMessage, SendCard } from "../shared/approval";
import { asItIsText, mailParts, notesOf, openBlanks, shownWords } from "./wording";

const message = (over: Partial<CardMessage> = {}): CardMessage => ({
  ...{ index: 0, text: "Total {total}.", mail: null, agentText: null, beforeRewrite: null, asIs: false, filled: null, attachments: [] },
  ...{ state: "waiting", parts: 1, partsSent: 0, error: null },
  ...over,
});
const job = { blanks: ["total"], done: false } as SendCard["job"];
const card = (over: Partial<SendCard> = {}) => ({ job: null, messages: [], ...over }) as unknown as SendCard;
const marks = (...args: Parameters<typeof shownWords>) => shownWords(...args).flatMap(({ text, as }) => (as === "plain" ? [] : [`${as}: ${text}`]));

test("his notes stand out from the job's blanks, and a blank inside a note is no open blank", () => {
  const edited = "Total {total}. {thank him for {total}} Bye {now";
  assert.deepEqual(marks(card({ job }), message(), edited), ["blank: total", "note: {thank him for {total}}", "note: {now"]);
  assert.deepEqual(openBlanks(card({ job }), message(), edited), ["total"]);
  assert.deepEqual(marks(card({ job }), message()), ["blank: total"]);
});

test("the agent's own braces, and those he said yes to, are plain words", () => {
  assert.deepEqual(marks(card(), message({ text: "Run {a}" }), "Do run {a}"), []);
  const his = message({ text: "Run {b}", agentText: "Run it" });
  assert.equal(notesOf(card(), his).length, 1);
  assert.equal(notesOf(card(), { ...his, asIs: true }).length, 0);
  assert.equal(notesOf(card(), { ...his, asIs: true }, "Run {b} now").length, 1); // other words, so he is asked again
});

test("the agent's edit marks what is new in it, around the blanks, and all of the text is there once", () => {
  const edited = message({ text: "Total {total}, sent on Friday. Bye", beforeRewrite: "Total {total}. {say when} Bye", agentText: "Total {total}." });
  const words = shownWords(card({ job }), edited);
  assert.equal(words.map(({ text, as }) => (as === "blank" ? `{${text}}` : text)).join(""), edited.text);
  assert.deepEqual(words.filter(({ as }) => as === "new").map(({ text }) => text), [", sent on Friday."]);
  assert.deepEqual(marks(card({ job }), edited, "Total {total}, my own"), ["blank: total"]); // his own words again
});

test("one yes for a note as it stands says when it goes out, and how old the ask is", () => {
  const now = Date.now();
  const noted = message({ text: "Run {b}", agentText: "Run it" });
  const asked = (askedAt: number, when: string) => asItIsText(card({ askedAt, messages: [noted] }), notesOf(card(), noted), when, now);
  assert.equal(asked(now, "when the job is done"), "Send it when the job is done, with {b}, as it stands? The agent will not see it.");
  assert.match(asked(now - 48 * 3600_000, "now"), /^Asked 2 days ago\. Send it now, with/);
});

test("the subject and the words of an email keep their own marks", () => {
  const parts = (...args: Parameters<typeof shownWords>) => {
    const { subject, body } = mailParts(shownWords(...args));
    return [subject, body].map((part) => part.map(({ text, as }) => (as === "plain" ? text : `[${as}: ${text}]`)).join(""));
  };
  const mail = message({ text: "Subject: Offer {total}\n\nHi Mai\n\nBye" });
  assert.deepEqual(parts(card({ job }), mail), ["Offer [blank: total]", "Hi Mai\n\nBye"]);
  assert.deepEqual(parts(card({ job }), mail, "Subject: {shorter\n\nHi {thank her} Mai"), ["[note: {shorter]", "Hi [note: {thank her}] Mai"]);
  const edited = message({ text: "Subject: Offer now\n\nDear Mai", beforeRewrite: "Subject: Offer {when}\n\nHi Mai", agentText: "Subject: Offer\n\nHi Mai" });
  assert.deepEqual(parts(card(), edited), ["Offer [new: now]", "[new: Dear] Mai"]);
  assert.deepEqual(parts(card(), message({ text: "Subject: Only files" })), ["Only files", ""]);
});
