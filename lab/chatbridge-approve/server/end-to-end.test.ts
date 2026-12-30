// The real `chat` command, the real loopback server and a stand-in for bin/chatbridge-wa that spends the
// token for the bytes it was given, like the Go sender does. Nothing here can reach a real chat.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test, type TestContext } from "node:test";
import type { SendCard } from "../shared/approval";
import { DEFAULT_TERMS } from "../shared/settings";
import { ChatDeliverer } from "./deliver";
import { startServer } from "./http";
import { Sends } from "./sends";
import { SendStore } from "./store";
import { YesBook } from "./yes";

const CHAT = resolve("../bin/chat");
const JID = "15551234567@s.whatsapp.net";

const FAKE_WA = `#!/usr/bin/env python3
import hashlib, json, os, sys, urllib.request
args = sys.argv[1:]
if args[0] == "status":
    print(json.dumps({"linked": True, "jid": "${JID}", "lid": None, "self": "${JID}"})); sys.exit()
text = sys.stdin.read() if "--text-stdin" in args else ""
def marks(flag):
    paths = [args[i + 1] for i, a in enumerate(args) if a == flag]
    return [{"name": os.path.basename(p), "sha256": hashlib.sha256(open(p, "rb").read()).hexdigest()} for p in paths]
body = {"v": 2, "token": os.environ.get("CHATBRIDGE_SEND_TOKEN", ""), "platform": "wa",
        "chat_id": args[args.index("--to") + 1], "text": text, "images": marks("--image"), "files": marks("--file")}
req = urllib.request.Request("http://127.0.0.1:%s/consume" % os.environ["CHATBRIDGE_APPROVE_PORT"],
                             json.dumps(body).encode(), {"content-type": "application/json"})
ok = json.load(urllib.request.urlopen(req))["ok"]
if ok:
    open(os.path.join(os.environ["CHATBRIDGE_HOME"], "went-out.jsonl"), "a").write(json.dumps({"text": text, "files": body["files"]}) + "\\n")
print(json.dumps({"ok": ok, "msg_id": "ID1" if ok else None, "msg_ids": ["ID1"] if ok else [],
                  "error": None if ok else "send refused", "not_sent": not ok}))
`;

