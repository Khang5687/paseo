#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// Publishes the APK of one build to the fixed GitHub release `android-updates`, so the phone
// downloads it with Android's download manager instead of over the chat connection, where 160 MB
// through the app's JS thread froze the app and died when the app left the screen. fork-build.mjs
// runs it after the feed record with an APK is written. See "Phone" in docs/fork-updates.md.
//
//   node scripts/fork-android-publish.mjs --build <id>   publish that build (an id in updates.json)
//   --uploaded  the APK is on the release already (fork-build.mjs --stage sent it ahead)
//   --dry-run   print the gh commands; create, upload and record nothing
//
// 1. Create the release once if it is missing: a prerelease that is never Latest, with a tag
//    outside fork-*, v*, app-v*, desktop-v* and android-v* (those start workflows or count as
//    fork releases).
// 2. Upload Paseo-android-arm64-<id>.apk. A new name each build, so a download that started from
//    the previous record keeps working.
// 3. Write the asset's URL into the local feed record (`phone.url`), last: the daemon never names
//    a file that is not there.
// 4. Delete APKs on the release except the newest two.
import { existsSync, mkdtempSync, rmSync, statSync, symlinkSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { runGh } from "./fork-mac-publish.mjs";
import { REPO } from "./fork-release-lib.mjs";
import { defaultFeedPath, readFeed, setPhoneUrl } from "./fork-updates-feed.mjs";

export const ANDROID_RELEASE_TAG = "android-updates";
// APKs kept on the release: the newest, and the one a download that started a moment ago reads.
export const KEEP_ANDROID_ASSETS = 2;

export const androidAssetName = (id) => `Paseo-android-arm64-${id}.apk`;
// A release-download URL, not api.github.com: no REST rate limit, and Android's download manager
// follows its redirect to GitHub's file host.
export const androidAssetUrl = (id) =>
  `https://github.com/${REPO}/releases/download/${ANDROID_RELEASE_TAG}/${androidAssetName(id)}`;
const ANDROID_ASSET = /^Paseo-android-arm64-.+\.apk$/;

/** APK names to delete: every APK but the newest `keep`. Build ids sort by time. */
export function staleAndroidAssets(names, keep = KEEP_ANDROID_ASSETS) {
  return [...new Set(names)]
    .filter((name) => ANDROID_ASSET.test(name))
    .toSorted()
    .toReversed()
    .slice(keep);
}

const NOTES = [
  "Not a release. Paseo fork Android builds for the fork phone app's own updater.",
  "",
  "`Paseo-android-arm64-<build id>.apk` is the app. Scripts add one on every green build that changes the phone app and keep the newest two.",
].join("\n");

function releaseAssets(gh) {
  try {
    const release = JSON.parse(
      gh(["release", "view", ANDROID_RELEASE_TAG, "--repo", REPO, "--json", "assets"]),
    );
    return release.assets.map((asset) => asset.name);
  } catch (error) {
    // gh prints "release not found" for a missing tag; every other failure (login, network) stops.
    if (/release not found/i.test(error.message)) return null;
    throw error;
  }
}

/**
 * Publishes build `id`'s APK from the local feed. `gh(args)` runs the GitHub CLI. Returns what was
 * done; throws when anything fails (fork-build turns that into one summary line, and the phone
 * keeps downloading through the daemon). With `dryRun` only read-only gh calls run and `log` gets
 * every write command.
 */
export function publishAndroid({
  feedPath,
  id,
  uploaded = false,
  gh = runGh,
  dryRun = false,
  log = () => {},
}) {
  const record = readFeed(feedPath).builds.find((build) => build.id === id);
  if (!record) throw new Error(`build ${id} is not in ${feedPath}`);
  if (!record.phone) return { published: false, reason: "this build offers no APK" };
  if (!existsSync(record.phone.path)) throw new Error(`APK is gone: ${record.phone.path}`);

  const name = androidAssetName(id);
  const url = androidAssetUrl(id);
  // gh names an asset after its file, so the APK gets its public name through a symlink.
  const dir = mkdtempSync(path.join(os.tmpdir(), "fork-android-publish-"));
  try {
    const apk = path.join(dir, name);
    symlinkSync(record.phone.path, apk);
    const write = (ghArgs) => {
      if (dryRun) log(`gh ${ghArgs.join(" ")}`);
      else gh(ghArgs);
    };
    let existing;
    try {
      existing = releaseAssets(gh);
    } catch (error) {
      if (!dryRun) throw error;
      log(`(dry run: gh release view failed: ${error.message}; assuming no release)`);
      existing = null;
    }
    const created = existing === null;
    if (created) {
      write([
        "release",
        "create",
        ANDROID_RELEASE_TAG,
        "--repo",
        REPO,
        "--target",
        "main",
        "--prerelease",
        "--latest=false",
        "--title",
        "Android updates (not a release)",
        "--notes",
        NOTES,
      ]);
    }
    if (!uploaded || !existing?.includes(name)) {
      write(["release", "upload", ANDROID_RELEASE_TAG, apk, "--repo", REPO, "--clobber"]);
    }
    if (dryRun) log(`feed: phone.url of ${id} = ${url}`);
    else if (!setPhoneUrl(feedPath, id, url)) throw new Error(`build ${id} left the feed`);

    const stale = staleAndroidAssets([...(existing ?? []), name]);
    for (const old of stale) {
      write(["release", "delete-asset", ANDROID_RELEASE_TAG, old, "--repo", REPO, "--yes"]);
    }
    return {
      published: true,
      created,
      asset: name,
      url,
      bytes: statSync(record.phone.path).size,
      deleted: stale,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values } = parseArgs({
    options: {
      build: { type: "string" },
      uploaded: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
    },
  });
  if (!values.build) {
    process.stderr.write("usage: fork-android-publish.mjs --build <id> [--dry-run]\n");
    process.exit(2);
  }
  try {
    const result = publishAndroid({
      feedPath: defaultFeedPath(os.homedir()),
      id: values.build,
      uploaded: values.uploaded,
      dryRun: values["dry-run"],
      log: (message) => process.stderr.write(`[fork-android-publish] ${message}\n`),
    });
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    process.stderr.write(
      `[fork-android-publish] ${error instanceof Error ? error.message : error}\n`,
    );
    process.exit(1);
  }
}
