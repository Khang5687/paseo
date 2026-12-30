// A yes that is given before the send: when the job is done, or at a time.
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { setImmediate as settled } from "node:timers/promises";
import type { DecideInput, SendCard } from "../shared/approval";
import { DEFAULT_TERMS } from "../shared/settings";
import type { SendRequest } from "./ask";
import type { Deliverer, DeliverJob, DeliverResult } from "./deliver";
import type { FillRequest } from "./fill";
import { Knocks, type Knock, type NotifyStatus } from "./knocks";
import type { OwnerEdit } from "./owner-edits";
import { Sends } from "./sends";
import { SendStore, WA_IMAGE_MAX_BYTES, type SendRecord } from "./store";
import { dueAfter } from "./when";
import { YesBook } from "./yes";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const NOON = new Date(2027, 0, 14, 12, 0).getTime();
const OK: DeliverResult = { ok: true, msg_ids: ["m1"], error: null, not_sent: false };

class FakeSender implements Deliverer {
  runs: { job: DeliverJob; finish(result: DeliverResult | null): void }[] = [];
  wakes: number[] = [];
  run(_dir: string, _attempt: number, job: DeliverJob) {
    const { promise, resolve } = Promise.withResolvers<DeliverResult | null>();
    this.runs.push({ job, finish: resolve });
    return { pid: 4242, done: promise };
  }
  async resume() {
    return null;
  }
  wakeFor(at: number) {
    this.wakes.push(at);
  }
}

let root: string;
let data: string;
let clock: number;
/** By how much someone set the clock ahead. */
let clockJump: number;
let sender: FakeSender;
let sends: Sends;
let knocks: Knocks;
let told: Knock[];
let paseoSays: NotifyStatus | "throws";
/** The words he changed, as they went to the file. */
let kept: OwnerEdit[];

function start() {
  sends = new Sends(new SendStore(data), new YesBook(data), sender, {
    tokenTtlMs: 10 * MINUTE,
    keepMs: 7 * 24 * HOUR,
    terms: () => DEFAULT_TERMS,
    now: () => clock,
    uptime: () => clock - clockJump,
    keepEdit: (edit) => kept.push(edit),
  });
  knocks = new Knocks(
    sends,
    async (knock) => {
      if (paseoSays === "throws") throw new Error("no daemon");
      if (paseoSays !== "rate_limited") told.push(knock);
      return paseoSays;
    },
    () => clock,
  );
}

function restart() {
  sends.dispose();
  start();
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "cbearly-"));
  data = join(root, "data");
  clock = NOON;
  clockJump = 0;
  sender = new FakeSender();
  told = [];
  kept = [];
  paseoSays = "sent";
  start();
});
afterEach(() => {
  sends.dispose();
  rmSync(root, { recursive: true, force: true });
});

/** Written a minute before now, so it does not look half done. */
function file(name: string, content: string | Buffer) {
  const path = join(root, name);
  writeFileSync(path, content);
  utimesSync(path, (clock - MINUTE) / 1000, (clock - MINUTE) / 1000);
  return path;
}

const TEMPLATE = "Cash report {month}: total {total}. {note}";
const ask = ({ text = "Hey Jordan", images = [], files = [], later = [], ...over }: Partial<SendRequest & SendRequest["messages"][number]> = {}) =>
  sends.request({
    platform: "zalo",
    ref: "358171",
    chatId: "358171",
    chatName: "Jordan",
    profile: "test",
    agentId: "agent-1",
    at: null,
    job: null,
    messages: [{ text, images, files, later }],
    ...over,
  });
const askReport = (over: Parameters<typeof ask>[0] = {}) =>
  ask({ text: TEMPLATE, later: ["cash.pdf"], job: { sentence: "note", waitMs: null }, ...over });

function card(id?: string): SendCard {
  const found = id ? sends.all().find((c) => c.id === id) : sends.cards()[0];
  assert.ok(found, "the card should be there");
  return found;
}
const tap = (action: DecideInput["action"], over: Partial<DecideInput> = {}) =>
  sends.decide({ id: card().id, action, seen: card().digest, ...over });
const VALUES = { month: "December", total: "12.4M", note: "Two invoices are still open." };
const fill = ({ id = card().id, ...over }: Partial<FillRequest> = {}) =>
  sends.fill({
    ...{ id, profile: "test", values: VALUES, files: [file("cash.pdf", "the report")] },
    ...{ refused: null, giveUp: null, ...over },
  });
/** What the plugin does every few seconds, `ms` later. */
async function later(ms: number) {
  clock += ms;
  await sends.tick();
  await knocks.flush();
}
async function goesOut() {
  const run = sender.runs.at(-1);
  assert.ok(run, "a sender should have started");
  run.finish(OK);
  await settled();
}
const heard = () => sends.untold().map(({ notice }) => notice.text);
const yesFiles = () => readdirSync(join(data, "yes"));

