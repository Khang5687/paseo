// A note to the agent inside the text: it never goes out, and the agent's edit goes nowhere but back to the card.
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { setImmediate as settled } from "node:timers/promises";
import { shownWords } from "../client/wording";
import { isOpen, openNotes, type DecideInput, type SendCard } from "../shared/approval";
import { DEFAULT_TERMS } from "../shared/settings";
import type { MessageRequest, SendRequest } from "./ask";
import type { Deliverer, DeliverJob, DeliverResult } from "./deliver";
import { Knocks, type Knock } from "./knocks";
import { NoticeRunner } from "./notices";
import type { OwnerEdit } from "./owner-edits";
import type { EditRequest } from "./rewrite";
import { Sends } from "./sends";
import { SendStore } from "./store";
import { YesBook } from "./yes";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOON = new Date(2027, 0, 14, 12, 0).getTime();
const OK: DeliverResult = { ok: true, msg_ids: ["m1"], error: null, not_sent: false };
const NO: DeliverResult = { ok: false, msg_ids: [], error: "the phone is off", not_sent: true };

let root: string;
let clock: number;
let runs: { job: DeliverJob; finish(result: DeliverResult | null): void }[];
let sends: Sends;
let knocks: Knocks;
let told: Knock[];
let kept: OwnerEdit[];

const sender: Deliverer = {
  run(_dir, _attempt, job) {
    // What goes out stands on the card at that moment, word for word.
    const sending = card().messages.find((m) => m.state === "sending");
    assert.equal(job.text, sending && shownText(sending));
    const { promise, resolve } = Promise.withResolvers<DeliverResult | null>();
    runs.push({ job, finish: resolve });
    return { pid: 1, done: promise };
  },
  resume: async () => null,
  wakeFor() {},
};
function start() {
  sends = new Sends(new SendStore(root), new YesBook(root), sender, {
    ...{ tokenTtlMs: 10 * MINUTE, keepMs: 7 * 24 * HOUR, terms: () => DEFAULT_TERMS },
    ...{ now: () => clock, uptime: () => clock, keepEdit: (edit: OwnerEdit) => kept.push(edit) },
  });
  knocks = new Knocks(
    sends,
    async (knock) => {
      told.push(knock);
      return "sent";
    },
    () => clock,
  );
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cbnotes-"));
  [clock, runs, told, kept] = [NOON, [], [], []];
  start();
});
afterEach(() => {
  sends.dispose();
  rmSync(root, { recursive: true, force: true });
});

const TEXT = "Hi Jordan, the crates left.";
const NOTED = "Hi Jordan, the crates left. {say when they arrive}";
const DONE = "Hi Jordan, the crates left. They arrive on Friday.";
const message = (text: string): MessageRequest => ({ text, images: [], files: [], later: [] });
const ask = (over: Partial<SendRequest> = {}) =>
  sends.request({
    ...{ platform: "wa", ref: "84@s", chatId: "84@s", chatName: "Jordan", profile: "test", agentId: "agent-1", at: null, job: null },
    messages: [message(TEXT)],
    ...over,
  });
/** The words as the card draws them. An open blank shows without its braces. */
const shownText = (message: SendCard["messages"][number], of = sends.all()[0]): string => {
  assert.ok(of);
  return shownWords(of, message)
    .map(({ text, as }) => (as === "blank" ? `{${text}}` : text))
    .join("");
};
/** Each look at the card holds it to that: what it shows is what the host has. */
function card(): SendCard {
  const [found] = sends.all();
  assert.ok(found);
  for (const message of found.messages) assert.equal(shownText(message, found), message.text);
  return found;
}
const texts = () => card().messages.map(({ text }) => text);
const say = (...written: (string | null)[]) => ({ changes: written.flatMap((text, index) => (text === null ? [] : [{ index, text }])) });
const tap = (action: DecideInput["action"], over: Partial<DecideInput> = {}) => sends.decide({ id: card().id, action, seen: card().digest, ...over });
const handIn = (text: string, over: Partial<EditRequest> = {}) => sends.edit({ id: card().id, profile: "test", message: null, round: 1, text, ...over });
const heard = () => sends.untold().map(({ notice }) => notice.text);
async function later(ms: number) {
  clock += ms;
  await sends.tick();
  await knocks.flush();
}
async function ends(result: DeliverResult) {
  runs.at(-1)?.finish(result);
  await settled();
}
function onDisk(change: (json: Record<string, any>) => void) {
  const { id } = card();
  sends.dispose();
  const path = join(root, "sends", id, "send.json");
  const json = JSON.parse(readFileSync(path, "utf8")) as Record<string, any>;
  change(json);
  writeFileSync(path, JSON.stringify(json));
  start();
}