async function setUp(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "chatbridge-e2e-"));
  const project = join(root, "project");
  const home = join(root, "home");
  mkdirSync(project);
  mkdirSync(home);
  const wa = join(root, "fake-wa");
  writeFileSync(wa, FAKE_WA);
  chmodSync(wa, 0o755);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CHATBRIDGE_HOME: home,
    CHATBRIDGE_PROFILES: join(root, "profiles.json"),
    CHATBRIDGE_WA_BIN: wa,
    PASEO_AGENT_ID: "agent-1",
  };
  const profile = { folders: [project], read: {}, send: ["wa:self"] };
  writeFileSync(join(root, "profiles.json"), JSON.stringify({ settings: {}, profiles: { test: profile } }));
  // `clock.ahead` moves the plugin's time, not the sender's.
  const clock = { ahead: 0 };
  const data = join(root, "plugin");
  const sends = new Sends(new SendStore(data), new YesBook(data), new ChatDeliverer(CHAT), {
    ...{ tokenTtlMs: 60_000, keepMs: 24 * 3600_000 },
    terms: () => ({ ...DEFAULT_TERMS, anyHour: true }),
    now: () => Date.now() + clock.ahead,
    uptime: () => Date.now() + clock.ahead,
    keepEdit: () => {},
  });
  const server = await startServer(sends, 0);
  env.CHATBRIDGE_APPROVE_PORT = String(server.port);
  Object.assign(process.env, env); // what `chat deliver` inherits from the plugin
  t.after(async () => {
    sends.dispose();
    await server.close();
    rmSync(root, { recursive: true, force: true });
  });
  return {
    root,
    sends,
    clock,
    async chat(...args: string[]) {
      const child = execFile(CHAT, args, { env, cwd: project });
      let out = "";
      child.stdout?.on("data", (chunk: string) => (out += chunk));
      child.stderr?.on("data", (chunk: string) => (out += chunk));
      const [code] = await once(child, "close");
      return { code: Number(code), out };
    },
    wentOut(): unknown[] {
      try {
        return readFileSync(join(home, "went-out.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l) as unknown);
      } catch {
        return [];
      }
    },
    until(state: SendCard["state"]) {
      const { promise, resolve: done } = Promise.withResolvers<SendCard>();
      const look = () => {
        const card = sends.cards().find((c) => c.state === state);
        if (card) done(card);
      };
      const stop = sends.subscribe(look);
      look();
      return promise.finally(stop);
    },
  };
}

test("chat send asks, the tap sends the owner's words, chat sends tells", async (t) => {
  const e2e = await setUp(t);
  const report = join(e2e.root, "report.txt");
  writeFileSync(report, "what he saw");
  const asked = await e2e.chat("send", "wa:self", "--text", "my words", "--file", report);
  assert.equal(asked.code, 0, asked.out);
  assert.match(asked.out, /^NOT SENT YET/);
  assert.deepEqual(e2e.wentOut(), []);
  writeFileSync(report, "changed after the ask");

  const card = await e2e.until("waiting");
  assert.equal(await e2e.sends.decide({ id: card.id, action: "send", seen: card.digest, changes: [{ index: 0, text: "his words" }] }), null);
  await e2e.until("sent");
  const sha256 = createHash("sha256").update("what he saw").digest("hex");
  assert.deepEqual(e2e.wentOut(), [{ text: "his words", files: [{ name: "report.txt", sha256 }] }]);
  assert.match((await e2e.chat("sends", card.id)).out, /sent\nthe owner changed the text\. Yours:\nmy words\nHis:\nhis words/);
});

test("line breaks and empty lines arrive as they were written, but for those at the end", async (t) => {
  const e2e = await setUp(t);
  const words = "\nHi Mai,\n\n  the crates left.\n\n\nThanks \nKen";
  assert.equal((await e2e.chat("send", "wa:self", "--text", `${words}\n\n`)).code, 0);
  const card = await e2e.until("waiting");
  assert.equal(card.messages[0].text, words);
  assert.equal(await e2e.sends.decide({ id: card.id, action: "send", seen: card.digest }), null);
  await e2e.until("sent");
  assert.deepEqual(e2e.wentOut(), [{ text: words, files: [] }]);
});

test("a note in the text goes to the agent, and the agent's edit goes to the card", async (t) => {
  const e2e = await setUp(t);
  const ask = ["send", "wa:self", "--text", "The crates left."];
  await e2e.chat(...ask);
  const card = await e2e.until("waiting");
  const edit = ["sends", "edit", card.id, "--text-file", join(e2e.root, "edit.txt")];
  writeFileSync(join(e2e.root, "edit.txt"), "The crates left today.\n");
  assert.match((await e2e.chat(...edit)).out, /edit refused: the owner does not wait/);
  const changes = [{ index: 0, text: "The crates left. {say when}" }];
  assert.equal(await e2e.sends.decide({ id: card.id, action: "send", seen: card.digest, changes }), "notes");
  assert.equal(await e2e.sends.decide({ id: card.id, action: "rewrite", seen: card.digest, changes }), null);
  assert.match((await e2e.chat(...ask)).out, /asked already.*wrote notes to you.*chat sends edit/s);
  assert.match((await e2e.chat(...edit)).out, /^handed in, NOT SENT YET/);
  const back = await e2e.until("waiting");
  assert.deepEqual([back.messages[0].text, e2e.wentOut()], ["The crates left today.", []]);
  assert.equal(await e2e.sends.decide({ id: card.id, action: "send", seen: back.digest }), null);
  await e2e.until("sent");
  assert.deepEqual(e2e.wentOut(), [{ text: "The crates left today.", files: [] }]);
});

test("one tap before the job is done: the filled message and the new file go out after the wait", async (t) => {
  const e2e = await setUp(t);
  const ask = ["send", "wa:self", "--text", "Total {total}", "--file-later", "report.txt", "--when-done", "--wait", "20m"];
  assert.match((await e2e.chat(...ask)).out, /^NOT SENT YET.*chat fill \S+ --set "total=..." --file \.\.\./s);
  const card = await e2e.until("waiting");
  assert.equal(await e2e.sends.decide({ id: card.id, action: "when-done", seen: card.digest }), null);
  assert.match((await e2e.chat(...ask)).out, /^asked already.*said yes ahead/s);
  assert.match((await e2e.chat("fill", card.id, "--set", "total=5")).out, /still open: report\.txt/);
  const report = join(e2e.root, "report.txt");
  writeFileSync(report, "numbers");
  const filled = await e2e.chat("fill", card.id, "--set", "total=5", "--file", report);
  assert.match(filled.out, /^filled: .*goes out by itself/);
  await e2e.sends.ownerTold(card.id);
  await e2e.sends.tick();
  assert.deepEqual(e2e.wentOut(), []);
  e2e.clock.ahead = 20 * 60_000;
  await e2e.sends.tick();
  await e2e.until("sent");
  await e2e.sends.tick();
  assert.deepEqual(e2e.wentOut(), [{ text: "Total 5", files: [{ name: "report.txt", sha256: createHash("sha256").update("numbers").digest("hex") }] }]);
});

test("the project's own check stops a tapped send, and the card says why", async (t) => {
  const e2e = await setUp(t);
  const report = join(e2e.root, "report.txt");
  const hook = join(e2e.root, "project", ".chatbridge-pre-send");
  writeFileSync(report, "numbers");
  assert.equal((await e2e.chat("send", "wa:self", "--file", report)).code, 0);
  writeFileSync(hook, '#!/bin/sh\necho "report not checked" >&2\nexit 1\n');
  chmodSync(hook, 0o755);
  const card = await e2e.until("waiting");
  assert.equal(await e2e.sends.decide({ id: card.id, action: "send", seen: card.digest, changes: [{ index: 0, text: "his words" }] }), null);
  const failed = await e2e.until("failed");
  assert.equal(failed.error, "the project's own check said no: report not checked");
  assert.deepEqual(e2e.wentOut(), []);
  assert.match(e2e.sends.untold()[0]?.notice.text ?? "", /was NOT sent: the project's own check/);

  writeFileSync(hook, "#!/bin/sh\nexit 0\n");
  assert.equal(await e2e.sends.decide({ id: card.id, action: "send", seen: failed.digest }), null);
  await e2e.until("sent");
  assert.equal(e2e.wentOut().length, 1);
});

test("a send at a time: one tap, and the project's own check still has its say then", async (t) => {
  const e2e = await setUp(t);
  const report = join(e2e.root, "report.txt");
  const hook = join(e2e.root, "project", ".chatbridge-pre-send");
  writeFileSync(report, "numbers");
  const at = new Date(Date.now() + 3600_000).toLocaleString("sv-SE").slice(0, 16);
  assert.match((await e2e.chat("send", "wa:self", "--text", "the report", "--file", report, "--at", at)).out, /^NOT SENT YET.*The card proposes/s);
  const card = await e2e.until("waiting");
  assert.ok(card.at !== null);
  assert.equal(await e2e.sends.decide({ id: card.id, action: "later", seen: card.digest, at: card.at }), null);
  assert.match((await e2e.chat("sends", card.id)).out, /approved, goes out /);
  writeFileSync(hook, '#!/bin/sh\necho "report not checked" >&2\nexit 1\n');
  chmodSync(hook, 0o755);
  e2e.clock.ahead = 3600_000;
  await e2e.sends.tick();
  const failed = await e2e.until("failed");
  assert.equal(failed.error, "the project's own check said no: report not checked");
  assert.deepEqual(e2e.wentOut(), []);
});

test("chat send --next: one card, one tap, both arrive in order with their own files", async (t) => {
  const e2e = await setUp(t);
  const [first, second] = ["first.txt", "second.txt"].map((name) => join(e2e.root, name));
  writeFileSync(first, "1");
  writeFileSync(second, "2");
  const hook = join(e2e.root, "project", ".chatbridge-pre-send");
  writeFileSync(hook, `#!/bin/sh\nfor f in "$@"; do basename "$f"; done | tr '\\n' ' ' >> ${e2e.root}/checked\necho >> ${e2e.root}/checked\n`);
  chmodSync(hook, 0o755);
  const asked = await e2e.chat("send", "wa:self", "--text", "one", "--file", first, "--next", "--text", "two\n\nlines", "--file", second);
  assert.equal(asked.code, 0, asked.out);
  assert.match(asked.out, /^NOT SENT YET.*\n.*\n2 messages on one card, in this order/);
  const card = await e2e.until("waiting");
  assert.equal(await e2e.sends.decide({ id: card.id, action: "send", seen: card.digest }), null);
  await e2e.until("sent");
  const sha = (text: string) => createHash("sha256").update(text).digest("hex");
  assert.deepEqual(e2e.wentOut(), [
    { text: "one", files: [{ name: "first.txt", sha256: sha("1") }] },
    { text: "two\n\nlines", files: [{ name: "second.txt", sha256: sha("2") }] },
  ]);
  const checked = readFileSync(join(e2e.root, "checked"), "utf8").trim().split("\n").map((line) => line.trim());
  assert.deepEqual(checked, ["first.txt second.txt", "first.txt second.txt", "second.txt"]);
  assert.match((await e2e.chat("sends", card.id)).out, /sent \(2 messages\)\n1\. sent\n2\. sent/);
});

test("nobody but the card can hand out a token", async (t) => {
  const e2e = await setUp(t);
  await e2e.chat("send", "wa:self", "--text", "x");
  const card = await e2e.until("waiting");
  const child = execFile(CHAT, ["deliver"]);
  child.stdin?.end(
    JSON.stringify({ token: "guess", profile: "test", platform: "wa", ref: JID, chat_id: JID, text: "x", images: [], files: [] }),
  );
  await once(child, "close");
  assert.deepEqual(e2e.wentOut(), []);
  assert.equal(e2e.sends.cards()[0]?.state, "waiting");
  assert.equal((await e2e.chat("sends", "cancel", card.id)).code, 0);
  assert.deepEqual(e2e.sends.cards(), []);
});