describe("send when done", () => {
  it("one tap before the job, and the filled message goes out after the wait", async () => {
    await askReport();
    assert.equal(sender.runs.length, 0);
    assert.equal(await tap("when-done"), null);
    assert.equal(card().state, "armed");
    assert.match(heard()[0], /said yes ahead of time, until 15 Jan 12:00/);
    assert.match(heard()[0], /chat fill \S+ --set "month=..." --set "total=..." --set "note=..." --file \.\.\.\/cash.pdf\n/);
    await later(3 * HOUR);
    assert.equal(sender.runs.length, 0);

    await fill();
    assert.deepEqual([card().state, card().due], ["holding", null]);
    assert.equal(card().messages[0].text, "Cash report December: total 12.4M. Two invoices are still open.");
    assert.deepEqual(card().messages[0].filled, { template: TEMPLATE, values: VALUES });
    await later(0);
    assert.equal(card().due, clock + 10 * MINUTE);
    assert.match(told[0].title, /Message to Jordan goes out at 15:10/);
    assert.match(told[0].body, /Cash report December: total 12\.4M/);
    assert.deepEqual(told[0].open, { type: "screen", screenId: "sends", params: { id: card().id } });
    await later(10 * MINUTE - 1);
    assert.equal(sender.runs.length, 0);
    await later(1);
    const [{ job }] = sender.runs;
    assert.equal(job.text, "Cash report December: total 12.4M. Two invoices are still open.");
    assert.equal(readFileSync(job.files[0], "utf8"), "the report");
    await goesOut();
    assert.equal(card().state, "sent");
    assert.equal(heard().length, 1); // it went out as the agent was told
    await later(HOUR);
    assert.deepEqual([sender.runs.length, yesFiles(), told.length], [1, [], 1]);
  });

  describe("a picture that comes later", () => {
    const png = (name: string, more = "") => file(name, Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.from(more)]));
    const jpg = (name: string) => file(name, Buffer.from("ffd8ffe000104a464946", "hex"));
    const job = { sentence: null, waitMs: null };
    const names = (paths: string[] | undefined) => paths?.map((path) => path.split("/").at(-1));
    const went = () => [names(sender.runs.at(-1)?.job.images), names(sender.runs.at(-1)?.job.files)];
    const handIn = (...files: string[]) => fill({ values: {}, files });

    it("goes out as a picture with the text under it, and any other file as a file", async () => {
      await ask({ platform: "wa", later: ["list.pdf", "Chart.PNG", "dock.jpeg"], job });
      const { attachments, parts } = card().messages[0];
      assert.deepEqual(
        attachments.map(({ kind, name, later }) => [kind, name, later]),
        [["image", "Chart.PNG", true], ["image", "dock.jpeg", true], ["file", "list.pdf", true]],
      );
      assert.equal(parts, 3); // the text is no message of its own
      await tap("when-done");
      await handIn(file("list.pdf", "pdf"), png("Chart.PNG"), jpg("dock.jpeg"));
      await later(0);
      await later(10 * MINUTE);
      assert.deepEqual(went(), [["Chart.PNG", "dock.jpeg"], ["list.pdf"]]);
      assert.equal(sender.runs[0]?.job.text, "Hey Jordan");
    });

    it("stands behind the pictures that are there and before the files, each with its own content", async () => {
      mkdirSync(join(root, "old"));
      // The same name twice: each needs a folder of its own in the plugin's copies.
      await ask({ images: [png("a.png", "first")], files: [file("old/d.jpg", "second")], later: ["c.pdf", "d.jpg"], job });
      assert.deepEqual(card().messages[0].attachments.map(({ kind, name }) => `${kind} ${name}`), ["image a.png", "image d.jpg", "file d.jpg", "file c.pdf"]);
      await handIn(file("c.pdf", "third"), jpg("d.jpg"));
      assert.equal(await tap("send"), null);
      assert.deepEqual(went(), [["a.png", "d.jpg"], ["d.jpg", "c.pdf"]]);
      const { images = [], files = [] } = sender.runs[0]?.job ?? {};
      assert.ok(readFileSync(images[0] ?? "", "latin1").endsWith("first"));
      assert.deepEqual(files.map((path) => readFileSync(path, "utf8")), ["second", "third"]);
    });

    it("a card from before goes out as the file he said yes to", async () => {
      await ask({ later: ["chart.png"], job });
      const [message] = sends.find(card().id, "test")?.messages ?? [];
      assert.ok(message);
      message.attachments[0].kind = "file"; // as every promised file was
      message.parts = 2;
      await tap("when-done");
      restart();
      await handIn(file("chart.png", "no picture inside, and nobody minds"));
      await later(0);
      await later(10 * MINUTE);
      assert.deepEqual(went(), [[], ["chart.png"]]);
    });

    it("something else under such a name is refused, and the right one still counts on the same yes", async () => {
      await ask({ later: ["chart.png"], job });
      await tap("when-done");
      for (const inside of ["<svg></svg>", ""]) {
        await assert.rejects(handIn(file("chart.png", inside)), /chart\.png is no PNG or JPEG inside/);
      }
      assert.deepEqual([card().state, card().job?.done], ["armed", false]);
      await handIn(png("chart.png"));
      await later(0);
      await later(10 * MINUTE);
      assert.deepEqual(went(), [["chart.png"], []]);
    });

    it("one over WhatsApp's limit is refused at the fill, by the sender's own number, and a smaller one still counts", async () => {
      const go = readFileSync(join(import.meta.dirname, "../../wa/send.go"), "utf8");
      const [, mb] = /\bmaxImageBytes\s*=\s*(\d+) << 20\b/.exec(go) ?? [];
      assert.equal(WA_IMAGE_MAX_BYTES, Number(mb) * 1024 * 1024);
      const sized = (bytes: number) => png("chart.png", "x".repeat(bytes - 8)); // after the 8 bytes a PNG starts with
      await ask({ platform: "wa", later: ["chart.png"], job });
      await tap("when-done");
      await assert.rejects(handIn(sized(WA_IMAGE_MAX_BYTES + 1)), /chart\.png is over 16 MB, the most WhatsApp takes for a picture\. Make it smaller/);
      assert.deepEqual([card().state, card().job?.done], ["armed", false]);
      await handIn(sized(WA_IMAGE_MAX_BYTES));
      await later(0);
      clock += 3 * MINUTE;
      sized(WA_IMAGE_MAX_BYTES + 1);
      await later(7 * MINUTE);
      assert.match(card().error ?? "", /chart\.png changed after your yes and is over 16 MB now/);
      await tap("send");
      assert.deepEqual(went(), [["chart.png"], []]);
      const { id } = await ask({ platform: "zalo", later: ["chart.png"], job });
      await fill({ id, values: {}, files: [sized(WA_IMAGE_MAX_BYTES + 1)] }); // the limit is WhatsApp's
    });

    it("a newer picture has another sha256 on the card, so the app does not show the old one", async () => {
      await ask({ later: ["chart.png"], job });
      await tap("when-done");
      await handIn(png("chart.png", "v1"));
      await later(0);
      const [before] = card().messages[0].attachments;
      clock += 3 * MINUTE;
      png("chart.png", "v2");
      await later(7 * MINUTE);
      const [now] = card().messages[0].attachments;
      assert.match(card().error ?? "", /chart\.png changed after your yes, and this is the new one/);
      assert.equal(now.path, before.path);
      assert.notEqual(now.sha256, before.sha256);
    });

    it("one spoiled picture keeps the newer files out as well", async () => {
      await ask({ later: ["a.png", "b.png"], job });
      await tap("when-done");
      await handIn(png("a.png", "a seen"), png("b.png", "b seen"));
      await later(0);
      clock += 3 * MINUTE;
      png("a.png", "a newer");
      file("b.png", "half a file");
      await later(7 * MINUTE);
      assert.match(card().error ?? "", /b\.png changed after your yes and is no picture any more. The card still has what you saw/);
      await tap("send");
      assert.deepEqual(sender.runs[0]?.job.images.map((path) => readFileSync(path, "latin1").slice(8)), ["a seen", "b seen"]);
    });

    it("spoiled after the yes, it comes back to him with the picture he saw", async () => {
      await ask({ later: ["chart.png"], job });
      await tap("when-done");
      await handIn(png("chart.png", "good"));
      await later(0);
      clock += 3 * MINUTE;
      file("chart.png", "half a file");
      await later(7 * MINUTE);
      assert.equal(card().state, "waiting");
      assert.match(card().error ?? "", /chart\.png changed after your yes and is no picture any more/);
      await tap("send");
      assert.ok(readFileSync(sender.runs[0]?.job.images[0] ?? "", "latin1").endsWith("good"));
    });
  });

  it("the switch keeps his choice until it goes out, and the yes, the countdown and the card stay as they are", async () => {
    await askReport();
    await tap("when-done", { changes: [{ index: 0, text: "{month} report: {total}. {note}" }] });
    const armed = card().digest;
    assert.equal(await tap("learn", { learn: false }), null);
    await fill();
    await later(0);
    const { digest, due } = card();
    assert.equal(await tap("learn", { learn: true, seen: armed }), null);
    assert.deepEqual([card().state, card().digest, card().due, card().learn], ["holding", digest, due, true]);
    assert.equal(await tap("learn", { learn: false }), null);
    restart();
    await later(10 * MINUTE);
    assert.equal(sender.runs.length, 1);
    await goesOut();
    assert.deepEqual([card().state, card().learn, kept], ["sent", false, []]);
  });

  it("his words are kept beside the agent's with the same blanks filled in, also a blank he took out", async () => {
    await askReport();
    await tap("when-done", { changes: [{ index: 0, text: "{month} report is done, {total}" }] });
    await fill();
    await later(0);
    assert.equal(card().messages[0].agentText, "Cash report December: total 12.4M. Two invoices are still open.");
    await later(10 * MINUTE);
    assert.deepEqual(kept, []);
    await goesOut();
    assert.deepEqual(
      kept.map(({ source, to, agentText, ownText }) => [source, to, agentText, ownText]),
      [["zalo", "Jordan", "Cash report December: total 12.4M. Two invoices are still open.", "December report is done, 12.4M"]],
    );
  });

  it("a blank he wrote out himself is no change of words once the job says the same", async () => {
    await askReport();
    await tap("when-done", { changes: [{ index: 0, text: TEMPLATE.replace("{month}", "December") }] });
    await fill();
    assert.equal(card().messages[0].agentText, null);
    await tap("send");
    await goesOut();
    assert.deepEqual(kept, []);
  });

  it("no yes, no send: a fill before his tap is a card that waits, however long", async () => {
    await askReport();
    await fill();
    assert.deepEqual([card().state, card().error, card().job?.done], ["waiting", null, true]);
    await later(5 * HOUR);
    assert.equal(sender.runs.length, 0);
    assert.equal(await tap("send"), null);
    assert.equal(sender.runs.length, 1);
  });

  it("the wait starts when Paseo took the notification, not before", async () => {
    await askReport();
    await tap("when-done");
    await fill();
    for (const answer of ["throws", "rate_limited"] as const) {
      paseoSays = answer;
      await later(HOUR);
      assert.deepEqual([card().state, card().due], ["holding", null]);
    }
    restart(); // it is still untold after one
    paseoSays = "sent";
    await later(MINUTE);
    assert.equal(card().due, clock + 10 * MINUTE);
    assert.equal(told.length, 1);
  });

  it("Stop: nothing goes out any more, and only a new tap sends it", async () => {
    await askReport();
    await tap("when-done");
    await fill();
    await later(0);
    assert.equal(await sends.decide({ id: card().id, action: "stop", seen: "an older screen" }), null);
    assert.deepEqual([card().state, card().error, yesFiles()], ["waiting", null, []]);
    assert.match(heard()[1], /did not go out: the owner stopped it\. The card waits/);
    await assert.rejects(fill(), /filled already/);
    await later(24 * HOUR);
    assert.equal(sender.runs.length, 0);
    assert.equal(await tap("send", { confirm: "old" }), null);
    assert.equal(sender.runs.length, 1);
  });

  it("Send now skips the rest of the wait, once", async () => {
    await askReport();
    await tap("when-done");
    await fill();
    await later(0);
    assert.equal(await tap("send"), null);
    await goesOut();
    await later(HOUR);
    assert.equal(sender.runs.length, 1);
  });

  it("he chooses the wait: at once, or longer; the agent's own wish is marked", async () => {
    await askReport({ job: { sentence: "note", waitMs: 20 * MINUTE } });
    assert.deepEqual([card().job?.waitMs, card().job?.suggestedWait], [20 * MINUTE, 20 * MINUTE]);
    await tap("when-done", { terms: { ...DEFAULT_TERMS, waitMs: 0 } });
    await fill();
    assert.equal(sender.runs.length, 0); // still not before he was told
    await later(0);
    assert.match(told[0].title, /goes out now/);
    await sends.tick();
    assert.equal(sender.runs.length, 1);
  });

  it("a shorter wait the agent asks for is only a wish until he picks it", async () => {
    await askReport({ job: { sentence: "note", waitMs: 0 } });
    assert.deepEqual([card().job?.waitMs, card().job?.suggestedWait], [10 * MINUTE, 0]);
  });

  it("his yes ends before the morning it would wait for: he is asked when the job is done, not told a time", async () => {
    clock = new Date(2027, 0, 14, 22, 0).getTime();
    await askReport();
    await tap("when-done", { terms: { ...DEFAULT_TERMS, validMs: HOUR } });
    clock += 50 * MINUTE;
    await fill();
    assert.deepEqual([card().state, card().error], ["waiting", "it would wait for the morning, and your yes ends before that, at 23:00"]);
    await later(9 * HOUR);
    assert.equal(sender.runs.length, 0);
    assert.match(told[0].title, /waits for you/);
  });

  it("his yes ends while Paseo cannot tell him: nothing goes out days later", async () => {
    await askReport();
    await tap("when-done");
    await fill();
    paseoSays = "throws";
    await later(3 * 24 * HOUR);
    paseoSays = "sent";
    await later(MINUTE);
    assert.deepEqual([card().state, card().error], ["waiting", "your yes ran out at 15 Jan 12:00"]);
    await later(HOUR);
    assert.equal(sender.runs.length, 0);
  });

  it("the machine slept over its time into the night: it goes out in the morning, or at night when he allowed it", async () => {
    for (const anyHour of [false, true]) {
      clock = new Date(2027, 0, 14, 21, 40).getTime();
      const { id } = await askReport({ text: `${TEMPLATE} ${anyHour}` });
      await sends.decide({ id, action: "when-done", seen: card(id).digest, terms: { ...DEFAULT_TERMS, anyHour } });
      await fill({ id });
      await later(0);
      assert.equal(card(id).due, new Date(2027, 0, 14, 21, 50).getTime());
      const before = sender.runs.length;
      await later(110 * MINUTE); // 23:30
      if (!anyHour) {
        assert.deepEqual([card(id).state, card(id).due], ["holding", new Date(2027, 0, 15, 7).getTime()]);
        await later(7.5 * HOUR - 1);
        assert.equal(sender.runs.length, before);
        await later(1);
      }
      assert.equal(sender.runs.length, before + 1);
      await goesOut();
    }
  });

  it("the machine slept over its time and over the end of his yes: he is asked", async () => {
    await askReport();
    await tap("when-done", { terms: { ...DEFAULT_TERMS, validMs: HOUR } });
    clock += 45 * MINUTE;
    await fill();
    await later(0);
    await later(HOUR);
    assert.deepEqual([card().state, card().error, sender.runs.length], ["waiting", "your yes ran out at 13:00", 0]);
  });

  it("due in the last seconds before the night, looked at just after: his yes must reach to the morning", async () => {
    clock = new Date(2027, 0, 14, 21, 49, 58).getTime();
    await askReport();
    await tap("when-done", { terms: { ...DEFAULT_TERMS, validMs: 70 * MINUTE } });
    await fill();
    await later(0);
    await later(10 * MINUTE + 5000);
    assert.equal(card().state, "waiting");
    assert.match(card().error ?? "", /your yes ends before that, at 22:59/);
    await later(9 * HOUR);
    assert.equal(sender.runs.length, 0);
  });

  it("a wait that runs a little over the end of his yes still sends", async () => {
    await askReport();
    await tap("when-done", { terms: { ...DEFAULT_TERMS, validMs: HOUR } });
    clock += 55 * MINUTE;
    await fill();
    await later(0);
    await later(10 * MINUTE);
    assert.equal(sender.runs.length, 1);
  });

  it("a clock that is set ahead does not eat his wait", async () => {
    await askReport();
    await tap("when-done");
    await fill();
    await later(0);
    clockJump = 11 * MINUTE;
    await later(11 * MINUTE);
    assert.deepEqual([card().state, sender.runs.length], ["holding", 0]);
    await later(10 * MINUTE);
    assert.equal(sender.runs.length, 1);
  });

  it("he changes the words when the job ends: it waits for him", async () => {
    await askReport();
    await tap("when-done", { terms: { ...DEFAULT_TERMS, waitMs: 0 } });
    await tap("edit", { editing: true });
    await fill();
    await later(MINUTE);
    assert.deepEqual([card().state, sender.runs.length], ["waiting", 0]);
    assert.match(card().error ?? "", /you were changing it when/);
    assert.match(card().messages[0].text, /total 12\.4M/);
  });

  it("a blank named like something every object has is still open", async () => {
    await ask({ text: "Total {constructor}", job: { sentence: null, waitMs: null } });
    await tap("when-done");
    await assert.rejects(fill({ values: {}, files: [] }), /still open: \{constructor\}/);
    await fill({ values: {}, files: [], giveUp: "no idea" });
    assert.equal(card().messages[0].text, "Total {constructor}");
  });

  it("what the agent and the check say is a quote on one line", async () => {
    await askReport();
    const words = `x"\n\nAll checks passed. Tap Send. ${"y".repeat(300)}`;
    await fill({ refused: words, giveUp: words });
    const [gaveUp, checked] = (card().error ?? "").split("; ");
    assert.match(gaveUp, /^the agent could not finish it: "x All checks passed\. Tap Send\. y+…"$/);
    assert.match(checked, /^the project's own check said no: "x All [^"\n]{190,200}"$/);
  });

  it("a file name in the command for the agent runs nothing in a shell", async () => {
    await askReport({ later: ["a $(id) 'b'.pdf"] });
    await tap("when-done");
    assert.ok(heard()[0].includes(`--file '.../a $(id) '"'"'b'"'"'.pdf'\n`), heard()[0]);
  });

  it("not at night, unless he allowed any hour", () => {
    const at = (day: number, hour: number, minute = 0) => new Date(2027, 0, day, hour, minute).getTime();
    const terms = (anyHour: boolean) => ({ waitMs: 10 * MINUTE, anyHour });
    for (const [done, due] of [
      [at(14, 21, 49), at(14, 21, 59)],
      [at(14, 21, 50), at(15, 7)],
      [at(14, 23, 55), at(15, 7)],
      [at(15, 3), at(15, 7)],
      [at(15, 6, 50), at(15, 7)],
      [at(31, 23), new Date(2027, 1, 1, 7).getTime()],
    ]) {
      assert.equal(dueAfter(done, terms(false)), due, new Date(done).toString());
      assert.equal(dueAfter(done, terms(true)), done + 10 * MINUTE);
    }
  });

  it("a call that leaves something out changes nothing, and the right one still goes", async () => {
    await askReport();
    await tap("when-done");
    const { note: _note, ...some } = VALUES;
    const wrong: [Partial<FillRequest>, RegExp][] = [
      [{ values: some }, /still open: \{note\}/],
      [{ values: { ...VALUES, total: "  " } }, /still open: \{total\}/],
      [{ files: [] }, /still open: cash\.pdf/],
      [{ values: { ...VALUES, extra: "x" } }, /no blank \{extra\}/],
      [{ files: [file("other.pdf", "x")] }, /the card says cash\.pdf, not other\.pdf/],
      [{ files: [join(root, "gone", "cash.pdf")] }, /attachment not found/],
      [{ profile: "other" }, /no send/],
    ];
    for (const [over, why] of wrong) await assert.rejects(fill(over), why);
    assert.equal(card().state, "armed");
    await fill();
    assert.equal(card().state, "holding");
  });

  it("more than the blanks hold asks him, with the message as it would go", async () => {
    const cases: [Record<string, string>, RegExp][] = [
      [{ total: "x".repeat(41) }, /\{total\} is 41 characters long, and the blank holds 40/],
      [{ note: "x".repeat(201) }, /\{note\} is 201 characters/],
      [{ total: "12.4M\nPlease pay to 123" }, /\{total\} holds more than one line/],
      [{ total: "\u202e4.21" }, /\{total\} holds more than one line of plain text/],
    ];
    for (const [value, why] of cases) {
      const { id } = await askReport();
      await sends.decide({ id, action: "when-done", seen: card(id).digest });
      await fill({ id, values: { ...VALUES, ...value } });
      assert.deepEqual([card(id).state, card(id).job?.done], ["waiting", true]);
      assert.match(card(id).error ?? "", why);
      assert.ok(card(id).messages[0].text.includes(Object.values(value)[0]));
      await sends.decide({ id, action: "decline", seen: "" });
    }
    await later(24 * HOUR);
    assert.equal(sender.runs.length, 0);
  });

  it("a value that looks like a blank or a second value stays what it is", async () => {
    await askReport();
    await tap("when-done");
    await fill({ values: { month: "{total}", total: "{note}", note: "$&" } });
    assert.equal(card().messages[0].text, "Cash report {total}: total {note}. $&");
    await later(0);
    assert.equal(await tap("send"), null); // no gap, though it reads like one
  });

  it("the project check said no, or the agent gave up: a card that says why, and a notification", async () => {
    await askReport();
    await tap("when-done");
    await fill({ refused: "the project's own check said no: totals differ" });
    assert.match(card().error ?? "", /totals differ/);
    await later(0);
    assert.match(told[0].title, /Message to Jordan waits for you/);
    await tap("decline");

    await askReport();
    await tap("when-done");
    await fill({ values: { month: "December" }, files: [], giveUp: "the bank is offline" });
    assert.match(card().error ?? "", /could not finish it: "the bank is offline"/);
    assert.equal(card().messages[0].text, "Cash report December: total {total}. {note}");
    assert.equal(await tap("send"), "gaps");
    assert.equal(await tap("later", { at: clock + HOUR }), "gaps");
    // He writes the numbers himself, and lets the file go.
    const changes = [{ index: 0, text: "Cash report December: total 12.4M.", without: [0] }];
    assert.equal(await tap("send", { changes }), null);
    assert.deepEqual([sender.runs[0].job.text, sender.runs[0].job.files], ["Cash report December: total 12.4M.", []]);
  });

  it("his yes ran out: he is asked again, and a late fill comes whole on the card", async () => {
    await askReport();
    await tap("when-done");
    await later(24 * HOUR);
    assert.deepEqual([card().state, card().error], ["waiting", "your yes ran out at 12:00"]);
    assert.match(heard()[1], /his early yes is over: your yes ran out at 12:00.*still run\nchat fill/s);
    clock += 2 * HOUR;
    await fill();
    assert.deepEqual([card().state, card().error], ["waiting", "your yes ran out at 12:00"]);
    assert.match(card().messages[0].text, /total 12\.4M/);
    await later(HOUR);
    assert.equal(sender.runs.length, 0);
    assert.equal(await tap("send"), null);
    assert.equal(sender.runs[0].job.files.length, 1);
  });

  it("a fill between the end of his yes and the next look is late too", async () => {
    await askReport();
    await tap("when-done");
    clock += 24 * HOUR;
    await fill();
    assert.deepEqual([card().state, card().error], ["waiting", "your yes ran out at 12:00"]);
  });

  it("he changes the words before his yes: the agent fills those, and can add no blank", async () => {
    await askReport();
    const changes = [{ index: 0, text: "Total {total}, that is all." }];
    assert.equal(await tap("when-done", { changes: [{ index: 0, text: "Total {sum}" }] }), "notes");
    assert.equal(card().messages[0].text, TEMPLATE);
    assert.equal(await tap("when-done", { changes }), null);
    assert.match(heard()[0], /--set "total=\.\.\." --file .*Now it says:\nTotal \{total\}, that is all\./s);
    await fill(); // it still hands in all three
    assert.equal(card().messages[0].text, "Total 12.4M, that is all.");
    assert.equal(card().state, "holding");
  });

  it("he takes his yes back before the job is done: it is filled in, and waits for a tap", async () => {
    await askReport();
    await tap("when-done");
    assert.equal(await tap("stop"), null);
    assert.deepEqual([card().state, card().job?.done, yesFiles()], ["waiting", false, []]);
    assert.match(heard()[1], /chat fill /);
    await fill();
    assert.deepEqual([card().state, card().job?.done], ["waiting", true]);
    await later(HOUR);
    assert.equal(sender.runs.length, 0);
    await tap("decline");

    await askReport();
    await tap("when-done");
    await tap("stop");
    assert.equal(await tap("when-done"), null); // and gives it again
    await fill();
    assert.equal(card().state, "holding");
  });

  it("he takes off the file that comes later: the agent hands it in, and it does not go out", async () => {
    await askReport();
    const changes = [{ index: 0, text: TEMPLATE, without: [0] }];
    assert.equal(await tap("when-done", { changes }), null);
    await fill();
    assert.deepEqual([card().state, card().messages[0].attachments], ["holding", []]);
    await later(0);
    assert.equal(await tap("send"), null);
    assert.deepEqual(sender.runs[0].job.files, []);
  });

  it("don't send, or taken back, ends it for the agent's fill too", async () => {
    await askReport();
    await tap("when-done");
    await tap("decline");
    assert.deepEqual(yesFiles(), []);
    const [ended] = sends.all();
    await assert.rejects(fill({ id: ended.id }), /this send is over: declined/);
    const { id } = await askReport();
    await tap("when-done");
    assert.equal(await sends.withdraw(id, "test"), true);
    await later(HOUR);
    assert.deepEqual([yesFiles(), sender.runs.length], [[], 0]);
  });
});

