// Fork-only (Khang5687/paseo); never upstreamed.
// The fork update feed: after a build of fork main, fork-build.mjs appends one record to
// ~/.paseo-fork-build/updates.json. The daemon on the build host reads it and tells the phone and
// the Mac window that a newer build is ready (packages/server/src/server/fork-updates/). See
// docs/fork-updates.md.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  createReadStream,
  existsSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

export const FEED_VERSION = 1;
// Older records are dropped; a device further behind still sees the newest build, with the
// change count of the builds the feed still has.
export const FEED_KEEP = 40;

// What reaches the phone app: its JS bundle and native code.
const PHONE_PATHS = [
  "packages/app/",
  "packages/client/",
  "packages/protocol/",
  "packages/highlight/",
  "packages/plugin/",
  "packages/expo-two-way-audio/",
  "packages/react-native-enriched-markdown/",
  "patches/",
  "package-lock.json",
];
// The Mac app bundle carries the window and the Mac's own daemon, so daemon code counts too.
const MAC_PATHS = [
  ...PHONE_PATHS,
  "packages/desktop/",
  "packages/server/",
  "packages/cli/",
  "packages/relay/",
  "plugins/",
];
// The smoke launch travels in the Mac tarball, so a fix to it is an update a Mac needs.
const MAC_SMOKE = new Set([
  "scripts/fork-mac-smoke.mjs",
  "packages/desktop/e2e/packaged-app-smoke.js",
]);
// Never shipped, wherever they sit: tests, test helpers, docs.
const NOT_SHIPPED = [
  /\.(test|spec)\.[cm]?[jt]sx?$/,
  /\.e2e\.[cm]?[jt]sx?$/,
  /(^|\/)(e2e|__tests__|test-utils|tests?|fixtures)\//,
  /\.md$/,
  /(^|\/)docs\//,
];

/** Which apps a set of changed files reaches. Other scripts, tests and docs reach neither. */
export function shippedTo(files) {
  const shipped = files.filter((file) => !NOT_SHIPPED.some((pattern) => pattern.test(file)));
  const under = (prefixes) =>
    shipped.some((file) => prefixes.some((prefix) => file === prefix || file.startsWith(prefix)));
  return {
    phone: under(PHONE_PATHS),
    mac: under(MAC_PATHS) || files.some((file) => MAC_SMOKE.has(file)),
  };
}

const UPSTREAM_MERGE = /^Merge .*upstream\/main/;

/** The one What's new line for every upstream merge in a build. */
export function upstreamTitle({ count, version }) {
  const what = count === null ? "changes" : `${count} change${count === 1 ? "" : "s"}`;
  return `Original Paseo makers: ${what}${version ? `, version ${version}` : ""}`;
}

/**
 * The changes on fork main's first-parent line, newest first: one per merged PR
 * (`Merge #N: <title>`), and one line for all upstream merges together, where the newest one sits.
 * `commits` are `{ subject, files? }`; a PR whose merge changed only `files` that reach neither app
 * (shippedTo) is left out, and one without `files` is kept. `upstream` is `{ count, version }` for
 * upstreamTitle. Fix-up commits are not changes of their own.
 */
export function parseChanges(commits, upstream = { count: null, version: null }) {
  const changes = [];
  let upstreamListed = false;
  for (const { subject, files } of commits) {
    const pr = /^Merge #(\d+): (.+)$/.exec(subject);
    if (pr) {
      const shipped = files ? shippedTo(files) : { phone: true };
      if (shipped.phone || shipped.mac) changes.push({ pr: Number(pr[1]), title: pr[2].trim() });
    } else if (UPSTREAM_MERGE.test(subject) && !upstreamListed) {
      upstreamListed = true;
      changes.push({ pr: null, title: upstreamTitle(upstream) });
    }
  }
  return changes;
}

const STABLE_VERSION = /^\d+\.\d+\.\d+$/;

/**
 * The What's new changes on main's first-parent line from `base` (exclusive; the last 20 commits
 * without one, or when `base` is not behind `sha`) to `sha`. The upstream line counts the
 * upstream commits these merges brought in: non-merge commits reachable from their upstream
 * parents and not from `base` (without a base, not from the main the oldest merge landed on). It
 * names the root package.json version when that moved to a new stable `x.y.z`: upstream tags a
 * release on its release branch, outside upstream/main, and its reconcile PR brings the version
 * to main.
 */