describe("a note never goes out", () => {
  it("by no button, with no other second yes, and the card stays as it was", async () => {
    await ask();
    for (const text of [NOTED, "Hi {not closed)\nJordan", "Hi {}"]) {
      assert.equal(await tap("send", say(text)), "notes");
      assert.equal(await tap("send", { ...say(text), confirm: "old" }), "notes");
      assert.equal(await tap("send", { ...say(text), confirm: "again" }), "notes");
      assert.equal(await tap("later", { ...say(text), at: clock + HOUR }), "notes");
    }
    assert.deepEqual([texts(), card().state, runs.length], [[TEXT], "waiting", 0]);
  });

  it("nor with a job, before and after it", async () => {
    await ask({ job: { sentence: null, waitMs: 0 }, messages: [message("Total {total}.")] });
    assert.equal(await tap("when-done", say("Total {total}. {say it shorter}")), "notes");
    assert.equal(await tap("when-done", say("In all {total}.")), null);
    await sends.fill({ id: card().id, profile: "test", values: { total: "{12}" }, files: [], refused: null, giveUp: null });
    await later(0);
    await later(10 * MINUTE);
    assert.equal(runs[0]?.job.text, "In all {12}."); // what the job filled in is no note
    await ends(NO);
    assert.equal(await tap("send", say("In all {12}. {thank him}")), "notes");
    assert.equal(runs.length, 1);
  });

  it("nor when he tries again, nor as one of several", async () => {
    await ask({ messages: [message("One"), message("Two")] });
    await tap("send");
    await ends(OK);
    await ends(NO);
    assert.equal(card().state, "failed");
    assert.equal(await tap("send", { changes: [{ index: 1, text: "Two {warmer}" }] }), "notes");
    assert.equal(runs.length, 2);
  });

  it("nor at its time, on a yes from before the plugin knew notes", async () => {
    await ask();
    await tap("later", { ...say(NOTED), at: clock + HOUR, confirm: "braces" });
    assert.equal(card().state, "scheduled");
    onDisk((json) => delete json.messages[0].asIs);
    await later(5000);
    assert.deepEqual([card().state, card().error], ["waiting", "it still holds a note to the agent"]);
    await later(2 * HOUR);
    assert.equal(runs.length, 0);
  });

  it("the agent's own braces are no note, and his need a second yes, which holds for these words only", async () => {
    await ask({ messages: [message("Run {a}")] });
    assert.equal(await tap("send", say("Please run {a}")), null);
    assert.equal(runs[0]?.job.text, "Please run {a}");
    await ends(NO);
    assert.equal(await tap("send", say("Please run {b}")), "notes");
    assert.equal(await tap("send", { ...say("Please run {b}"), confirm: "braces" }), null);
    await ends(NO);
    assert.equal(await tap("send"), null); // the same words once more
    assert.equal(runs[2]?.job.text, "Please run {b}");
    await ends(NO);
    assert.equal(await tap("send", say("Do run {b}")), "notes");
  });
});