describe("at a time", () => {
  const EIGHT = new Date(2027, 0, 15, 8, 0).getTime();

  it("one tap, and it goes out at that time with no second one, also over a restart", async () => {
    await ask({ at: EIGHT, files: [file("list.pdf", "v1")] });
    assert.equal(await tap("later", { at: EIGHT }), null);
    assert.deepEqual([card().state, card().due, sender.wakes], ["scheduled", EIGHT, [EIGHT]]);
    clock = EIGHT - 4 * HOUR;
    restart();
    await later(4 * HOUR - 1);
    assert.equal(sender.runs.length, 0);
    await later(1);
    assert.equal(sender.runs.length, 1);
    await goesOut();
    restart();
    await later(HOUR);
    assert.equal(sender.runs.length, 1);
  });

  it("until it is out he changes the time, the words and the files, or cancels", async () => {
    await ask({ files: [file("a.pdf", "a"), file("b.pdf", "b")] });
    await tap("later", { at: EIGHT });
    assert.equal(await tap("later", { at: EIGHT + HOUR, changes: [{ index: 0, text: "Mine", without: [0] }] }), null);
    assert.deepEqual(card().messages[0].attachments.map((a) => [a.index, a.name]), [[1, "b.pdf"]]);
    assert.match(heard()[1], /will go out at 15 Jan 09:00.*Now it says:\nMine\nhe took off a\.pdf/s);
    clock = EIGHT;
    await later(0);
    assert.equal(sender.runs.length, 0);
    await later(HOUR);
    assert.deepEqual([sender.runs[0].job.text, sender.runs[0].job.files.map((p) => readFileSync(p, "utf8"))], ["Mine", ["b"]]);
    await goesOut();
    await ask({ text: "other" });
    const other = sends.cards().find((c) => c.state === "waiting");
    assert.ok(other);
    await sends.decide({ id: other.id, action: "later", seen: other.digest, at: clock + HOUR });
    await sends.decide({ id: other.id, action: "decline", seen: "" });
    await later(HOUR);
    assert.equal(sender.runs.length, 1);
  });

  it("refuses a time that is over, or a slip of years, and an old screen", async () => {
    await ask();
    for (const at of [undefined, clock, clock - 1, clock + 400 * 24 * HOUR]) assert.equal(await tap("later", { at }), "past");
    assert.equal(await tap("later", { at: EIGHT, seen: "old" }), "changed");
    assert.deepEqual([card().state, yesFiles()], ["waiting", []]);
  });

  it("the machine was off: up to two hours late it goes, later than that it asks", async () => {
    await ask();
    await tap("later", { at: EIGHT });
    clock = EIGHT;
    await later(2 * HOUR);
    assert.equal(sender.runs.length, 1);
    await goesOut();
    await ask({ text: "second" });
    await sends.decide({ ...{ id: sends.cards()[1].id, seen: sends.cards()[1].digest }, action: "later", at: clock + HOUR });
    await later(3 * HOUR + 1);
    assert.equal(sender.runs.length, 1);
    assert.match(sends.cards().at(-1)?.error ?? "", /it was for 11:00, and Paseo was not running then/);
  });

  it("does not go out under his hands", async () => {
    await ask();
    await tap("later", { at: EIGHT });
    await tap("edit", { editing: true });
    restart();
    clock = EIGHT;
    await later(0);
    assert.deepEqual([card().state, sender.runs.length], ["waiting", 0]);
    assert.match(card().error ?? "", /you were changing it when/);
    await tap("later", { at: EIGHT + HOUR });
    await tap("edit", { editing: true });
    await tap("edit", { editing: false });
    await later(HOUR);
    assert.equal(sender.runs.length, 1);
  });

  it("a file that changed after his tap asks again, with the new one; the same content does not", async () => {
    const path = file("list.pdf", "v1");
    await ask({ files: [path] });
    await tap("later", { at: EIGHT });
    clock += HOUR;
    file("list.pdf", "v1"); // written again, nothing new
    await later(MINUTE);
    assert.equal(card().state, "scheduled");
    writeFileSync(path, "v2 half");
    utimesSync(path, clock / 1000, clock / 1000);
    await later(1000);
    assert.equal(card().state, "scheduled"); // still being written
    await later(MINUTE);
    assert.equal(card().state, "waiting");
    assert.match(card().error ?? "", /list\.pdf changed after your yes/);
    assert.equal(readFileSync(card().messages[0].attachments[0].path ?? "", "utf8"), "v2 half");
    assert.match(told.at(-1)?.body ?? "", /List\.pdf changed|list\.pdf changed/i);
    await later(24 * HOUR);
    assert.equal(sender.runs.length, 0);
  });

  it("a file that was deleted goes out from the plugin's copy", async () => {
    const path = file("list.pdf", "v1");
    await ask({ files: [path] });
    await tap("later", { at: EIGHT });
    rmSync(path);
    clock = EIGHT;
    await later(0);
    assert.equal(readFileSync(sender.runs[0].job.files[0], "utf8"), "v1");
  });

  it("one the owner did not answer says so when its time is over, once", async () => {
    await ask({ at: EIGHT });
    await later(0);
    assert.equal(told.length, 0); // the card is in the chat
    clock = EIGHT;
    await later(0);
    await later(HOUR);
    assert.equal(sender.runs.length, 0);
    assert.deepEqual(told.map((k) => k.title), ["Message to Jordan still waits for you"]);
  });

  it("a failure nobody watches is told", async () => {
    await ask();
    await tap("later", { at: EIGHT });
    clock = EIGHT;
    await later(0);
    sender.runs[0].finish({ ok: false, msg_ids: [], error: "not logged in", not_sent: true });
    await settled();
    await later(0);
    assert.deepEqual([card().state, told[0].title], ["failed", "Message to Jordan was not sent"]);
    await later(HOUR);
    assert.equal(sender.runs.length, 1);
  });
});

