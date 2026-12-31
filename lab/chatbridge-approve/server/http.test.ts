import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { ChatDeliverer } from "./deliver";
import { startServer } from "./http";
import { Mailboxes } from "./mailboxes";
import { Sends } from "./sends";
import { SendStore, type SendRecord } from "./store";
import { DEFAULT_TERMS } from "../shared/settings";
import { YesBook } from "./yes";

let root: string;
let sends: Sends;
let server: Awaited<ReturnType<typeof startServer>>;

/** Stands in for `chat deliver`: spends its token with the real endpoint, then answers. */
const FAKE_CHAT = `#!/usr/bin/env node
const { readFileSync } = require("node:fs");
const { createHash } = require("node:crypto");
const { basename } = require("node:path");
const job = JSON.parse(readFileSync(0, "utf8"));
const mark = (p) => ({ name: basename(p), sha256: createHash("sha256").update(readFileSync(p)).digest("hex") });
(async () => {
  if (process.argv[2] !== "deliver") process.exit(9);
  const res = await fetch("http://127.0.0.1:" + process.env.TEST_PORT + "/consume", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ v: 2, token: job.token, platform: job.platform, chat_id: job.chat_id, text: job.text,
      images: job.images.map(mark), files: job.files.map(mark) }),
  });
  const { ok } = await res.json();
  console.log("noise");
  if (job.text === "die") process.exit(1);
  console.log(JSON.stringify({ ok, msg_ids: ok ? ["m1"] : [], error: ok ? null : "refused" }));
})();
`;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "cbhttp-"));
  const chat = join(root, "chat");
  writeFileSync(chat, FAKE_CHAT);
  chmodSync(chat, 0o755);
  sends = new Sends(new SendStore(root), new YesBook(root), new ChatDeliverer(chat), {
    tokenTtlMs: 60_000,
    terms: () => DEFAULT_TERMS,
    keepMs: 60_000,
    now: Date.now,
    uptime: () => performance.now(),
    keepEdit: () => {},
  });
  server = await startServer(sends, 0, new Mailboxes(join(root, "mail")));
  process.env.TEST_PORT = String(server.port);
});
afterEach(async () => {
  sends.dispose();
  await server.close();
  rmSync(root, { recursive: true, force: true });
});

const body = ({ text = "xin chào", files = [], ...over }: Record<string, unknown> = {}) => ({
  v: 4,
  platform: "wa",
  ref: "84368577004@s.whatsapp.net",
  chat_id: "84368577004@s.whatsapp.net",
  chat_name: "Ken",
  profile: "test",
  agent_id: "agent-1",
  at: null,
  job: null,
  messages: [{ text, images: [], files, later: [] }],
  ...over,
});