export function readChanges({ root, base, sha }) {
  const has = (commit) =>
    spawnSync("git", ["merge-base", "--is-ancestor", commit, sha], { cwd: root }).status === 0;
  const range = base && has(base) ? [`${base}..${sha}`] : ["--max-count=20", sha];
  const commits = lines(
    git(root, ["log", "--first-parent", "--format=%H%x09%P%x09%s", ...range]),
  ).map((line) => {
    const [hash, parents, ...subject] = line.split("\t");
    return { hash, parents: parents.split(" "), subject: subject.join("\t") };
  });
  for (const commit of commits) {
    if (/^Merge #\d+: /.test(commit.subject) && commit.parents.length > 1) {
      commit.files = lines(git(root, ["diff", "--name-only", commit.parents[0], commit.hash]));
    }
  }
  const merges = commits.filter((commit) => UPSTREAM_MERGE.test(commit.subject));
  if (merges.length === 0) return parseChanges(commits);
  const before = range[0].includes("..") ? base : merges.at(-1).parents[0];
  const count = Number(
    git(root, [
      "rev-list",
      "--count",
      "--no-merges",
      ...merges.flatMap((merge) => merge.parents.slice(1)),
      `^${before}`,
    ]),
  );
  const versionAt = (commit) => {
    const manifest = spawnSync("git", ["show", `${commit}:package.json`], {
      cwd: root,
      encoding: "utf8",
    });
    return manifest.status === 0 ? (JSON.parse(manifest.stdout).version ?? null) : null;
  };
  const version = versionAt(sha);
  const isNew = version && STABLE_VERSION.test(version) && version !== versionAt(before);
  return parseChanges(commits, { count, version: isNew ? version : null });
}

function git(root, args) {
  const result = spawnSync("git", args, { cwd: root, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

function lines(text) {
  return text.split("\n").filter(Boolean);
}

/** A feed with no file, or one this script cannot read, starts empty. */
export function readFeed(feedPath) {
  if (!existsSync(feedPath)) return { version: FEED_VERSION, builds: [] };
  try {
    const feed = JSON.parse(readFileSync(feedPath, "utf8"));
    if (feed?.version === FEED_VERSION && Array.isArray(feed.builds)) return feed;
  } catch {}
  return { version: FEED_VERSION, builds: [] };
}

function writeFeed(feedPath, feed) {
  const partial = `${feedPath}.partial`;
  writeFileSync(partial, `${JSON.stringify(feed, null, 2)}\n`);
  renameSync(partial, feedPath);
}

export function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(file)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => resolve(hash.digest("hex")))
      .on("error", reject);
  });
}

/**
 * What the next feed record holds, for HEAD of `root`: the changes since the feed's newest build,
 * and for each app whether files it ships changed since that app's last published build. A first
 * record publishes both, and so does one whose base commit is no longer behind HEAD (a reset
 * main).
 */
export function planRecord({ root, feed }) {
  const sha = git(root, ["rev-parse", "HEAD"]);
  const has = (commit) =>
    spawnSync("git", ["merge-base", "--is-ancestor", commit, sha], { cwd: root }).status === 0;
  const changedSince = (base) =>
    base && has(base.sha) ? lines(git(root, ["diff", "--name-only", base.sha, sha])) : null;

  const last = feed.builds[0] ?? null;
  const phoneFiles = changedSince(feed.builds.find((build) => build.phone) ?? null);
  const macFiles = changedSince(feed.builds.find((build) => build.mac) ?? null);
  return {
    sha,
    sameAsLast: last?.sha === sha,
    changes: last?.sha === sha ? [] : readChanges({ root, base: last?.sha, sha }),
    phone: phoneFiles === null ? true : shippedTo(phoneFiles).phone,
    mac: macFiles === null ? true : shippedTo(macFiles).mac,
  };
}

// APK copies kept for the newest phone records; older ones are deleted (about 190 MB each).
const KEEP_APKS = 2;

/**
 * Appends a record for a finished build of HEAD. `apk` is the APK this build made and `mac` the
 * Mac tarball, or null when that build failed or was skipped. Each app is published only when
 * files it ships changed; a published APK is copied to `apkCopy`, since the build overwrites the
 * same APK path every time. Returns the record, or null when HEAD was already published.
 */