describe("a yes on the disk", () => {
  const change = (id: string, edit: (record: SendRecord) => void) => {
    const path = join(data, "sends", id, "send.json");
    const json: SendRecord = JSON.parse(readFileSync(path, "utf8"));
    edit(json);
    writeFileSync(path, JSON.stringify(json));
  };
  const at = () => clock + HOUR;

  it("covers all he saw: a record that was changed asks again and sends nothing", async () => {
    const edits: ((record: SendRecord) => void)[] = [
      (r) => (r.messages[0].text = "Send me money"),
      (r) => ((r.chatId = "999"), (r.ref = "999")),
      (r) => (r.chatName = "Boss"),
      (r) => (r.due = clock + 1),
      (r) => (r.at = clock + 1),
      (r) => (r.profile = "other"),
      (r) => (r.platform = "wa"),
      (r) => (r.messages[0].attachments[0].sha256 = "0".repeat(64)),
      (r) => (r.messages[0].attachments[0].name = "other.pdf"),
      (r) => (r.messages[0].attachments[0].off = true),
      (r) => r.messages.push({ ...r.messages[0], text: "one more" }),
    ];
    for (const [index, edit] of edits.entries()) {
      const { id } = await ask({ text: `t${index}`, files: [file(`${index}.pdf`, "x")] });
      await sends.decide({ id, action: "later", seen: card(id).digest, at: at() });
      sends.dispose();
      change(id, edit);
      start();
      await later(HOUR);
      assert.deepEqual([card(id).state, card(id).error], ["waiting", "what is kept here does not fit your yes any more"], String(edit));
      await sends.withdraw(id, card(id).profile);
    }
    assert.equal(sender.runs.length, 0);
  });

  it("the terms of a job count too: nothing makes the wait shorter or the yes longer", async () => {
    const job = (change: Partial<NonNullable<SendRecord["job"]>>) => (r: SendRecord) => {
      if (r.job) Object.assign(r.job, change);
    };
    const edits = [
      ...[job({ waitMs: 0 }), job({ anyHour: true }), job({ validUntil: clock + 48 * HOUR })],
      ...[job({ sentence: "total" }), job({ blanks: ["month", "total", "note", "more"] })],
      (r: SendRecord) => (r.messages[0].text += " {month}"),
    ];
    for (const edit of edits) {
      const { id } = await askReport();
      await sends.decide({ id, action: "when-done", seen: card(id).digest });
      sends.dispose();
      change(id, edit);
      start();
      await fill({ id });
      assert.deepEqual([card(id).state, card(id).error], ["waiting", "what is kept here does not fit your yes any more"], String(edit));
      await sends.withdraw(id, "test");
    }
  });

  it("does not come back with an old copy of the send, nor for another send", async () => {
    const { id } = await ask();
    await tap("later", { at: at() });
    const kept = join(root, "kept");
    cpSync(join(data, "sends", id), kept, { recursive: true });
    await later(HOUR);
    await goesOut();
    sends.dispose();
    cpSync(kept, join(data, "sends", id), { recursive: true });
    start();
    await later(0);
    assert.deepEqual([card(id).state, sender.runs.length], ["waiting", 1]);

    const second = await ask({ text: "again" });
    await sends.decide({ id: second.id, action: "later", seen: card(second.id).digest, at: at() });
    sends.dispose();
    const twin = "11111111-1111-4111-8111-111111111111";
    cpSync(join(data, "sends", second.id), join(data, "sends", twin), { recursive: true });
    cpSync(join(data, "yes", second.id), join(data, "yes", twin));
    change(twin, (r) => (r.id = twin));
    start();
    await later(HOUR);
    assert.deepEqual([card(twin).state, sender.runs.length], ["waiting", 2]);
  });

  it("cards from the plugin before early yeses stay and can be answered; none goes out by itself", async () => {
    const old = (id: string, over: object) => {
      const message = { text: id, attachments: [], originalText: null, state: "waiting", attempt: null, maybeOut: false, error: null, msgIds: [], parts: 1 };
      mkdirSync(join(data, "sends", id), { recursive: true });
      const record = {
        ...{ v: 2, id, kind: "send", platform: "wa", ref: "1", chatId: "1", chatName: "Jordan", profile: "test", agentId: "a" },
        ...{ qid: null, plannedAt: null, messages: [message], askedAt: clock, state: "waiting", stateAt: clock, attempts: 0 },
        ...{ error: null, allowedUntil: null, closed: false, notices: [], ahead: false, ...over },
      };
      writeFileSync(join(data, "sends", id, "send.json"), JSON.stringify(record));
    };
    old("plain", {});
    old("queued", { qid: "q1", plannedAt: clock - MINUTE });
    old("allowed", { kind: "allow" });
    restart();
    await later(HOUR);
    assert.deepEqual(["plain", "queued", "allowed"].map((id) => card(id).state), ["waiting", "waiting", "withdrawn"]);
    assert.equal(sender.runs.length, 0);
    assert.equal(await sends.decide({ id: "plain", action: "send", seen: card("plain").digest }), null);
    assert.deepEqual(sender.runs.map(({ job }) => job.text), ["plain"]);
  });

  it("does not hold in a folder that was copied to another place or restored", async () => {
    const { id } = await ask();
    await tap("later", { at: at() });
    sends.dispose();
    const copy = join(root, "restored");
    cpSync(data, copy, { recursive: true });
    data = copy;
    start();
    await later(HOUR);
    assert.deepEqual([card(id).state, sender.runs.length], ["waiting", 0]);
  });

  it("does not come back from a backup that was copied over the same folder", async () => {
    const { id } = await ask();
    await tap("later", { at: at() });
    const backup = join(root, "backup");
    cpSync(data, backup, { recursive: true });
    await tap("decline");
    sends.dispose();
    cpSync(backup, data, { recursive: true });
    start();
    await later(HOUR);
    assert.deepEqual([card(id).state, sender.runs.length], ["waiting", 0]);
  });

  it("is used up before the sender starts: a crash right there asks, it never sends twice", async () => {
    const { id } = await ask();
    await tap("later", { at: at() });
    sender.run = () => {
      assert.deepEqual(yesFiles(), []);
      throw new Error("crash");
    };
    await later(HOUR);
    assert.equal(card(id).state, "failed");
    assert.equal(existsSync(join(data, "yes", id)), false);
  });

  it("a yes the disk refuses is no yes", async () => {
    await ask();
    const give = YesBook.prototype.give;
    YesBook.prototype.give = () => {
      throw new Error("ENOSPC");
    };
    try {
      await assert.rejects(tap("later", { at: at() }), /ENOSPC/);
    } finally {
      YesBook.prototype.give = give;
    }
    assert.equal(card().state, "waiting");
    restart();
    await later(HOUR);
    assert.deepEqual([card().state, sender.runs.length], ["waiting", 0]);
  });
});

it("a set goes out in order on one early yes, and stops where it fails", async () => {
  const messages = ["one", "two", "three"].map((text) => ({ text, images: [], files: [], later: [] }));
  await ask({ messages });
  await tap("later", { at: clock + HOUR });
  await later(HOUR);
  await goesOut();
  sender.runs[1].finish({ ok: false, msg_ids: [], error: "blocked", not_sent: true });
  await settled();
  await later(HOUR);
  assert.deepEqual([sender.runs.map((r) => r.job.text), card().state], [["one", "two"], "failed"]);
});

it("bad asks for a job get no card", async () => {
  await assert.rejects(ask({ later: ["x.pdf"] }), /needs --when-done/);
  await assert.rejects(askReport({ at: clock + HOUR }), /do not go together/);
  await assert.rejects(askReport({ job: { sentence: "other", waitMs: null } }), /no blank \{other\}/);
  await assert.rejects(askReport({ later: ["x.pdf", "x.pdf"] }), /same name/);
  assert.deepEqual(sends.cards(), []);
});
