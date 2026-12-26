import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  ASSETS,
  buildNotes,
  classifyTitle,
  groupChanges,
  nextTag,
  pickAppRecord,
  pickUpstreamVersion,
  releaseMessage,
} from "./fork-release-lib.mjs";
import {
  assert as assertProperty,
  constantFrom,
  integer,
  option,
  property,
  tuple,
} from "./property-tests.mjs";

test("feat and fix prefixes pick the group and are cut off the line", () => {
  assert.deepEqual(classifyTitle("feat(app): Highlight color setting"), {
    group: "features",
    text: "Highlight color setting",
  });
  assert.deepEqual(classifyTitle("fix(server): real-SSH host test ignores the agent"), {
    group: "fixes",
    text: "real-SSH host test ignores the agent",
  });
  assert.deepEqual(classifyTitle("feat!: drop the old queue"), {
    group: "features",
    text: "Drop the old queue",
  });
});

test("every other prefix, and a title with none, is behind the scenes", () => {
  assert.equal(classifyTitle("chore(fork): register #246").group, "other");
  assert.equal(classifyTitle("docs: explain releases").group, "other");
  assert.deepEqual(classifyTitle("Fix prompt-attachments test after upstream merge"), {
    group: "other",
    text: "Fix prompt-attachments test after upstream merge",
  });
});

test("a colon inside a title with no prefix is not read as one", () => {
  assert.deepEqual(classifyTitle("Voice: wake word"), { group: "other", text: "Voice: wake word" });
});

test("only an all-lowercase first word gets a capital", () => {
  assert.equal(
    classifyTitle("fix(app): iOS keyboard covers the composer").text,
    "iOS keyboard covers the composer",
  );
  assert.equal(classifyTitle('feat(voice): say "attach a photo"').text, 'Say "attach a photo"');
});

test("upstream sync entries are not release lines", () => {
  const groups = groupChanges([
    { pr: 3, title: "feat(app): Three" },
    { pr: null, title: "Upstream Paseo update" },
    { pr: 2, title: "fix(app): Two" },
    { pr: 1, title: "refactor(app): One" },
  ]);
  assert.deepEqual(groups, {
    features: [{ pr: 3, text: "Three" }],
    fixes: [{ pr: 2, text: "Two" }],
    other: [{ pr: 1, text: "One" }],
  });
});

test("tags count from 1 per day and skip other days and other kinds of tag", () => {
  const date = new Date(2026, 11, 1, 9, 30);
  assert.equal(nextTag({ date, existing: [] }), "fork-2026.12.01.1");
  assert.equal(
    nextTag({ date, existing: ["fork-2026.12.01.1", "fork-2026.11.30.4", "v0.18.1"] }),
    "fork-2026.12.01.2",
  );
  assert.equal(
    nextTag({ date, existing: ["fork-2026.12.01.9", "fork-2026.12.01.10"] }),
    "fork-2026.12.01.11",
  );
});

test("the upstream version is the newest stable tag close enough to the commit", () => {
  assert.equal(
    pickUpstreamVersion([
      { tag: "v0.18.2", ahead: 18 },
      { tag: "v0.18.1", ahead: 2 },
      { tag: "v0.18.0", ahead: 2 },
      { tag: "v0.17.6", ahead: 2 },
    ]),
    "0.18.1",
  );
  assert.equal(
    pickUpstreamVersion([
      { tag: "v0.10.0", ahead: 2 },
      { tag: "v0.9.12", ahead: 0 },
    ]),
    "0.10.0",
  );
  assert.equal(pickUpstreamVersion([{ tag: "v0.18.2", ahead: 18 }]), null);
  assert.equal(pickUpstreamVersion([{ tag: "v0.19.0-beta.1", ahead: 0 }]), null);
});