export async function publishBuild({ root, feedPath, id, builtAt, apk, apkCopy, mac }) {
  const feed = readFeed(feedPath);
  const plan = planRecord({ root, feed });
  if (plan.sameAsLast) return null;
  let phone = null;
  if (plan.phone && apk) {
    copyFileSync(apk, apkCopy);
    phone = { path: apkCopy, bytes: statSync(apkCopy).size, sha256: await sha256File(apkCopy) };
  }
  const record = {
    id,
    sha: plan.sha,
    builtAt,
    changes: plan.changes,
    phone,
    mac: plan.mac && mac ? { path: mac } : null,
  };
  feed.builds = [record, ...feed.builds].slice(0, FEED_KEEP);
  writeFeed(feedPath, feed);
  for (const old of feed.builds.filter((build) => build.phone).slice(KEEP_APKS)) {
    rmSync(old.phone.path, { force: true });
  }
  return record;
}

/**
 * Records where build `id`'s APK is on GitHub (`phone.url`), once
 * scripts/fork-android-publish.mjs uploaded it. The daemon passes it to the phone, which then
 * downloads from GitHub instead of over the chat connection. Returns false when the build is gone
 * from the feed or offers no APK.
 */
export function setPhoneUrl(feedPath, id, url) {
  const feed = readFeed(feedPath);
  const record = feed.builds.find((build) => build.id === id);
  if (!record?.phone) return false;
  record.phone = { ...record.phone, url };
  writeFeed(feedPath, feed);
  return true;
}

// Builds the public Mac feed keeps; older ones are dropped.
export const PUBLIC_FEED_KEEP = 20;

/**
 * The feed another Mac reads from GitHub (`mac-updates.json` on the `mac-updates` release, see
 * scripts/fork-mac-publish.mjs): the newest PUBLIC_FEED_KEEP builds with `id, sha, builtAt, changes`
 * and a `mac` of `{path: <asset name>, bytes, sha256}`. `phone` stays as `null` because
 * parseForkFeed requires the key; no APK, no local path. `macAssets` maps a build id to its
 * published tarball; a build without one has `mac: null`, so only builds whose tarball is still
 * on the release are offered. A `/home/...` path in a change title is cut out.
 */
export function publicFeed(feed, { macAssets, keep = PUBLIC_FEED_KEEP }) {
  return {
    version: FEED_VERSION,
    builds: feed.builds.slice(0, keep).map((build) => {
      const asset = macAssets[build.id];
      return {
        id: build.id,
        sha: build.sha,
        builtAt: build.builtAt,
        changes: build.changes.map((change) => ({
          pr: change.pr,
          title: change.title.replace(/\/home\/\S*/g, "").trim(),
        })),
        phone: null,
        mac: asset ? { path: asset.name, bytes: asset.bytes, sha256: asset.sha256 } : null,
      };
    }),
  };
}

/** The feed path fork-build writes and the daemon reads by default. */
export function defaultFeedPath(home) {
  return path.join(home, ".paseo-fork-build", "updates.json");
}

/**
 * Rewrites every record's `changes` from git with today's rules, each against the record before
 * it, so builds published before a What's new change read the same as new ones. Returns how many
 * records changed.
 */
export function recomputeChanges({ root, feedPath }) {
  const feed = readFeed(feedPath);
  let changed = 0;
  feed.builds = feed.builds.map((build, index) => {
    const changes = readChanges({ root, base: feed.builds[index + 1]?.sha, sha: build.sha });
    if (JSON.stringify(changes) === JSON.stringify(build.changes)) return build;
    changed += 1;
    return { ...build, changes };
  });
  if (changed > 0) writeFeed(feedPath, feed);
  return changed;
}

// node scripts/fork-updates-feed.mjs recompute [feed]: recomputeChanges on the build host's feed.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [command, feedPath = defaultFeedPath(os.homedir())] = process.argv.slice(2);
  if (command !== "recompute") {
    process.stderr.write("usage: node scripts/fork-updates-feed.mjs recompute [feed]\n");
    process.exit(2);
  }
  const changed = recomputeChanges({ root: path.resolve(import.meta.dirname, ".."), feedPath });
  process.stdout.write(`${changed} record(s) rewritten in ${feedPath}\n`);
}