async function post(path: string, json: unknown) {
  const res = await fetch(`http://127.0.0.1:${server.port}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(json),
  });
  return { status: res.status, reason: res.statusText, json: (await res.json()) as Record<string, any> };
}

async function ended(id: string) {
  const { promise, resolve } = Promise.withResolvers<SendRecord>();
  const check = () => {
    const record = sends.find(id, "test");
    if (record && record.state !== "sending") resolve(record);
  };
  const stop = sends.subscribe(check);
  check();
  const record = await promise;
  stop();
  return record;
}

describe("the loopback door", () => {
  it("answers an ask at once and has no path that answers a card", async () => {
    const asked = await post("/send", body());
    assert.deepEqual([asked.status, asked.json.state], [200, "waiting"]);
    for (const path of ["/decide", "/approve", "/confirm", "/edit", "/cards"]) {
      const res = await post(path, { v: 2, id: asked.json.id, decision: "send", action: "send", text: "x" });
      assert.notEqual(res.status, 200, path);
    }
    assert.equal(sends.find(asked.json.id, "test")?.state, "waiting");
  });

  it("goes out after the tap, through the real sender process", async () => {
    const report = join(root, "report.pdf");
    writeFileSync(report, "v1");
    const { json } = await post("/send", body({ files: [report] }));
    const [card] = sends.cards();
    assert.equal(await sends.decide({ id: json.id, action: "send", seen: card.digest }), null);
    assert.deepEqual([(await ended(json.id)).state, (await ended(json.id)).messages[0].msgIds], ["sent", ["m1"]]);
    const status = await post("/status", { v: 2, profile: "test", id: json.id });
    assert.deepEqual([status.json.sends[0].state, status.json.sends[0].msg_ids], ["sent", ["m1"]]);
  });

  it("a sender that dies after its yes ends unknown", async () => {
    const { json } = await post("/send", body({ text: "die" }));
    await sends.decide({ id: json.id, action: "send", seen: sends.cards()[0].digest });
    assert.equal((await ended(json.id)).state, "unknown");
  });

  it("a sender that is missing ends as not sent", async () => {
    rmSync(join(root, "chat"));
    const { json } = await post("/send", body());
    await sends.decide({ id: json.id, action: "send", seen: sends.cards()[0].digest });
    const record = await ended(json.id);
    assert.equal(record.state, "failed");
    assert.match(record.error ?? "", /could not start/);
  });

  it("tells an older chatbridge to update, in the words it prints", async () => {
    const res = await post("/approve", { platform: "wa", chat_id: "1", text: "x", images: [], files: [], source: "chat send", profile: "test" });
    assert.equal(res.status, 409);
    assert.match(res.reason, /chatbridge is older than the Paseo plugin/);
    assert.equal(sends.cards().length, 0);
  });

  it("refuses another version on every endpoint, and an older sender's yes", async () => {
    for (const [path, version] of Object.entries({ "/send": 4, "/fill": 4, "/status": 2, "/withdraw": 2, "/consume": 2 })) {
      const { v: _v, ...old } = body({ token: "t", id: "x" });
      const res = await post(path, old);
      assert.equal(res.status, 400, path);
      assert.match(res.json.error, new RegExp(`version ${version} here, chatbridge asked in version 1`));
    }
    const ping = await fetch(`http://127.0.0.1:${server.port}/ping`);
    assert.deepEqual(await ping.json(), { ok: true, plugin: "chatbridge-approve", v: 2 });
  });

  it("shows a profile only its own sends", async () => {
    const { json } = await post("/send", body());
    assert.deepEqual((await post("/status", { v: 2, profile: "other", id: json.id })).json.sends, []);
    assert.deepEqual((await post("/status", { v: 2, profile: "other" })).json.sends, []);
    assert.equal((await post("/withdraw", { v: 2, profile: "other", id: json.id })).json.ok, false);
    assert.equal((await post("/withdraw", { v: 2, profile: "test", id: json.id })).json.ok, true);
  });

  it("refuses bad asks: nothing to send, a missing file, a relative path", async () => {
    for (const over of [{ text: " " }, { files: ["/nope/x.pdf"] }, { files: ["x.pdf"] }]) {
      assert.equal((await post("/send", body(over))).status, 400, JSON.stringify(over));
    }
    assert.equal(sends.cards().length, 0);
  });

  it("takes several messages, and tells each one's end", async () => {
    const [one, two] = ["one", "two"].map((text) => ({ text, images: [], files: [], later: [] }));
    const asked = await post("/send", body({ messages: [one, two] }));
    assert.deepEqual([asked.status, asked.json.messages.length], [200, 2]);
    await sends.decide({ id: asked.json.id, action: "send", seen: sends.cards()[0].digest });
    assert.equal((await ended(asked.json.id)).state, "sent");
    const [told] = (await post("/status", { v: 2, profile: "test" })).json.sends;
    assert.deepEqual([told.state, told.msg_ids, told.messages.map((m: { state: string }) => m.state)], ["sent", ["m1", "m1"], ["sent", "sent"]]);
    const bad = [[], Array.from({ length: 21 }, () => one), [one, { ...two, text: " " }], [{ ...one, later: ["../x.pdf"] }]];
    for (const messages of bad) assert.equal((await post("/send", body({ messages }))).status, 400);
    assert.equal(sends.cards().length, 1);
  });

  it("an ask from the chatbridge before early yeses gets no card: its version is refused", async () => {
    const { messages: _messages, ...rest } = body();
    const old = { ...rest, kind: "send", qid: null, planned_at: null, text: "x", images: [], files: [] };
    for (const v of [2, 3]) assert.equal((await post("/send", { ...old, v })).status, 400);
    assert.equal(sends.cards().length, 0);
  });

  it("refuses a page that rebinds its name to the loopback", async () => {
    const status = await new Promise((resolve, reject) => {
      httpRequest({ port: server.port, path: "/ping", headers: { host: "evil.example" } }, (res) => {
        res.resume();
        resolve(res.statusCode);
      })
        .on("error", reject)
        .end();
    });
    assert.equal(status, 403);
  });
});