describe("the agent edits it", () => {
  it("his note goes to the agent, the edit comes back marked, and only a new tap sends it", async () => {
    await ask();
    const before = card().digest;
    assert.equal(await tap("rewrite", say(NOTED)), null);
    assert.deepEqual([card().state, texts()], ["rewriting", [NOTED]]);
    const [notice = ""] = heard();
    assert.match(notice, /edit the message to "Jordan" on WhatsApp/);
    assert.ok(notice.includes(`with his notes in it:\n${NOTED}\n\nThe notes:\n1. say when they arrive\n`));
    assert.ok(notice.includes(`\nchat sends edit ${card().id} --text-file <file>\n`));
    for (const action of ["send", "when-done", "later", "rewrite", "sent-already"] as const) {
      assert.equal(await tap(action, { at: clock + HOUR, confirm: "braces" }), "gone", action);
    }
    await later(MINUTE);
    assert.equal(told.length, 0);

    await handIn(`${DONE}\n`);
    const [shown] = card().messages;
    assert.deepEqual([card().state, card().rewritten, shown.text, shown.beforeRewrite, shown.agentText], ["waiting", "done", DONE, NOTED, TEXT]);
    await later(0);
    assert.deepEqual(told.map(({ title }) => title), ["The agent edited your message to Jordan"]);
    await later(HOUR);
    assert.deepEqual([runs.length, told.length], [0, 1]);
    assert.equal(await tap("send", { seen: before }), "changed");
    assert.equal(await tap("send"), null);
    assert.equal(runs[0]?.job.text, DONE);
    await ends(OK);
    assert.deepEqual([kept[0]?.agentText, kept[0]?.ownText, kept[0]?.notes], [TEXT, DONE, ["say when they arrive"]]);
  });

  it("an edit with the words of the first text is a new screen too, and nothing to learn from", async () => {
    await ask();
    const before = card().digest;
    await tap("rewrite", say(NOTED));
    await handIn(TEXT);
    assert.equal(card().messages[0].agentText, null);
    assert.equal(await tap("send", { seen: before }), "changed");
    await tap("send");
    await ends(OK);
    assert.deepEqual(kept, []);
  });

  it("a second round, and an edit for the first one is refused then", async () => {
    await ask();
    await tap("rewrite", say(NOTED));
    await handIn(DONE);
    assert.equal(await tap("rewrite", say(`${DONE} {warmer}`)), null);
    assert.ok(heard().at(-1)?.includes(`chat sends edit ${card().id} --round 2 --text-file <file>`));
    await assert.rejects(handIn("late"), /older notes.*--round 2/s);
    await handIn(`${DONE} Cheers!`, { round: 2 });
    assert.deepEqual([texts(), card().messages[0].beforeRewrite], [[`${DONE} Cheers!`], `${DONE} {warmer}`]);
    await tap("send");
    await ends(OK);
    assert.deepEqual(kept[0]?.notes, ["say when they arrive", "warmer"]);
  });

  it("changes nothing on a card that he did not send notes from", async () => {
    await ask({ at: NOON + HOUR });
    await assert.rejects(handIn("mine"), /does not wait for an edit.*"waiting"/);
    await tap("later", { at: NOON + HOUR });
    await assert.rejects(handIn("mine"), /"scheduled"/);
    await tap("send");
    await assert.rejects(handIn("mine"), /"sending"/);
    await ends(OK);
    await assert.rejects(handIn("mine"), /"sent"/);
    assert.deepEqual(texts(), [TEXT]);
    await assert.rejects(handIn("mine", { profile: "other" }), /no send/);
  });

  it("an edit with a note, a new brace or nothing in it is refused, and the right one still comes", async () => {
    await ask();
    await tap("rewrite", say(NOTED));
    for (const text of [NOTED, "Hi {name}", "Hi {name"]) await assert.rejects(handIn(text), /still holds \{/);
    await assert.rejects(handIn(" \n"), /empty/);
    await assert.rejects(handIn("x", { message: 2 }), /message 2 has no open note/);
    assert.deepEqual([card().state, texts()], ["rewriting", [NOTED]]);
    await handIn(DONE);
    assert.equal(card().state, "waiting");
  });

  it("of several, each one with a note, and no other", async () => {
    await ask({ messages: [message("One"), message("Two"), message("Three")] });
    await tap("rewrite", say("One {a}", null, "Three {b}"));
    assert.match(heard()[0] ?? "", /--message 1 .*--message 3 /s);
    await assert.rejects(handIn("x"), /say which one:\n.*--message 1 .*\n.*--message 3 /);
    await assert.rejects(handIn("x", { message: 2 }), /message 2 has no open note/);
    await handIn("One A", { message: 1 });
    assert.equal(card().state, "rewriting");
    await assert.rejects(handIn("One B", { message: 1 }), /no open note/);
    await handIn("Three B", { message: 3 });
    assert.deepEqual([card().state, texts()], ["waiting", ["One A", "Two", "Three B"]]);
  });

  it("without a chat that asked there is no agent", async () => {
    await ask({ agentId: null });
    assert.equal(await tap("rewrite", say(NOTED)), "no-agent");
    assert.deepEqual([card().state, texts()], ["waiting", [TEXT]]);
  });

  it("answered before the agent heard of the notes: it hears the answer alone", async () => {
    await ask();
    await tap("rewrite", say(NOTED));
    await tap("decline");
    assert.deepEqual([heard().length, heard()[0]?.includes("edit")], [1, false]);
  });

  it("the agent can take its ask back meanwhile", async () => {
    await ask();
    await tap("rewrite", say(NOTED));
    assert.equal(await sends.withdraw(card().id, "test"), true);
    await assert.rejects(handIn(DONE), /"withdrawn"/);
  });
});

describe("no edit comes", () => {
  it("he takes it back: his words with the note, and a late edit is refused", async () => {
    await ask({ messages: [message("One"), message("Two")] });
    await tap("rewrite", say("One {a}", "Two {b}"));
    await handIn("One A", { message: 1 });
    assert.equal(await tap("stop"), null);
    assert.deepEqual([card().state, card().error, texts()], ["waiting", null, ["One {a}", "Two {b}"]]);
    assert.deepEqual(heard(), []); // the agent did not hear of it yet, so it never does
    await assert.rejects(handIn("Two B", { message: 2 }), /does not wait for an edit/);
    assert.equal(await tap("send"), "notes");
    assert.equal(await tap("rewrite"), null); // and again
  });

  it("after 15 minutes the card is his again, over a restart too, and a late edit is refused", async () => {
    await ask();
    await tap("rewrite", say(NOTED));
    sends.dispose();
    start();
    await later(15 * MINUTE - 1);
    assert.equal(card().state, "rewriting");
    await later(1);
    assert.deepEqual([card().state, card().error, texts()], ["waiting", "the agent did not edit it within 15 minutes", [NOTED]]);
    assert.deepEqual(told.map(({ title }) => title), ["Message to Jordan waits for you"]);
    await assert.rejects(handIn(DONE), /too late/);
    assert.deepEqual(texts(), [NOTED]);
  });

  it("nobody is in the chat any more: at once", async () => {
    await ask();
    await tap("rewrite", say(NOTED));
    await new NoticeRunner(sends, { tell: async () => false }, () => clock).flush();
    assert.deepEqual([card().state, texts()], ["waiting", [NOTED]]);
    assert.match(card().error ?? "", /chat that wrote it is gone/);
    await later(0);
    assert.equal(told.length, 1);
  });
});

describe("with a yes from before", () => {
  it("a time: that yes is over, and the time stays as his suggestion", async () => {
    await ask();
    const at = NOON + 2 * HOUR;
    await tap("later", { at });
    assert.equal(await tap("rewrite", say(NOTED)), null);
    assert.deepEqual([card().at, card().due, readdirSync(join(root, "yes"))], [at, null, []]);
    await handIn(DONE);
    await later(3 * HOUR);
    assert.deepEqual([runs.length, card().state], [0, "waiting"]);
  });

  it("a job: its blanks are no notes, and its fill waits for the edit", async () => {
    await ask({ job: { sentence: null, waitMs: 0 }, messages: [message("Total {total}.")] });
    const fill = () => sends.fill({ id: card().id, profile: "test", values: { total: "12" }, files: [], refused: null, giveUp: null });
    await tap("when-done");
    assert.equal(await tap("rewrite", say("Total {total}. {thank him for {total}}")), null);
    assert.match(heard().at(-1) ?? "", /1\. thank him for \{total\}\n.*blanks stay blanks: \{total\}/s);
    await assert.rejects(fill(), /a note in the text first.*chat sends edit/s);
    await handIn("Total {total}. Thanks!");
    assert.equal(await tap("when-done"), null);
    await fill();
    await later(0);
    await later(10 * MINUTE);
    assert.equal(runs[0]?.job.text, "Total 12. Thanks!");
  });

  it("a note he took back, then the job's end: one edit, and what the card shows goes out", async () => {
    await ask({ job: { sentence: null, waitMs: 0 }, messages: [message("Total {total}.")] });
    await tap("rewrite", say("Total {total}. {thank him}"));
    await tap("stop");
    await sends.fill({ id: card().id, profile: "test", values: { total: "12" }, files: [], refused: null, giveUp: null });
    assert.deepEqual([texts(), await tap("send")], [["Total 12. {thank him}"], "notes"]);
    await tap("rewrite");
    await handIn("Total 12. Thanks!", { round: 2 });
    assert.deepEqual([card().state, card().messages[0].beforeRewrite], ["waiting", "Total 12. {thank him}"]);
    await assert.rejects(handIn("Total 12. Bye!", { round: 2 }), /does not wait for an edit/);
    await tap("rewrite", say("Total 12. Thanks! {warmer}"));
    await tap("stop");
    assert.deepEqual(texts(), ["Total 12. Thanks! {warmer}"]);
    await tap("send", say("Total 12. Thanks!"));
    assert.equal(runs[0]?.job.text, "Total 12. Thanks!");
  });

  it("a value that holds his note is refused, or the note would count as the agent's words", async () => {
    await ask({ job: { sentence: null, waitMs: 0 }, messages: [message("Total {total}.")] });
    await tap("rewrite", say("Total {total}. {x}"));
    await tap("stop");
    const fill = (total: string) => sends.fill({ id: card().id, profile: "test", values: { total }, files: [], refused: null, giveUp: null });
    await assert.rejects(fill("5 {x}"), /holds a note that the owner wrote/);
    await fill("5");
    assert.equal(await tap("send"), "notes");
  });

  it("after the job no blank is left for the edit", async () => {
    await ask({ job: { sentence: null, waitMs: 0 }, messages: [message("Total {total}.")] });
    await sends.fill({ id: card().id, profile: "test", values: { total: "12" }, files: [], refused: null, giveUp: null });
    await tap("rewrite", say("Total 12. {thank him}"));
    await assert.rejects(handIn("Total {total}. Thanks!"), /still holds \{total\}/);
    await handIn("Total 12. Thanks!");
    assert.equal(card().state, "waiting");
  });
});

it("a set that stopped half way goes back to where it stood, and what is out stays out", async () => {
  await ask({ messages: [message("One"), message("Two")] });
  await tap("send");
  await ends(OK);
  await ends(NO);
  await tap("rewrite", { changes: [{ index: 1, text: "Two {warmer}" }] });
  assert.equal(await sends.withdraw(card().id, "test"), false);
  await handIn("Two, dear", { message: 2 });
  assert.deepEqual([card().state, card().error], ["failed", "the phone is off"]);
  await later(0);
  assert.equal(told.length, 1);
  await tap("send");
  assert.deepEqual(runs.map(({ job }) => job.text), ["One", "Two", "Two, dear"]);
});

it("a card from the plugin before notes loads and can be answered", async () => {
  await ask();
  onDisk((json) => {
    for (const field of ["rewrite", "rounds"]) delete json[field];
    for (const field of ["beforeRewrite", "notes", "asIs"]) delete json.messages[0][field];
  });
  assert.equal(await tap("rewrite", say(NOTED)), null);
  await handIn(DONE);
  assert.equal(await tap("send"), null);
});

it("in any order of taps, edits, fills, waits and restarts, the card shows what goes out, and no note does", async () => {
  // The same walks every time.
  let seed = 7;
  const pick = <T,>(...from: readonly T[]): T => {
    seed = (seed * 48_271) % 2_147_483_647;
    return from[Math.floor((seed / 2_147_483_647) * from.length)] as T;
  };
  const top = root;
  let sent = 0;
  let edited = 0;
  let editedFilled = 0;
  for (let walk = 0; walk < 250; walk += 1) {
    sends.dispose();
    root = mkdtempSync(join(top, "walk-"));
    [clock, runs] = [NOON, []];
    start();
    const isJob = pick(true, false);
    await ask(isJob ? { job: { sentence: null, waitMs: 0 }, messages: [message("Total {total}."), message("Bye")] } : { messages: [message(TEXT), message("Bye")] });
    let rounds = 0;
    if (isJob && pick(true, false)) {
      // The steps after a fill are the ones that chance seldom finds: here the card starts with a note in a filled text.
      await tap("rewrite", say("Total {total}. {thank him}"));
      await tap("stop");
      await sends.fill({ id: card().id, profile: "test", values: { total: "12" }, files: [], refused: null, giveUp: null });
      rounds = 1;
    }
    for (let step = 0; step < 20; step += 1) {
      const words = pick("Hi", "Hi {warmer}", "Total {total}.", "Total {total}. {thank him}", "Bye {now", undefined, undefined);
      const extra = words === undefined ? {} : { changes: [{ index: pick(0, 1), text: words }] };
      const before = card();
      const act = pick("tap", "tap", "rewrite", "edit", "edit", "wait", "restart", "end", ...(isJob ? (["fill", "rewrite"] as const) : []));
      if (act === "tap") await tap(pick("send", "later", "when-done", "stop"), { ...extra, at: clock + HOUR, ...(pick(true, false, false) ? { confirm: "braces" } : {}) });
      if (act === "rewrite" && (await tap("rewrite", extra)) === null) rounds += 1;
      if (act === "edit") {
        const round = pick(rounds, rounds, 1);
        const at = pick(0, 1);
        const took = await sends.edit({ id: before.id, profile: "test", message: at + 1, round, text: pick("Edited", "Edited {total}", "Edited {no}") }).catch(() => null);
        if (took && before.messages[at]?.filled) editedFilled += 1;
        if (took) edited += 1;
        else assert.deepEqual(card(), before);
      }
      if (act === "fill") {
        await sends.fill({ id: before.id, profile: "test", values: { total: pick("12", "{12}", "{warmer}") }, files: [], refused: null, giveUp: null }).catch(() => null);
        await knocks.flush();
      }
      if (act === "wait") await later(pick(MINUTE, 16 * MINUTE, 2 * HOUR));
      if (act === "restart" && before.state !== "sending") {
        sends.dispose();
        start();
      }
      if (act === "end" && before.state === "sending") {
        await ends(pick(OK, NO));
        sent += 1;
      }
      const after = card();
      // Nothing is on its way with a note that he did not say yes to as it stands.
      if (after.state === "sending") for (const m of after.messages) if (m.state === "sending") assert.equal(openNotes(after.job, m).length, 0);
      if (before.state === "rewriting" && after.state === "waiting" && after.rewritten !== "done") {
        after.messages.forEach((m, at) => assert.equal(m.text, m.beforeRewrite ?? before.messages[at]?.beforeRewrite ?? before.messages[at]?.text));
      }
      if (!isOpen(after.state)) break;
    }
  }
  root = top;
  assert.ok(sent > 20 && edited > 20 && editedFilled > 5, `${sent} sent, ${edited} edited, ${editedFilled} after a fill: the walks reach too little`);
});
