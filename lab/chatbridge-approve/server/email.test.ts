// What is special about an email card. All the rest it shares with a chat message, and those tests hold it.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import type { DecideInput, SendCard } from "../shared/approval";
import { DEFAULT_TERMS } from "../shared/settings";
import { bindingOf, type Binding } from "./content";
import type { Deliverer, DeliverJob, DeliverResult } from "./deliver";
import { startServer } from "./http";
import { Knocks, type Knock } from "./knocks";
import { Mailboxes } from "./mailboxes";
import type { OwnerEdit } from "./owner-edits";
import { Sends } from "./sends";
import { SendStore, type SendRecord } from "./store";
import { YesBook } from "./yes";

let root: string;
let sends: Sends;
let server: Awaited<ReturnType<typeof startServer>>;
let runs: { job: DeliverJob; finish(result: DeliverResult | null): void }[];
let learned: OwnerEdit[];

const start = () =>
  new Sends(
    new SendStore(root),
    new YesBook(root),
    {
      run(_dir, _attempt, job) {
        const { promise, resolve } = Promise.withResolvers<DeliverResult | null>();
        runs.push({ job, finish: resolve });
        return { pid: 1, done: promise };
      },
      resume: () => Promise.resolve(null),
      wakeFor() {},
    } satisfies Deliverer,
    { tokenTtlMs: 60_000, keepMs: 3600_000, terms: () => DEFAULT_TERMS, keepEdit: (edit) => learned.push(edit), now: Date.now, uptime: () => performance.now() },
  );

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "cbmail-"));
  [runs, learned] = [[], []];
  mkdirSync(join(root, "mail", "vn"), { recursive: true });
  writeFileSync(join(root, "mail", "vn", "box.json"), JSON.stringify({ address: "shop@example.com", kind: "gmail", signature: { text: "Ken" } }));
  writeFileSync(join(root, "mail", "vn", "card.key"), CARD_KEY);
  sends = start();
  server = await startServer(sends, 0, new Mailboxes(join(root, "mail")));
});
afterEach(async () => {
  sends.dispose();
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

const CARD_KEY = "cd".repeat(32);
const TEXT = "Subject: The price list\n\nHi Mai";
const THREAD = { id: "19a2", from: "Mai", at: 1_798_000_000, text: "Can you send it?" };

async function post(route: string, body: object): Promise<{ status: number; json: Record<string, unknown> }> {
  const res = await fetch(`http://127.0.0.1:${server.port}${route}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: res.status, json: (await res.json()) as Record<string, unknown> };
}

interface Ask {
  text?: string;
  files?: string[];
  images?: string[];
  later?: string[];
  mail?: object;
  over?: object;
}
const ask = ({ text = TEXT, files = [], images = [], later = [], mail = {}, over = {} }: Ask = {}) =>
  post("/send", {
    ...{ v: 5, platform: "email", ref: "vn", chat_id: "shop@example.com", chat_name: null, profile: "test", agent_id: "agent-1", at: null, job: null },
    messages: [{ text, images, files, later }],
    mail: { to: ["mai@example.com"], cc: [], thread: null, ...mail },
    ...over,
  });

const card = (): SendCard => {
  const [one] = sends.cards();
  assert.ok(one);
  return one;
};
const record = (): SendRecord => sends.find(card().id, "test") as SendRecord;
const decide = (action: DecideInput["action"], over: Partial<DecideInput> = {}) => sends.decide({ id: card().id, action, seen: card().digest, knowsMail: true, ...over });
/** What the sender reports, as it was asked to send it. */
const binding = (): Binding => bindingOf(record(), record().messages[0]);
const lastToken = (): string => runs.at(-1)?.job.token ?? "";

function sized(name: string, bytes: number): string {
  const path = join(root, name);
  writeFileSync(path, "");
  truncateSync(path, bytes);
  return path;
}

test("the card shows the box's own address and signature, whatever the agent says", async () => {
  assert.equal((await ask({ mail: { to: ["mai@example.com", "an@example.com"], cc: ["b@example.com"], thread: THREAD } })).status, 200);
  assert.equal(card().chatName, "mai@example.com and 1 more");
  assert.deepEqual(card().messages[0].mail, {
    ...{ from: "shop@example.com", to: ["mai@example.com", "an@example.com"], cc: ["b@example.com"], agentTo: null, agentCc: null },
    ...{ thread: { ...THREAD, at: THREAD.at * 1000 }, signature: { text: "Ken" } },
  });
  for (const over of [{ chat_id: "boss@example.com" }, { ref: "usa" }, { ref: "../mail/vn" }]) assert.equal((await ask({ over })).status, 400);
  assert.match(String((await ask({ over: { ref: "usa" } })).json.error), /it has vn/);
});

test("an ask that is no whole email puts no card up", async () => {
  const bad: [Ask, RegExp][] = [
    [{ text: "Hi Mai" }, /no subject/],
    [{ text: "Subject:  \n\nHi" }, /no subject/],
    [{ text: "Subject: The list" }, /nothing to send/],
    [{ mail: { to: [] } }, /no address/],
    [{ mail: { to: ["Mai <mai@example.com>"] } }, /not an email address/],
    [{ mail: { cc: ["m\u0430i@example.com"] } }, /not an email address/],
    [{ mail: { thread: { ...THREAD, id: "19a2&x" } } }, /Gmail thread/],
    [{ over: { messages: [{ text: TEXT, images: [], files: [], later: [] }, { text: TEXT, images: [], files: [], later: [] }] } }, /own/],
    [{ over: { v: 4 } }, /own/],
    // What the card could not show him.
    [{ text: "Subject: a\u202eb\n\nHi" }, /U\+202E/],
    [{ text: "Subject: a\n\nHi\u{e0041}" }, /U\+E0041/],
    ...["\u200b", "\u3164", "\u115f", "\u034f", "\u{e0101}", "\u{1d173}", "\ud800"].map((sign): [Ask, RegExp] => [{ text: `Subject: a\n\nHi${sign}Mai` }, /nobody can see/]),
    [{ files: [sized("a\u{e0101}.pdf", 1)] }, /plain file name/],
    [{ files: [sized("a\nBcc: b@example.com.pdf", 1)] }, /plain file name/],
    [{ images: [sized("a\u202egnp.png", 1)] }, /plain file name/],
    // No date, and an app could not read the list with it.
    [{ mail: { thread: { ...THREAD, at: 1e306 } } }, /at/],
    [{ over: { at: 1e306 } }, /at/],
  ];
  for (const [what, why] of bad) {
    const { status, json } = await ask(what);
    assert.equal(status, 400, JSON.stringify(what));
    assert.match(String(json.error), why);
  }
  assert.equal(sends.cards().length, 0);
});

test("his yes is good for exactly this From, To, Cc, subject, text, files and thread", async () => {
  const list = join(root, "list.pdf");
  writeFileSync(list, "what he saw");
  await ask({ files: [list], mail: { cc: ["b@example.com"], thread: THREAD } });
  const asked = binding();
  const mail = asked.mail;
  assert.ok(mail);
  const others: Binding[] = [
    { ...asked, mail: { ...mail, from: "usa@example.com" } },
    { ...asked, mail: { ...mail, to: ["boss@example.com"] } },
    { ...asked, mail: { ...mail, to: [...mail.to, "boss@example.com"] } },
    { ...asked, mail: { ...mail, to: [], cc: [...mail.to, ...mail.cc] } },
    { ...asked, mail: { ...mail, cc: [] } },
    { ...asked, mail: { ...mail, thread: null } },
    { ...asked, mail: { ...mail, signature: false } },
    { ...asked, mail: undefined },
    { ...asked, chatId: "usa@example.com" },
    { ...asked, text: asked.text.replace("price list", "prices") },
    { ...asked, text: `${asked.text}!` },
    { ...asked, files: [] },
    { ...asked, files: [{ name: "list.pdf", sha256: "0" }] },
  ];
  for (const other of others) {
    assert.equal(await decide("send"), null);
    assert.equal(sends.consume(lastToken(), other), false, JSON.stringify(other));
    // A wrong try spends it too.
    assert.equal(sends.consume(lastToken(), asked), false);
    runs.at(-1)?.finish({ ok: false, msg_ids: [], error: "refused", not_sent: true });
    await new Promise((resolve) => setImmediate(resolve));
  }
  assert.equal(await decide("send"), null);
  assert.equal(sends.consume(lastToken(), asked), true);
  assert.equal(sends.consume(lastToken(), asked), false);
  assert.deepEqual(runs.at(-1)?.job.mail, { from: "shop@example.com", to: ["mai@example.com"], cc: ["b@example.com"], thread: "19a2", signature: true });
});

test("an app that still draws the card from before emails cannot send one", async () => {
  await ask();
  for (const action of ["send", "later"] as const) assert.equal(await decide(action, { knowsMail: undefined, at: Date.now() + 3600_000 }), "changed");
  assert.equal(runs.length, 0);
  assert.equal(card().state, "waiting");
});

test("a field the plugin does not know is refused, not dropped", async () => {
  await ask();
  await decide("send");
  const { mail, platform, chatId, text, images, files } = binding();
  const body = { v: 2, ref: "vn", token: lastToken(), platform, chat_id: chatId, text, images, files };
  assert.equal((await post("/consume", { ...body, mail: { ...mail, bcc: ["boss@example.com"] } })).status, 400);
  const { ok, proof } = (await post("/consume", { ...body, mail })).json;
  assert.equal(ok, true);
  // What `mailboxes.is_from_card` holds it against.
  assert.equal(proof, createHmac("sha256", Buffer.from(CARD_KEY, "hex")).update(body.token).digest("hex"));
  // No yes, no proof.
  assert.deepEqual((await post("/consume", { ...body, mail })).json, { ok: false });
});

test("what he changes is what goes out, and the agent hears it", async () => {
  await ask({ mail: { cc: ["b@example.com"] } });
  const changes = [{ index: 0, text: "Subject: Prices\n\nHello Mai", to: ["mai@example.com", "boss@example.com"], cc: [] }];
  assert.equal(await decide("send", { changes }), null);
  const { job, finish } = runs[0];
  assert.deepEqual([job.text, job.mail?.to, job.mail?.cc], ["Subject: Prices\n\nHello Mai", ["mai@example.com", "boss@example.com"], []]);
  assert.equal(sends.consume(job.token, binding()), true);
  finish({ ok: true, msg_ids: ["g1"], error: null, not_sent: false });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(card().state, "sent");
  assert.equal(card().chatName, "mai@example.com and 1 more");
  const said = record().notices.at(-1)?.text ?? "";
  assert.match(said, /to "mai@example\.com and 1 more" by email from shop@example\.com/);
  assert.match(said, /changed To\. You asked for mai@example\.com\. It says mai@example\.com, boss@example\.com\.\nThe owner changed Cc\. You asked for b@example\.com\. It says none\./);
  assert.deepEqual(learned.map(({ source, agentText, ownText }) => [source, agentText, ownText]), [["email", TEXT, "Subject: Prices\n\nHello Mai"]]);
});

test("new addresses alone are no words to learn from, and taken back they are no change", async () => {
  await ask();
  assert.equal(await decide("later", { at: Date.now() + 3600_000, changes: [{ index: 0, text: TEXT, to: ["boss@example.com"], cc: [] }] }), null);
  assert.deepEqual(card().messages[0].mail?.agentTo, ["mai@example.com"]);
  assert.match(record().notices.at(-1)?.text ?? "", /will go out at[^]*changed To/);
  assert.equal(await decide("later", { at: Date.now() + 3600_000, changes: [{ index: 0, text: TEXT, to: ["mai@example.com"], cc: [] }] }), null);
  assert.equal(card().messages[0].mail?.agentTo, null);
  assert.equal(card().chatName, "mai@example.com");
});

test("a change that is no whole email changes nothing and sends nothing", async () => {
  await ask();
  const before = card();
  const bad: [object, string][] = [
    [{ text: "Hi Mai" }, "empty"],
    [{ text: "Subject: \n\nHi Mai" }, "mail"],
    [{ text: TEXT, to: [] }, "mail"],
    [{ text: TEXT, to: ["mia@"] }, "mail"],
    [{ text: TEXT, cc: ["a@example.com\nBcc: b@example.com"] }, "mail"],
  ];
  for (const [change, why] of bad) assert.equal(await decide("send", { changes: [{ index: 0, ...change } as { index: number; text: string }] }), why, JSON.stringify(change));
  assert.deepEqual(card(), before);
  assert.equal(runs.length, 0);
});

test("files over 25 MB together are refused with a line that says so, at the ask and when the job hands them in", async () => {
  const [a, b] = [sized("a.pdf", 13_000_000), sized("b.pdf", 12_000_001)];
  const { status, json } = await ask({ files: [a, b] });
  assert.equal(status, 400);
  assert.equal(json.error, "the files are 25.1 MB together, and an email holds at most 25 MB. Send fewer files, or a link to them");
  assert.equal((await ask({ files: [a, sized("c.pdf", 12_000_000)] })).status, 200);
  await decide("decline");

  await ask({ files: [a], later: ["b.pdf"], over: { job: { sentence: null, wait: null } } });
  const waiting = card();
  await decide("when-done", { terms: DEFAULT_TERMS });
  const fill = (path: string) => post("/fill", { v: 4, profile: "test", id: waiting.id, values: {}, files: [path], refused: null, give_up: null });
  const heavy = await fill(b);
  assert.equal(heavy.status, 400);
  assert.match(String(heavy.json.error), /25\.1 MB together/);
  assert.equal(card().state, "armed"); // his yes stands, and the agent can hand in a smaller one
  sized("b.pdf", 5);
  assert.equal((await fill(b)).status, 200);
  assert.equal(card().state, "holding");
});

test("a lost answer is unclear, says where to look, and nothing goes out again by itself", async () => {
  await ask();
  await decide("send");
  assert.equal(sends.consume(lastToken(), binding()), true);
  runs[0].finish({ ok: false, msg_ids: [], error: "the connection to Google was lost", not_sent: false });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(card().state, "unknown");
  assert.match(record().notices.at(-1)?.text ?? "", /may or may not have gone out[^]*Check the Sent folder of shop@example\.com/);
  await sends.tick();
  assert.equal(await decide("send"), "confirm-again");
  sends.dispose();
  sends = start();
  await sends.tick();
  assert.equal(card().state, "unknown");
  assert.equal(runs.length, 1);
});

test("his note about the subject goes to the agent, whose edit keeps the subject line and never changes who it goes to", async () => {
  await ask();
  assert.equal(await decide("rewrite", { changes: [{ index: 0, text: "Subject: The price list {add the month}\n\nHi Mai" }] }), null);
  assert.match(record().notices.at(-1)?.text ?? "", /Keep the first line, `Subject: \.\.\.`[^]*cannot change To or Cc/);
  const edit = (text: string) => post("/rewrite", { v: 2, profile: "test", id: card().id, message: null, round: 1, text });
  assert.match(String((await edit("Hi Mai")).json.error), /first line has to be the subject/);
  assert.match(String((await edit("Subject: The price list\n\nHi\u200b Mai")).json.error), /U\+200B/);
  assert.equal((await edit("Subject: The price list for December\n\nHi Mai\n")).status, 200);
  assert.equal(card().messages[0].text, "Subject: The price list for December\n\nHi Mai");
  assert.equal(card().state, "waiting");
});

test("a notification names the subject, and a card from before emails still reads", async () => {
  await ask({ over: { agent_id: null } });
  const knocks: Knock[] = [];
  const told = new Knocks(sends, (knock) => (knocks.push(knock), Promise.resolve("sent" as const)));
  await ask({ text: "Subject: Second\n\nHi", over: { agent_id: null } });
  await told.flush();
  assert.deepEqual(knocks.map(({ title, body }) => [title, body]), [["Email to mai@example.com waits for you", '"Second" It goes out when you tap Send.']]);
  const old = structuredClone(record()) as unknown as { messages: { mail?: unknown }[] };
  delete old.messages[0].mail;
  new SendStore(root).save(old as unknown as SendRecord);
  assert.equal(new SendStore(root).load().find(({ id }) => id === record().id)?.messages[0].mail, null);
});

test("emoji and other scripts pass, and a hidden sign he pasted himself does not hold up the job", async () => {
  assert.equal((await ask({ text: "Subject: Chào chị \u{1f468}\u200d\u{1f469}\u200d\u{1f467}\n\nCảm ơn \u2764\ufe0f {total}", over: { job: { sentence: null, wait: null } } })).status, 200);
  const changes = [{ index: 0, text: "Subject: Chào chị\n\nCảm\u200b ơn {total}" }];
  assert.equal(await decide("when-done", { terms: DEFAULT_TERMS, changes }), null);
  const { status } = await post("/fill", { v: 4, profile: "test", id: card().id, values: { total: "17" }, files: [], refused: null, give_up: null });
  assert.equal(status, 200);
  assert.equal(card().state, "holding");
});

test("a line break never gets into the subject, also not with a job's words", async () => {
  await ask({ text: "Subject: Offer {number}\n\nHi {name}", over: { job: { sentence: null, wait: null } } });
  const { id } = card();
  const fill = (number: string) => post("/fill", { v: 4, profile: "test", id, values: { number, name: "Mai" }, files: [], refused: null, give_up: null });
  assert.match(String((await fill("17\nBcc: boss@example.com")).json.error), /subject of an email is one line/);
  assert.match(String((await fill("17\u2066")).json.error), /U\+2066/);
  assert.equal(card().job?.done, false);
  assert.equal((await fill("17")).status, 200);
  assert.equal(card().messages[0].text, "Subject: Offer 17\n\nHi Mai");
});
