import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  IOS_SOURCE_NAME,
  iosAssetName,
  planIos,
  publishIos,
  sourceVersion,
  staleIosAssets,
} from "./fork-ios-publish.mjs";

const INFO = {
  CFBundleIdentifier: "sh.paseo.debug",
  CFBundleDisplayName: "Paseo",
  CFBundleShortVersionString: "0.14.3",
  CFBundleVersion: "14003999",
  MinimumOSVersion: "16.4",
  NSMicrophoneUsageDescription: "Voice commands.",
  NSCameraUsageDescription: "Pairing QR codes.",
  UIBackgroundModes: ["audio"],
};

/** A repo whose first-parent line is `commits` ([subject, file] pairs, oldest first). Returns shas. */
function repo(t, commits) {
  const root = mkdtempSync(path.join(os.tmpdir(), "fork-ios-publish-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: "t",
        GIT_AUTHOR_EMAIL: "t@t",
        GIT_COMMITTER_NAME: "t",
        GIT_COMMITTER_EMAIL: "t@t",
      },
    }).trim();
  git("init", "-q", "-b", "main");
  const shas = commits.map(([subject, file], index) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), `change ${index}\n`);
    git("add", "-A");
    git("commit", "-q", "-m", subject);
    return git("rev-parse", "HEAD");
  });
  const ipa = path.join(root, "Paseo.ipa");
  writeFileSync(ipa, "ipa-bytes");
  return { root, shas, ipa };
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
      uploaded[path.basename(file)] = readFileSync(file, "utf8");
    }
    return "";
  };
  return { gh, calls, uploaded };
}

test("each build gets its own source version, so BariStore offers Update between fork builds", () => {
  assert.equal(sourceVersion("0.14.3", "2026-12-11T150721Z"), "0.14.3+20261211.150721");
  assert.notEqual(
    sourceVersion("0.14.3", "2026-12-11T150721Z"),
    sourceVersion("0.14.3", "2026-12-11T190002Z"),
  );
  assert.throws(() => sourceVersion("0.14.3", "manual"), /no date and time/);
});

test("the first publish creates the release, uploads the IPA, then the source naming it", async (t) => {
  const { root, shas, ipa } = repo(t, [
    ["Merge #5: Five", "packages/app/a.ts"],
    ["fix-up", "packages/app/b.ts"],
    ["Merge #6: Six /home/k/git/x", "packages/app/c.ts"],
  ]);
  const { gh, calls, uploaded } = fakeGh(null);
  const result = await publishIos({
    root,
    ipa,
    info: INFO,
    build: "2026-12-11T150721Z",
    sha: shas[2],
    builtAt: "2026-12-11T16:00:00.000Z",
    previous: null,
    gh,
  });

  assert.equal(result.created, true);
  const verbs = calls.map((args) =>
    `${args[1]} ${args[1] === "upload" ? path.basename(args[3]) : ""}`.trim(),
  );
  assert.deepEqual(verbs, [
    "view",
    "create",
    `upload ${iosAssetName("2026-12-11T150721Z")}`,
    `upload ${IOS_SOURCE_NAME}`,
  ]);
  const create = calls[1];
  assert.ok(create.includes("--prerelease") && create.includes("--latest=false"));

  const source = JSON.parse(uploaded[IOS_SOURCE_NAME]);
  const [app] = source.apps;
  assert.equal(app.name, "Paseo");
  assert.equal(app.bundleIdentifier, "sh.paseo.debug");
  assert.equal(app.versions.length, 1);
  const [version] = app.versions;
  assert.equal(version.version, "0.14.3+20261211.150721");
  assert.equal(version.buildVersion, "14003999");
  assert.equal(version.minOSVersion, "16.4");
  assert.equal(version.size, Buffer.byteLength("ipa-bytes"));
  assert.equal(version.sha256, createHash("sha256").update("ipa-bytes").digest("hex"));
  assert.match(
    version.downloadURL,
    /\/releases\/download\/ios-updates\/Paseo-ios-2026-12-11T150721Z\.ipa$/,
  );
  assert.equal(version.localizedDescription, "- #6 Six\n- #5 Five");
  assert.deepEqual(app.appPermissions.privacy, {
    NSMicrophoneUsageDescription: "Voice commands.",
    NSCameraUsageDescription: "Pairing QR codes.",
  });
  assert.equal(app.downloadURL, version.downloadURL);
  assert.deepEqual(source.paseoFork, { build: "2026-12-11T150721Z", sha: shas[2] });
});

