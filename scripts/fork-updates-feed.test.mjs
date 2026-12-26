import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import {
  parseChanges,
  publicFeed,
  publishBuild,
  readChanges,
  readFeed,
  recomputeChanges,
  shippedTo,
} from "./fork-updates-feed.mjs";
import {
  array,
  assert as assertProperty,
  constantFrom,
  option,
  nat,
  oneof,
  property,
  record,
  subarray,
} from "./property-tests.mjs";

function mainRepo(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), "fork-updates-feed-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
      cwd: root,
      encoding: "utf8",
    });
  git("init", "--quiet", "-b", "main");
  // Lands one fork PR the way fork-build does: a branch merged with `Merge #N: <title>`.
  const merge = (pr, title, files) => {
    git("checkout", "--quiet", "-b", `pr-${pr}`);
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), content);
    }
    git("add", ".");
    git("commit", "--quiet", "-m", `work on ${pr}`);
    git("checkout", "--quiet", "main");
    git("merge", "--quiet", "--no-ff", `pr-${pr}`, "-m", `Merge #${pr}: ${title}`);
  };
  // Upstream's own line: `count` commits on the `upstream` branch (the last one may set the root
  // package.json version), then merged the way fork-sync does.
  let upstreamCommits = 0;
  const sync = (count, version) => {
    git("checkout", "--quiet", "upstream");
    for (let index = 0; index < count; index += 1) {
      upstreamCommits += 1;
      const file = path.join(root, "packages/server/src/upstream.ts");
      writeFileSync(file, `${upstreamCommits}\n`);
      if (version && index === count - 1) {
        writeFileSync(path.join(root, "package.json"), JSON.stringify({ version }));
      }
      git("add", ".");
      git("commit", "--quiet", "-m", `upstream ${index}`);
    }
    git("checkout", "--quiet", "main");
    git(
      "merge",
      "--quiet",
      "--no-ff",
      "upstream",
      "-m",
      "Merge remote-tracking branch 'upstream/main'",
    );
  };
  const head = () => git("rev-parse", "HEAD").trim();
  writeFileSync(path.join(root, "README.md"), "fork\n");
  mkdirSync(path.join(root, "packages/server/src"), { recursive: true });
  writeFileSync(path.join(root, "packages/server/src/upstream.ts"), "0\n");
  writeFileSync(path.join(root, "package.json"), JSON.stringify({ version: "0.21.6" }));
  git("add", ".");
  git("commit", "--quiet", "-m", "start");
  git("branch", "upstream");
  return { root, merge, sync, head };
}

test("only files an app ships reach it; tests, scripts and docs reach neither", () => {
  assert.deepEqual(shippedTo(["scripts/fork-build.mjs", "packages/app/src/a.test.ts"]), {
    phone: false,
    mac: false,
  });
  assert.deepEqual(shippedTo(["packages/app/e2e/chat.spec.ts", "docs/fork-updates.md"]), {
    phone: false,
    mac: false,
  });
  assert.deepEqual(shippedTo(["scripts/fork-mac-smoke.mjs"]), { phone: false, mac: true });
  assert.deepEqual(shippedTo(["packages/server/src/server/session.ts"]), {
    phone: false,
    mac: true,
  });
  assert.deepEqual(shippedTo(["packages/app/src/app/_layout.tsx"]), { phone: true, mac: true });
});

test("changes are the merged PRs and one line for upstream, not fix-up commits", () => {
  assert.deepEqual(
    parseChanges(
      [
        { subject: "Merge remote-tracking branch 'upstream/main' into sync" },
        { subject: "Merge #244: fork-check runs e2e beside the unit tests" },
        { subject: "fix typo" },
        { subject: "Merge remote-tracking branch 'upstream/main'" },
      ],
      { count: 1, version: null },
    ),
    [
      { pr: null, title: "Original Paseo makers: 1 change" },
      { pr: 244, title: "fork-check runs e2e beside the unit tests" },
    ],
  );
});

test("several upstream merges in one build are one line counting the commits they brought in", (t) => {
  const { root, merge, sync, head } = mainRepo(t);
  merge(1, "Composer keeps drafts", { "packages/app/src/composer.tsx": "a" });
  const base = head();
  sync(3);
  merge(358, "fork-sync runs in the background", { "scripts/fork-sync-bg.mjs": "x" });
  sync(2);
  merge(359, "Remote daemon pin", { "scripts/fork-remote-daemon.sh": "x", "docs/a.md": "x" });
  merge(360, "Update card", { "packages/app/src/update-card.tsx": "x" });
  assert.deepEqual(readChanges({ root, base, sha: head() }), [
    { pr: 360, title: "Update card" },
    { pr: null, title: "Original Paseo makers: 5 changes" },
  ]);
});

