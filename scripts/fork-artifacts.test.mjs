import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  applyDelta,
  downloadParts,
  keep,
  keptRuns,
  runner,
  writeDelta,
} from "./fork-artifacts.mjs";

const run = runner(() => {});

function folder(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "fork-artifacts-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function serve(t, answer) {
  const server = createServer(answer);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  t.after(() => server.closeAllConnections());
  return `http://127.0.0.1:${server.address().port}/`;
}

function rangeOf(request) {
  const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(request.headers.range);
  return [Number(from), Number(to) + 1];
}

test("a file comes whole over many connections, also when each breaks off once", async (t) => {
  const content = randomBytes(3_000_001);
  const seen = new Set();
  const url = await serve(t, (request, response) => {
    const [from, to] = rangeOf(request);
    const part = content.subarray(from, to);
    response.writeHead(206, { "content-length": part.length });
    if (seen.has(to)) return response.end(part);
    seen.add(to);
    response.write(part.subarray(0, 100_000), () => response.destroy());
  });
  const file = path.join(folder(t), "zip");
  await downloadParts({ address: async () => url, bytes: content.length, file, connections: 7 });
  assert.ok(seen.size > 1);
  assert.ok(readFileSync(file).equals(content));
});

test("an address that is not there yet is asked for again", async (t) => {
  const content = randomBytes(1_000);
  const url = await serve(t, (request, response) => {
    const [from, to] = rangeOf(request);
    response.writeHead(206).end(content.subarray(from, to));
  });
  let asked = 0;
  const address = async () => {
    asked += 1;
    if (asked === 1) throw new Error("HTTP 404");
    return url;
  };
  const file = path.join(folder(t), "zip");
  await downloadParts({ address, bytes: content.length, file });
  assert.ok(readFileSync(file).equals(content));
});

test("a server that keeps refusing fails the download", async (t) => {
  let asked = 0;
  const url = await serve(t, (_request, response) => {
    asked += 1;
    response.writeHead(403).end();
  });
  const file = path.join(folder(t), "zip");
  await assert.rejects(downloadParts({ address: async () => url, bytes: 10, file }), /HTTP 403/);
  assert.equal(asked, 5);
});

test("the next app is made again from its difference to the kept one", async (t) => {
  const dir = folder(t);
  const cache = path.join(dir, "cache");
  const at = (name) => path.join(dir, name);
  const old = randomBytes(2_000_000);
  writeFileSync(at("old.tar"), old);
  writeFileSync(at("new.tar"), Buffer.concat([old.subarray(0, 900_000), Buffer.from("new"), old]));

  assert.deepEqual(keptRuns({ apps: ["mac"], cache }), {});
  await writeDelta({ tar: at("new.tar"), base: at("old.tar"), delta: at("d"), run });
  assert.ok(statSync(at("d")).size < 20_000);
  keep({ app: "mac", run: 5, tar: at("old.tar"), cache });
  assert.deepEqual(keptRuns({ apps: ["mac", "ios"], cache }), { mac: 5 });
  assert.equal(existsSync(at("old.tar")), false);

  const base = path.join(cache, "mac.tar");
  await applyDelta({ tar: at("made.tar"), base, delta: at("d"), run });
  assert.ok(readFileSync(at("made.tar")).equals(readFileSync(at("new.tar"))));
});

test("a difference to another file than the kept one is refused", async (t) => {
  const dir = folder(t);
  const at = (name) => path.join(dir, name);
  writeFileSync(at("old.tar"), randomBytes(500_000));
  writeFileSync(at("other.tar"), randomBytes(500_000));
  writeFileSync(at("new.tar"), readFileSync(at("old.tar")));
  await writeDelta({ tar: at("new.tar"), base: at("old.tar"), delta: at("d"), run });
  const wrong = { tar: at("made.tar"), base: at("other.tar"), delta: at("d"), run };
  await assert.rejects(applyDelta(wrong));
});