test("notes group the PRs, link them, and name the upstream version", () => {
  const notes = buildNotes({
    sha: "24ea2ab2e2d8d98c76c79a2a5381a4ce6bb44942",
    builtAt: "2026-11-30T08:01:01.627Z",
    upstream: "0.18.1",
    changes: [
      { pr: 5, title: "fix(app): Five" },
      { pr: 4, title: "feat(app): Four" },
      { pr: 3, title: "chore: Three" },
    ],
    capped: 0,
  });
  assert.match(
    notes,
    /^Fork build of `main` at `24ea2ab2e`, built 2026-11-30\.\nIncludes upstream Paseo 0\.18\.1\./,
  );
  const order = [
    "## Features",
    "- Four ([#4]",
    "## Bug fixes",
    "- Five ([#5]",
    "## Behind the scenes",
    "- Three ([#3]",
  ];
  let at = -1;
  for (const part of order) {
    const found = notes.indexOf(part);
    assert.ok(found > at, `${part} comes after the previous part`);
    at = found;
  }
  assert.match(notes, /\(https:\/\/github\.com\/Khang5687\/paseo\/pull\/4\)/);
  assert.match(notes, /Linux x64 AppImage\*\*: \*\*Not tested\./);
  assert.match(notes, /Windows x64 installer\*\*: \*\*Not tested\./);
  assert.doesNotMatch(notes, /First fork release/);
});

