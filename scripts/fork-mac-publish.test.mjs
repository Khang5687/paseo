import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { publishMac, staleMacAssets } from "./fork-mac-publish.mjs";

const tarName = (id) => `Paseo-mac-arm64-${id}.tgz`;

function setup(t, { mac = true } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "fork-mac-publish-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const tarball = path.join(dir, "Paseo-mac-arm64.tgz");
  writeFileSync(tarball, "mac-bytes");
  const feedPath = path.join(dir, "updates.json");
  writeFileSync(
    feedPath,
    JSON.stringify({
      version: 1,
      builds: [
        {
          id: "b3",
          sha: "s3",
          builtAt: "2026-12-04T19:00:00Z",
          changes: [{ pr: 3, title: "Third" }],
          phone: null,
          mac: mac ? { path: tarball } : null,
        },
        {
          id: "b2",
          sha: "s2",
          builtAt: "2026-12-04T18:00:00Z",
          changes: [],
          phone: null,
          mac: null,
        },
      ],
    }),
  );
  return { feedPath, tarball };
}

/** A fake gh over a release whose assets are `assets` (null: no release). Records every call. */
function fakeGh(assets) {
  const calls = [];
  const uploaded = {};
  const gh = (args) => {
    calls.push(args);
    if (args[1] === "view") {
      if (assets === null) throw new Error("gh release view: release not found");
      return JSON.stringify({ assets: assets.map((name) => ({ name })) });
    }
    if (args[1] === "upload") {
      const file = args[3];
      uploaded[path.basename(file)] = { target: file, text: readFileSync(file, "utf8") };
    }
    return "";
  };
  return { gh, calls, uploaded };
}

test("keeps the newest two Mac tarballs and never touches the feed file", () => {
  assert.deepEqual(
    staleMacAssets([
      tarName("a1"),
      tarName("a3"),
      "mac-updates.json",
      tarName("a2"),
      tarName("a3"),
      tarName("a0"),
    ]),
    [tarName("a1"), tarName("a0")],
  );
});

test("first publish creates a prerelease that is not Latest, then uploads the app before the feed", async (t) => {
  const { feedPath } = setup(t);
  const { gh, calls, uploaded } = fakeGh(null);
  const result = await publishMac({ feedPath, id: "b3", gh });

  const create = calls.find((args) => args[1] === "create");
  assert.equal(create[2], "mac-updates");
  assert.ok(create.includes("--prerelease"));
  assert.ok(create.includes("--latest=false"));
  assert.doesNotMatch(create[2], /^(fork-|v|app-v|desktop-v|android-v)/);

  const uploads = calls.filter((args) => args[1] === "upload");
  assert.deepEqual(
    uploads.map((args) => path.basename(args[3])),
    [tarName("b3"), "mac-updates.json"],
  );
  for (const args of uploads) assert.ok(args.includes("--clobber"));
  assert.ok(calls.indexOf(create) < calls.indexOf(uploads[0]));
  assert.equal(uploaded[tarName("b3")].text, "mac-bytes");
  assert.deepEqual(result, {
    published: true,
    created: true,
    asset: tarName("b3"),
    bytes: 9,
    deleted: [],
  });

  const feed = JSON.parse(uploaded["mac-updates.json"].text);
  assert.deepEqual(feed.builds[0].mac, {
    path: tarName("b3"),
    bytes: 9,
    sha256: createHash("sha256").update("mac-bytes").digest("hex"),
  });
  assert.equal(feed.builds[1].mac, null);
});

test("a tarball uploaded ahead is not sent again; the feed that names it is", async (t) => {
  const { feedPath } = setup(t);
  const { gh, uploaded } = fakeGh([tarName("b2"), tarName("b3"), "mac-updates.json"]);
  const result = await publishMac({ feedPath, id: "b3", uploaded: true, gh });
  assert.deepEqual(Object.keys(uploaded), ["mac-updates.json"]);
  assert.equal(JSON.parse(uploaded["mac-updates.json"].text).builds[0].mac.path, tarName("b3"));
  assert.deepEqual(result.deleted, []);
});

test("an existing release is not created again and old tarballs beyond two are deleted", async (t) => {
  const { feedPath } = setup(t);
  const { gh, calls } = fakeGh([tarName("b0"), tarName("b1"), tarName("b2"), "mac-updates.json"]);
  const result = await publishMac({ feedPath, id: "b3", gh });

  assert.equal(
    calls.some((args) => args[1] === "create"),
    false,
  );
  assert.deepEqual(result.deleted, [tarName("b1"), tarName("b0")]);
  const deletes = calls.filter((args) => args[1] === "delete-asset");
  assert.deepEqual(
    deletes.map((args) => args[3]),
    [tarName("b1"), tarName("b0")],
  );
  // The feed goes up before anything is deleted.
  const lastUpload = calls.findLastIndex((args) => args[1] === "upload");
  assert.ok(calls.indexOf(deletes[0]) > lastUpload);
});

test("a failed upload stops the publish before the feed or any delete", async (t) => {
  const { feedPath } = setup(t);
  const calls = [];
  const gh = (args) => {
    calls.push(args[1]);
    if (args[1] === "view") return JSON.stringify({ assets: [{ name: tarName("b1") }] });
    if (args[1] === "upload") throw new Error("gh: HTTP 502");
    return "";
  };
  await assert.rejects(publishMac({ feedPath, id: "b3", gh }), /HTTP 502/);
  assert.deepEqual(calls, ["view", "upload"]);
});

test("a gh failure that is not 'release not found' does not create a release", async (t) => {
  const { feedPath } = setup(t);
  const calls = [];
  const gh = (args) => {
    calls.push(args[1]);
    throw new Error("gh: authentication required");
  };
  await assert.rejects(publishMac({ feedPath, id: "b3", gh }), /authentication/);
  assert.deepEqual(calls, ["view"]);
});

test("a build that offers no Mac app publishes nothing", async (t) => {
  const { feedPath } = setup(t, { mac: false });
  const { gh, calls } = fakeGh(null);
  const result = await publishMac({ feedPath, id: "b3", gh });
  assert.equal(result.published, false);
  assert.deepEqual(calls, []);
});

test("dry run only reads: it logs every write command and the feed", async (t) => {
  const { feedPath } = setup(t);
  const { gh, calls } = fakeGh(null);
  const lines = [];
  await publishMac({ feedPath, id: "b3", gh, dryRun: true, log: (line) => lines.push(line) });
  assert.deepEqual(
    calls.map((args) => args[1]),
    ["view"],
  );
  assert.equal(lines.filter((line) => line.startsWith("gh release create")).length, 1);
  assert.equal(lines.filter((line) => line.startsWith("gh release upload")).length, 2);
  assert.ok(lines.some((line) => line.startsWith("mac-updates.json:")));
});
