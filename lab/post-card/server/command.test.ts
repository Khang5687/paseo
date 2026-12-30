import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { URL, fileURLToPath } from "node:url";
import { startServer } from "./http";
import { Posts } from "./posts";
import { PostStore } from "./store";

const COMMAND = fileURLToPath(new URL("../../../libexec/agent-home-post", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "post-command-"));
const posts = new Posts(new PostStore(join(dir, "data")), { readyMs: 1e7, postingMs: 1e7, lateMs: 1e7, keepMs: 1e9, keepEdit: () => {}, now: Date.now });
let server: Awaited<ReturnType<typeof startServer>>;
before(async () => {
  server = await startServer(posts, 0);
});
after(async () => {
  posts.dispose();
  await server.close();
});

/** Runs `agent-home post ...` as an agent does. */
function post(...args: string[]): Promise<{ code: number; out: string }> {
  const env = { ...process.env, POST_CARD_PORT: String(server.port), PASEO_AGENT_ID: "agent-1" };
  return new Promise((resolve) => {
    execFile("python3", [COMMAND, ...args], { env, cwd: dir }, (err, stdout, stderr) =>
      resolve({ code: err ? 1 : 0, out: stdout + stderr }),
    );
  });
}
const file = (name: string, text: string): string => {
  writeFileSync(join(dir, name), text);
  return name;
};
const seen = (id: string): string => posts.cards().find((card) => card.id === id)?.digest ?? "";

test("from the ask to the link, every byte of the text stays, but for white space at its end", async () => {
  const text = "Copy it to /sdcard/armbat/Android/obb/<package name>/\r\n  two  spaces, “quotes”, ế, 🎮 [B]bold[/B]\n\nend";
  const ask = await post("ask", "--site", "xda", "--page", "https://xdaforums.com/t/a.1/", "--to", "yaros1av", "--their-words", file("them.txt", "Hi\n"), "--text-file", file("reply.md", `${text} \n\n`), "--image", file("a.png", "x"), "--not-before", "+3h");
  assert.match(ask.out, /^NOT POSTED/);
  const [record] = posts.list();
  assert.ok(record?.notBefore && record.notBefore > Date.now() + 10_000_000);
  assert.equal(record.text, text);
  const { id } = record;
  assert.equal((await post("take", id, "--out", "early")).code, 1);
  record.notBefore = null;
  assert.equal(posts.decide({ id, action: "post", seen: seen(id) }), null);
  assert.equal((await post("take", id, "--out", "out")).code, 0);
  assert.equal(readFileSync(join(dir, "out/post.txt"), "utf8"), text);
  assert.equal(readFileSync(join(dir, "out/1-a.png"), "utf8"), "x");
  assert.equal((await post("take", id, "--out", "again")).code, 1);
  const done = await post("done", id, "--link", "https://xdaforums.com/t/a.1/post-3", "--read-back", file("page.txt", `${text}\n[ATTACH type="full"]1[/ATTACH]`));
  assert.match(done.out, /is out, with exactly his words/);
  const again = await post("ask", "--site", "xda", "--page", "https://xdaforums.com/t/a.1/", "--to", "yaros1av", "--their-words", "them.txt", "--text-file", "reply.md", "--image", "a.png");
  assert.match(again.out, /is out already/);
});

test("the agent hands in its edit after his notes, and nothing goes out", async () => {
  const { id } = posts.ask({ site: "xda", to: null, where: null, page: "https://xdaforums.com/", title: null, theirWords: null, liveText: null, text: "Hello", files: [], agentId: "agent-1", notBefore: null });
  assert.match((await post("edit", id, "--text-file", file("e.md", "Hello, all"))).out, /does not wait for an edit/);
  assert.equal(posts.decide({ id, action: "change", seen: seen(id), text: "Hello {to all}" }), null);
  assert.match((await post("list")).out, new RegExp(`wrote notes to you.*agent-home post edit ${id} --text-file`));
  assert.match((await post("edit", id, "--text-file", "e.md")).out, /NOT POSTED/);
  assert.deepEqual([posts.find(id)?.state, posts.find(id)?.text], ["waiting", "Hello, all"]);
});

test("it says what is wrong with an ask", async () => {
  const text = ["--text-file", file("t.md", "hello")];
  const xda = ["ask", "--site", "xda", "--page", "https://xdaforums.com/t/a.1/", ...text];
  assert.match((await post(...xda, "--to", "bob")).out, /needs --their-words/);
  assert.match((await post("ask", "--site", "xda", "--page", "https://evil.org/", ...text)).out, /not an https page of xda/);
  assert.match((await post(...xda, "--not-before", "2020-01-01 10:00")).out, /has passed/);
  assert.match((await post("ask", "--site", "github", "--page", "https://github.com/a", ...text, "--not-before", "+1h")).out, /has no use there/);
  assert.match((await post("ask", "--new-version-of", "nope", ...text)).out, /no post nope/);
});

test("no way in here answers a card, and a web page gets nothing", async () => {
  const { id } = posts.ask({ site: "xda", to: null, where: null, page: "https://xdaforums.com/", title: null, theirWords: null, liveText: null, text: "x", files: [], agentId: "agent-1", notBefore: null });
  const knock = (path: string, headers: Record<string, string>): Promise<number> =>
    new Promise((resolve, reject) => {
      const req = request({ port: server.port, host: "127.0.0.1", path, method: "POST", headers }, (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      });
      req.on("error", reject);
      req.end(JSON.stringify({ v: 1, agent_id: "agent-1", id, action: "post", seen: seen(id) }));
    });
  const json = { "content-type": "application/json" };
  for (const path of ["/decide", "/post", "/approve", "/constructor"]) assert.equal(await knock(path, json), 404);
  assert.equal(await knock("/cancel", { ...json, host: "evil.org" }), 403);
  assert.equal(await knock("/cancel", { "content-type": "text/plain" }), 400);
  assert.equal(posts.find(id)?.state, "waiting");
});

test("when Paseo is away it never sends an agent to post twice", async () => {
  const away = (...args: string[]): Promise<string> =>
    new Promise((resolve) => {
      execFile("python3", [COMMAND, ...args], { env: { ...process.env, POST_CARD_PORT: "1" }, cwd: dir }, (_err, stdout, stderr) => resolve(stdout + stderr));
    });
  assert.match(await away("ask", "--site", "xda", "--page", "https://xdaforums.com/", "--text-file", file("t.md", "x")), /Nothing was posted\. Show him/);
  assert.match(await away("take", "ab12", "--out", "gone"), /Do not post\. First run: agent-home post show ab12/);
  for (const args of [["done", "ab12", "--link", "https://xdaforums.com/a", "--read-back", "t.md"], ["failed", "ab12", "why"]]) {
    const out = await away(...args);
    assert.match(out, /was not saved\. Do not post again/);
    assert.doesNotMatch(out, /Nothing was posted/);
  }
});
