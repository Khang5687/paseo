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
import path from "node:path";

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
// Never shipped, wherever they sit: tests, test helpers, docs.
const NOT_SHIPPED = [
  /\.(test|spec)\.[cm]?[jt]sx?$/,
  /\.e2e\.[cm]?[jt]sx?$/,
  /(^|\/)(e2e|__tests__|test-utils|tests?|fixtures)\//,
  /\.md$/,
  /(^|\/)docs\//,
];

/** Which apps a set of changed files reaches. Scripts, tests and docs reach neither. */
export function shippedTo(files) {
  const shipped = files.filter((file) => !NOT_SHIPPED.some((pattern) => pattern.test(file)));
  const under = (prefixes) =>
    shipped.some((file) => prefixes.some((prefix) => file === prefix || file.startsWith(prefix)));
  return { phone: under(PHONE_PATHS), mac: under(MAC_PATHS) };
}

/**
 * The changes on fork main's first-parent line, newest first: one per merged PR
 * (`Merge #N: <title>`) and one per upstream sync. Fix-up commits are not changes of their own.
 */
export function parseChanges(subjects) {
  const changes = [];
  for (const subject of subjects) {
    const pr = /^Merge #(\d+): (.+)$/.exec(subject);
    if (pr) {
      changes.push({ pr: Number(pr[1]), title: pr[2].trim() });
    } else if (/^Merge .*upstream\/main/.test(subject)) {
      changes.push({ pr: null, title: "Upstream Paseo update" });
    }
  }
  return changes;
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
  const range = last && has(last.sha) ? [`${last.sha}..${sha}`] : ["--max-count=20", sha];
  return {
    sha,
    sameAsLast: last?.sha === sha,
    changes: parseChanges(lines(git(root, ["log", "--first-parent", "--format=%s", ...range]))),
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