test("a later publish lists only changes since the published build and keeps the newest two IPAs", async (t) => {
  const { root, shas, ipa } = repo(t, [
    ["Merge #5: Five", "packages/app/a.ts"],
    ["Merge #6: Six", "packages/app/b.ts"],
    ["Merge #7: Seven", "packages/app/c.ts"],
  ]);
  const url = (id) =>
    `https://github.com/Khang5687/paseo/releases/download/ios-updates/${iosAssetName(id)}`;
  const previous = {
    apps: [
      {
        versions: [
          { version: "b", downloadURL: url("b") },
          { version: "a", downloadURL: url("a") },
        ],
      },
    ],
    paseoFork: { build: "b", sha: shas[0] },
  };
  const { gh, calls, uploaded } = fakeGh([iosAssetName("a"), iosAssetName("b"), IOS_SOURCE_NAME]);
  const result = await publishIos({
    root,
    ipa,
    info: INFO,
    build: "c-2026-12-12T010203Z",
    sha: shas[2],
    previous,
    gh,
  });

  assert.equal(result.created, false);
  assert.deepEqual(result.deleted, [iosAssetName("a")]);
  assert.deepEqual(calls.at(-1).slice(0, 4), [
    "release",
    "delete-asset",
    "ios-updates",
    iosAssetName("a"),
  ]);
  const versions = JSON.parse(uploaded[IOS_SOURCE_NAME]).apps[0].versions;
  assert.deepEqual(
    versions.map((v) => v.version),
    ["0.14.3+20261212.010203", "b"],
  );
  assert.equal(versions[0].localizedDescription, "- #7 Seven\n- #6 Six");
});

test("an IPA uploaded ahead is not sent again; the source that names it is", async (t) => {
  const { root, shas, ipa } = repo(t, [["Merge #5: Five", "packages/app/a.ts"]]);
  const { gh, uploaded } = fakeGh([iosAssetName("b-2026-12-12T010203Z"), IOS_SOURCE_NAME]);
  await publishIos({
    root,
    ipa,
    info: INFO,
    build: "b-2026-12-12T010203Z",
    sha: shas[0],
    previous: null,
    uploaded: true,
    gh,
  });
  assert.deepEqual(Object.keys(uploaded), [IOS_SOURCE_NAME]);
});

test("an IPA built ahead waits on the release until main has its commit", async (t) => {
  const { root, shas, ipa } = repo(t, [["Merge #5: Five", "packages/app/a.ts"]]);
  const build = "b-2026-12-12T010203Z";
  const old = [iosAssetName("a-1"), iosAssetName("a-2")];
  const { gh, calls, uploaded } = fakeGh([...old, IOS_SOURCE_NAME]);
  const result = await publishIos({
    root,
    ipa,
    info: INFO,
    build,
    sha: shas[0],
    previous: null,
    isPushed: () => false,
    gh,
  });
  assert.equal(result.published, false);
  assert.deepEqual(Object.keys(uploaded), [iosAssetName(build)]);
  assert.equal(
    calls.some((args) => args[1] === "delete-asset"),
    false,
  );
});

test("publishing the same build twice lists it once", async (t) => {
  const { root, shas, ipa } = repo(t, [["Merge #5: Five", "packages/app/a.ts"]]);
  const build = "b-2026-12-12T010203Z";
  const { gh, uploaded } = fakeGh([iosAssetName(build), IOS_SOURCE_NAME]);
  const once = { root, ipa, info: INFO, build, sha: shas[0], uploaded: true, gh };
  await publishIos({ ...once, previous: null });
  await publishIos({ ...once, previous: JSON.parse(uploaded[IOS_SOURCE_NAME]) });
  assert.equal(JSON.parse(uploaded[IOS_SOURCE_NAME]).apps[0].versions.length, 1);
});

test("an IPA that is not the fork iPhone app is never published", async (t) => {
  const { root, shas, ipa } = repo(t, [["Merge #5: Five", "packages/app/a.ts"]]);
  const { gh, calls } = fakeGh(null);
  await assert.rejects(
    publishIos({
      root,
      ipa,
      info: { ...INFO, CFBundleDisplayName: "Paseo Debug" },
      build: "2026-12-11T150721Z",
      sha: shas[0],
      previous: null,
      gh,
    }),
    /display name Paseo Debug, expected Paseo/,
  );
  assert.deepEqual(calls, []);
});

test("the plan builds only when files the phone app ships changed since the published build", (t) => {
  const { root, shas } = repo(t, [
    ["Merge #5: Five", "packages/app/a.ts"],
    ["Merge #6: docs", "docs/fork-updates.md"],
    ["Merge #7: a test", "packages/app/a.test.ts"],
    ["Merge #8: app", "packages/app/src/x.tsx"],
  ]);
  const at = (sha) => ({ paseoFork: { build: "x", sha } });
  assert.equal(planIos({ root, previous: null, sha: shas[0] }).build, true);
  assert.equal(planIos({ root, previous: at(shas[0]), sha: shas[0] }).build, false);
  assert.equal(planIos({ root, previous: at(shas[0]), sha: shas[2] }).build, false);
  assert.equal(planIos({ root, previous: at(shas[0]), sha: shas[3] }).build, true);
  assert.equal(planIos({ root, previous: at(shas[0]), sha: shas[2], force: true }).build, true);
  // A published commit that is not behind (main was reset) builds again.
  assert.equal(planIos({ root, previous: at(shas[3]), sha: shas[1] }).build, true);
});

test("stale IPAs are every IPA but the newest two; other assets are never touched", () => {
  assert.deepEqual(
    staleIosAssets([
      iosAssetName("2026-12-01T000000Z"),
      iosAssetName("2026-12-03T000000Z"),
      IOS_SOURCE_NAME,
      iosAssetName("2026-12-02T000000Z"),
    ]),
    [iosAssetName("2026-12-01T000000Z")],
  );
});