test("the upstream line names a new stable version, never a prerelease or an old one", (t) => {
  const { root, sync, head } = mainRepo(t);
  const start = head();
  sync(2, "0.22.0-beta.1");
  const beta = head();
  assert.deepEqual(readChanges({ root, base: start, sha: beta }), [
    { pr: null, title: "Original Paseo makers: 2 changes" },
  ]);
  sync(4, "0.22.0");
  const stable = head();
  assert.deepEqual(readChanges({ root, base: beta, sha: stable }), [
    { pr: null, title: "Original Paseo makers: 4 changes, version 0.22.0" },
  ]);
  sync(1);
  assert.deepEqual(readChanges({ root, base: stable, sha: head() }), [
    { pr: null, title: "Original Paseo makers: 1 change" },
  ]);
  // Without a base (the first record) the count stops at the main the oldest merge landed on.
  assert.deepEqual(readChanges({ root, base: undefined, sha: head() }), [
    { pr: null, title: "Original Paseo makers: 7 changes, version 0.22.0" },
  ]);
});

test("old feed records are recomputed with one upstream line and no script-only PRs", async (t) => {
  const { root, merge, sync, head } = mainRepo(t);
  const feedPath = path.join(root, "..", `${path.basename(root)}-old-updates.json`);
  t.after(() => rmSync(feedPath, { force: true }));
  merge(1, "One", { "packages/app/src/one.tsx": "a" });
  const first = head();
  sync(2);
  sync(1);
  merge(358, "Script only", { "scripts/x.mjs": "x" });
  const second = head();
  const old = (sha, changes) => ({ id: sha, sha, builtAt: "", changes, phone: null, mac: null });
  writeFileSync(
    feedPath,
    JSON.stringify({
      version: 1,
      builds: [
        old(second, [
          { pr: 358, title: "Script only" },
          { pr: null, title: "Upstream Paseo update" },
          { pr: null, title: "Upstream Paseo update" },
        ]),
        old(first, [{ pr: 1, title: "One" }]),
      ],
    }),
  );
  assert.equal(recomputeChanges({ root, feedPath }), 1);
  assert.deepEqual(
    readFeed(feedPath).builds.map((build) => build.changes),
    [[{ pr: null, title: "Original Paseo makers: 3 changes" }], [{ pr: 1, title: "One" }]],
  );
});

test("a build that changed only tests or scripts publishes no app", async (t) => {
  const { root, merge } = mainRepo(t);
  const feedPath = path.join(root, "..", `${path.basename(root)}-updates.json`);
  t.after(() => rmSync(feedPath, { force: true }));
  const apk = path.join(root, "..", `${path.basename(root)}.apk`);
  t.after(() => rmSync(apk, { force: true }));
  writeFileSync(apk, "apk-bytes");
  const copy = (id) => path.join(root, "..", `${path.basename(root)}-${id}.apk`);

  merge(240, "Composer keeps drafts", { "packages/app/src/composer.tsx": "a" });
  const first = await publishBuild({
    root,
    feedPath,
    id: "b1",
    builtAt: "2026-11-29T10:00:00Z",
    apk,
    apkCopy: copy("b1"),
    mac: "/builds/b1/Paseo-mac-arm64.tgz",
  });
  t.after(() => rmSync(copy("b1"), { force: true }));
  assert.equal(first.phone.bytes, "apk-bytes".length);
  assert.ok(existsSync(copy("b1")));

  merge(243, "fork-check names the failing PR", { "scripts/fork-check.mjs": "x" });
  merge(244, "Unit test for the queue", { "packages/app/src/queue.test.ts": "x" });
  const testOnly = await publishBuild({
    root,
    feedPath,
    id: "b2",
    builtAt: "2026-11-30T01:57:50Z",
    apk,
    apkCopy: copy("b2"),
    mac: "/builds/b2/Paseo-mac-arm64.tgz",
  });
  assert.equal(testOnly.phone, null);
  assert.equal(testOnly.mac, null);
  assert.equal(existsSync(copy("b2")), false);
  assert.deepEqual(testOnly.changes, []);

  merge(245, "Update card", { "packages/app/src/update-card.tsx": "x" });
  const appChange = await publishBuild({
    root,
    feedPath,
    id: "b3",
    builtAt: "2026-11-30T08:56:00Z",
    apk,
    apkCopy: copy("b3"),
    mac: "/builds/b3/Paseo-mac-arm64.tgz",
  });
  t.after(() => rmSync(copy("b3"), { force: true }));
  assert.equal(appChange.phone.path, copy("b3"));
  assert.deepEqual(appChange.mac, { path: "/builds/b3/Paseo-mac-arm64.tgz" });
  assert.deepEqual(appChange.changes, [{ pr: 245, title: "Update card" }]);

  const feed = readFeed(feedPath);
  assert.deepEqual(
    feed.builds.map((build) => build.id),
    ["b3", "b2", "b1"],
  );
  assert.equal(JSON.parse(readFileSync(feedPath, "utf8")).version, 1);
});