test("a group with no PRs has no heading, and a capped first release says so", () => {
  const notes = buildNotes({
    sha: "a".repeat(40),
    builtAt: "2026-12-01T00:00:00Z",
    upstream: null,
    changes: [{ pr: 9, title: "fix(app): Nine" }],
    capped: 30,
  });
  assert.doesNotMatch(notes, /## Features/);
  assert.doesNotMatch(notes, /## Behind the scenes/);
  assert.match(notes, /Upstream Paseo version: not found/);
  assert.match(notes, /First fork release: the 30 newest changes are listed/);
});

const builds = [
  { sha: "c", phone: null, mac: null },
  { sha: "b", phone: { path: "/b.apk" }, mac: null },
  { sha: "a", phone: { path: "/a.apk" }, mac: { path: "/a.tgz" } },
];

test("an app file comes from the newest build at or after the target that published it", () => {
  const unchanged = () => true;
  assert.equal(pickAppRecord({ builds, index: 0, app: "phone", unchanged }).build.sha, "b");
  assert.equal(pickAppRecord({ builds, index: 0, app: "phone", unchanged }).exact, false);
  assert.equal(pickAppRecord({ builds, index: 1, app: "phone", unchanged }).exact, true);
  assert.equal(pickAppRecord({ builds, index: 0, app: "mac", unchanged }).build.sha, "a");
});

test("no file is picked when the app's own files changed after the build that published it", () => {
  assert.equal(pickAppRecord({ builds, index: 0, app: "phone", unchanged: () => false }), null);
  assert.equal(
    pickAppRecord({
      builds: [{ sha: "x", phone: null, mac: null }],
      index: 0,
      app: "mac",
      unchanged: () => true,
    }),
    null,
  );
});

test("the message to the starting agent says what to report, or what failed and what is left", () => {
  const ok = releaseMessage({
    result: {
      tag: "fork-2026.12.01.1",
      url: "https://github.com/Khang5687/paseo/releases/tag/fork-2026.12.01.1",
      buildId: "b1",
      sha: "24ea2ab2e2d8d98c76c79a2a5381a4ce6bb44942",
      assets: ["a.apk", "b.tgz"],
    },
    exitCode: 0,
    notifyId: "agent",
    logDir: "/logs",
  });
  assert.match(
    ok,
    /is published: https:\/\/github\.com\/Khang5687\/paseo\/releases\/tag\/fork-2026\.12\.01\.1/,
  );

  const failed = releaseMessage({
    result: { draftTag: "fork-2026.12.01.1", error: "The Windows run failure" },
    exitCode: 1,
    notifyId: "agent",
    logDir: "/logs",
  });
  assert.match(failed, /Reason: The Windows run failure/);
  assert.match(failed, /draft release fork-2026\.12\.01\.1 was left/);
  assert.match(failed, /gh release delete fork-2026\.12\.01\.1/);

  const early = releaseMessage({
    result: { error: "no builds" },
    exitCode: 1,
    notifyId: "agent",
    logDir: "/logs",
  });
  assert.match(early, /Nothing was created on GitHub/);
});

test("the file matchers take what electron-builder names and leave its side files", () => {
  const found = (names) =>
    ASSETS.map((asset) => [asset.key, names.filter((name) => asset.match.test(name))]);
  assert.deepEqual(
    found([
      "Paseo-x86_64.AppImage",
      "Paseo-0.18.1-amd64.deb",
      "Paseo-Setup-0.18.1-x64.exe",
      "Paseo-Setup-0.18.1-x64.exe.blockmap",
      "latest-linux.yml",
      "Paseo-android-arm64.apk",
      "Paseo-mac-arm64.tgz",
    ]),
    [
      ["phone", ["Paseo-android-arm64.apk"]],
      ["mac", ["Paseo-mac-arm64.tgz"]],
      ["linux-appimage", ["Paseo-x86_64.AppImage"]],
      ["linux-deb", ["Paseo-0.18.1-amd64.deb"]],
      ["windows", ["Paseo-Setup-0.18.1-x64.exe"]],
    ],
  );
});

test("rule: every step of a Linux release has 6 GB of memory for Node, whatever shell starts it", (t) => {
  const root = mkdtempSync(path.join(os.tmpdir(), "fork-release-linux-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) => {
    const identity = ["-c", "user.name=t", "-c", "user.email=t@t"];
    return execFileSync("git", ["-C", root, ...identity, ...args], { encoding: "utf8" }).trim();
  };
  git("init", "--quiet");
  git("commit", "--quiet", "--allow-empty", "-m", "main");
  const sha = git("rev-parse", "HEAD");
  mkdirSync(path.join(root, "bin"));
  const seen = path.join(root, "seen");
  // A step that writes down what Node gets in it, and leaves the apps a build would.
  writeFileSync(
    path.join(root, "bin/heavy"),
    `#!/bin/bash
node -e 'console.log(Math.round(require("v8").getHeapStatistics().heap_size_limit / 2 ** 20), process.env.NODE_OPTIONS)' >>${seen}
mkdir -p packages/desktop/release
touch packages/desktop/release/{Paseo-x86_64.AppImage,Paseo-1.0.0-amd64.deb}
`,
    { mode: 0o755 },
  );
  const heap = integer({ min: 512, max: 5000 }).map((mb) => `--max-old-space-size=${mb}`);
  const other = constantFrom("--no-deprecation", "--trace-uncaught", "--stack-trace-limit=50");
  assertProperty(
    property(tuple(option(other), option(heap), option(other)), (parts) => {
      writeFileSync(seen, "");
      const options = parts.filter((part) => part !== null);
      const script = path.join(import.meta.dirname, "fork-release-linux.mjs");
      const result = spawnSync("node", [script, "--sha", sha, "--out", path.join(root, "out")], {
        cwd: root,
        encoding: "utf8",
        env: {
          HOME: root,
          PATH: `${root}/bin:${process.env.PATH}`,
          ...(options.length > 0 && { NODE_OPTIONS: options.join(" ") }),
        },
      });
      assert.equal(result.status, 0, result.stderr);
      const steps = readFileSync(seen, "utf8").trim().split("\n");
      assert.equal(steps.length, 2);
      for (const step of steps) {
        const [limitMb, ...nodeOptions] = step.split(" ");
        assert.ok(Number(limitMb) >= 6000, `a step of this release has ${limitMb} MB`);
        for (const part of options) assert.ok(nodeOptions.includes(part), step);
      }
    }),
    { interruptAfterTimeLimit: 60_000, numRuns: 8 },
  );
});
