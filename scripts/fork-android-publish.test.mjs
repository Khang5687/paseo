import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { publishAndroid, staleAndroidAssets } from "./fork-android-publish.mjs";

const apkName = (id) => `Paseo-android-arm64-${id}.apk`;
const apkUrl = (id) =>
  `https://github.com/Khang5687/paseo/releases/download/android-updates/${apkName(id)}`;

function setup(t, { phone = true } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "fork-android-publish-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const apk = path.join(dir, "Paseo-android-arm64.apk");
  writeFileSync(apk, "apk-bytes");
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
          phone: phone ? { path: apk, bytes: 9, sha256: "x" } : null,
          mac: null,
        },
        {
          id: "b2",
          sha: "s2",
          builtAt: "2026-12-04T18:00:00Z",
          changes: [],
          phone: { path: apk, bytes: 9, sha256: "x" },
          mac: null,
        },
      ],
    }),
  );
  const phoneOf = (id) =>
    JSON.parse(readFileSync(feedPath, "utf8")).builds.find((build) => build.id === id).phone;
  return { feedPath, phoneOf };
}

/** A fake gh over a release whose assets are `assets` (null: no release). Records every call. */
function fakeGh(assets, { onUpload } = {}) {
  const calls = [];
  const uploaded = {};
  const gh = (args) => {
    calls.push(args);
    if (args[1] === "view") {
      if (assets === null) throw new Error("gh release view: release not found");
      return JSON.stringify({ assets: assets.map((name) => ({ name })) });
    }
    if (args[1] === "upload") {
      onUpload?.();
      uploaded[path.basename(args[3])] = readFileSync(args[3], "utf8");
    }
    return "";
  };
  return { gh, calls, uploaded };
}

test("keeps the newest two APKs and ignores other assets", () => {
  assert.deepEqual(
    staleAndroidAssets([apkName("a1"), apkName("a3"), "notes.txt", apkName("a2"), apkName("a0")]),
    [apkName("a1"), apkName("a0")],
  );
});

test("first publish creates a prerelease that is not Latest, uploads the APK, then records its URL", (t) => {
  const { feedPath, phoneOf } = setup(t);
  let urlAtUpload = "unset";
  const { gh, calls, uploaded } = fakeGh(null, {
    onUpload: () => {
      urlAtUpload = phoneOf("b3").url;
    },
  });
  const result = publishAndroid({ feedPath, id: "b3", gh });

  const create = calls.find((args) => args[1] === "create");
  assert.equal(create[2], "android-updates");
  assert.ok(create.includes("--prerelease"));
  assert.ok(create.includes("--latest=false"));
  // android-v* starts the store APK workflow; the tag must stay outside every release pattern.
  assert.doesNotMatch(create[2], /^(fork-|v|app-v|desktop-v|android-v)/);
  assert.equal(uploaded[apkName("b3")], "apk-bytes");
  // The feed names the URL only after the upload: never a file that is not there.
  assert.equal(urlAtUpload, undefined);
  assert.equal(phoneOf("b3").url, apkUrl("b3"));
  assert.equal(phoneOf("b2").url, undefined);
  assert.deepEqual(result, {
    published: true,
    created: true,
    asset: apkName("b3"),
    url: apkUrl("b3"),
    bytes: 9,
    deleted: [],
  });
});

test("an existing release is not created again and APKs beyond two are deleted after the upload", (t) => {
  const { feedPath } = setup(t);
  const { gh, calls } = fakeGh([apkName("b0"), apkName("b1"), apkName("b2")]);
  const result = publishAndroid({ feedPath, id: "b3", gh });
  assert.equal(
    calls.some((args) => args[1] === "create"),
    false,
  );
  assert.deepEqual(result.deleted, [apkName("b1"), apkName("b0")]);
  const upload = calls.findIndex((args) => args[1] === "upload");
  const firstDelete = calls.findIndex((args) => args[1] === "delete-asset");
  assert.ok(firstDelete > upload);
});

test("an APK uploaded ahead is not sent again, unless it is missing from the release", (t) => {
  for (const [assets, uploads] of [
    [[apkName("b2"), apkName("b3")], 0],
    [[apkName("b2")], 1],
  ]) {
    const { feedPath, phoneOf } = setup(t);
    const { gh, calls } = fakeGh(assets);
    publishAndroid({ feedPath, id: "b3", uploaded: true, gh });
    assert.equal(calls.filter((args) => args[1] === "upload").length, uploads);
    assert.match(phoneOf("b3").url, /Paseo-android-arm64-b3\.apk$/);
  }
});

test("a failed upload records no URL, so the phone keeps the daemon download", (t) => {
  const { feedPath, phoneOf } = setup(t);
  const gh = (args) => {
    if (args[1] === "view") return JSON.stringify({ assets: [] });
    if (args[1] === "upload") throw new Error("gh: HTTP 502");
    return "";
  };
  assert.throws(() => publishAndroid({ feedPath, id: "b3", gh }), /HTTP 502/);
  assert.equal(phoneOf("b3").url, undefined);
});

test("a build that offers no APK publishes nothing", (t) => {
  const { feedPath } = setup(t, { phone: false });
  const { gh, calls } = fakeGh(null);
  assert.equal(publishAndroid({ feedPath, id: "b3", gh }).published, false);
  assert.deepEqual(calls, []);
});

test("dry run only reads and leaves the feed alone", (t) => {
  const { feedPath, phoneOf } = setup(t);
  const { gh, calls } = fakeGh(null);
  const lines = [];
  publishAndroid({ feedPath, id: "b3", gh, dryRun: true, log: (line) => lines.push(line) });
  assert.deepEqual(
    calls.map((args) => args[1]),
    ["view"],
  );
  assert.equal(lines.filter((line) => line.startsWith("gh release upload")).length, 1);
  assert.equal(phoneOf("b3").url, undefined);
});