test("a second build of the same commit adds no record", async (t) => {
  const { root, merge } = mainRepo(t);
  const feedPath = path.join(root, "..", `${path.basename(root)}-updates.json`);
  t.after(() => rmSync(feedPath, { force: true }));
  merge(1, "One", { "packages/server/src/a.ts": "a" });
  const input = {
    root,
    feedPath,
    builtAt: "2026-11-30T00:00:00Z",
    apk: null,
    apkCopy: "",
    mac: null,
  };
  assert.ok(await publishBuild({ ...input, id: "b1" }));
  assert.equal(await publishBuild({ ...input, id: "b2" }), null);
  assert.equal(readFeed(feedPath).builds.length, 1);
});

test("the public Mac feed drops phone fields and local paths and offers only built tarballs", () => {
  const local = {
    version: 1,
    builds: Array.from({ length: 25 }, (_, index) => ({
      id: `b${String(25 - index).padStart(2, "0")}`,
      sha: `sha${25 - index}`,
      builtAt: "2026-12-04T19:23:53.727Z",
      changes: [{ pr: 1, title: `Fix reading /home/k/git/paseo/notes.md` }],
      phone: { path: "/home/k/.paseo-fork-build/x/a.apk", bytes: 1, sha256: "p" },
      mac: { path: "/home/k/.paseo-fork-build/x/Paseo-mac-arm64.tgz" },
    })),
  };
  const feed = publicFeed(local, {
    macAssets: { b25: { name: "Paseo-mac-arm64-b25.tgz", bytes: 7, sha256: "abc" } },
  });
  assert.equal(feed.builds.length, 20);
  assert.deepEqual(feed.builds[0], {
    id: "b25",
    sha: "sha25",
    builtAt: "2026-12-04T19:23:53.727Z",
    changes: [{ pr: 1, title: "Fix reading" }],
    phone: null,
    mac: { path: "Paseo-mac-arm64-b25.tgz", bytes: 7, sha256: "abc" },
  });
  assert.equal(feed.builds[1].mac, null);
  assert.equal(JSON.stringify(feed).includes("/home/"), false);
  assert.equal(JSON.stringify(feed).includes(".apk"), false);
});

test("rule: What's new has one line for everything from upstream, and none for a change that reaches no app", () => {
  const reachesAnApp = [
    "packages/app/src/composer.tsx",
    "packages/server/src/server/session.ts",
    "packages/desktop/src/main.ts",
  ];
  const reachesNone = [
    "scripts/fork-build.mjs",
    "docs/fork-updates.md",
    "packages/app/src/composer.test.tsx",
    ".github/workflows/fork-check.yml",
  ];
  const commit = oneof(
    record({
      title: constantFrom("Update card", "fix(app): Merge upstream/main twice", "Sync: faster"),
      files: subarray([...reachesAnApp, ...reachesNone]),
    }),
    constantFrom(
      "Merge remote-tracking branch 'upstream/main'",
      "Merge remote-tracking branch 'upstream/main' into sync",
    ).map((subject) => ({ subject, upstream: true })),
    constantFrom("fix typo", "Merge branch 'fix/a'").map((subject) => ({ subject })),
  );
  const upstream = record({ count: nat(500), version: option(constantFrom("0.22.0", "1.0.0")) });
  assertProperty(
    property(array(commit, { maxLength: 8 }), upstream, (commits, brought) => {
      const main = commits.map(({ title, ...rest }, index) =>
        title ? { subject: `Merge #${index + 1}: ${title}`, ...rest } : rest,
      );
      const lines = parseChanges(main, brought);
      const ships = (file) => reachesAnApp.includes(file);

      const ours = commits.flatMap(({ title, files }, index) =>
        title && files.some(ships) ? [{ pr: index + 1, title }] : [],
      );
      assert.deepEqual(
        lines.filter(({ pr }) => pr !== null),
        ours,
      );
      const theirs = lines.filter(({ pr }) => pr === null).map(({ title }) => title);
      assert.equal(theirs.length, commits.some((entry) => entry.upstream) ? 1 : 0);
      if (theirs.length > 0) assert.match(theirs[0], new RegExp(`: ${brought.count} change`));
    }),
  );
});
