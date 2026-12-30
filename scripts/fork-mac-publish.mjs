#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// Publishes the Mac app of one build to the fixed GitHub release `mac-updates`, so a Mac that is
// not the owner's can update from GitHub. fork-build.mjs runs it after the feed record with a Mac
// tarball is written. See "GitHub feed for other Macs" in docs/fork-updates.md.
//
//   node scripts/fork-mac-publish.mjs --build <id>   publish that build (an id in updates.json)
//   --uploaded  the tarball is on the release already (fork-build.mjs --stage sent it ahead)
//   --dry-run   print the gh commands and the feed; create and upload nothing
//
// 1. Create the release once if it is missing: a prerelease that is never Latest, with a tag
//    outside fork-*, v*, app-v*, desktop-v* and android-v* (those start workflows or count as
//    fork releases).
// 2. Upload Paseo-mac-arm64-<id>.tgz. A new name each build, so the one an older feed points at
//    stays valid.
// 3. Upload mac-updates.json with --clobber, last: the feed never names a file that is not there.
// 4. Delete Mac tarballs on the release except the newest two.
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { REPO } from "./fork-release-lib.mjs";
import { defaultFeedPath, publicFeed, readFeed, sha256File } from "./fork-updates-feed.mjs";

export const MAC_RELEASE_TAG = "mac-updates";
export const MAC_FEED_NAME = "mac-updates.json";
// A release-download URL, not api.github.com: no REST rate limit. Mac builds carry it in
// fork-build.json (fork-mac-app.mjs); a Mac that is not the owner's reads it every 10 minutes.
export const MAC_FEED_URL = `https://github.com/${REPO}/releases/download/${MAC_RELEASE_TAG}/${MAC_FEED_NAME}`;
// Tarballs kept on the release: the newest, and the one the previous feed still points at.
export const KEEP_MAC_ASSETS = 2;

export const macAssetName = (id) => `Paseo-mac-arm64-${id}.tgz`;
const MAC_ASSET = /^Paseo-mac-arm64-.+\.tgz$/;

/** Tarball names to delete: every Mac tarball but the newest `keep`. Build ids sort by time. */
export function staleMacAssets(names, keep = KEEP_MAC_ASSETS) {
  return [...new Set(names)]
    .filter((name) => MAC_ASSET.test(name))
    .toSorted()
    .toReversed()
    .slice(keep);
}

const NOTES = [
  "Not a release. Paseo fork Mac builds for the fork's own Mac updater.",
  "",
  "`mac-updates.json` is the feed; `Paseo-mac-arm64-<build id>.tgz` is the app. Scripts replace both on every green build and keep the newest two tarballs.",
].join("\n");

/** Real `gh`: returns trimmed stdout; a failure throws with gh's stderr. */
export function runGh(ghArgs) {
  const done = spawnSync("gh", ghArgs, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  if (done.status !== 0) {
    throw new Error(`gh ${ghArgs.join(" ")}: ${(done.stderr || "").trim() || done.error}`);
  }
  return done.stdout.trim();
}

function releaseAssets(gh) {
  try {
    const release = JSON.parse(
      gh(["release", "view", MAC_RELEASE_TAG, "--repo", REPO, "--json", "assets"]),
    );
    return release.assets.map((asset) => asset.name);
  } catch (error) {
    // gh prints "release not found" for a missing tag; every other failure (login, network) stops.
    if (/release not found/i.test(error.message)) return null;
    throw error;
  }
}

/**
 * Publishes build `id` from the local feed. `gh(args)` runs the GitHub CLI. Returns what was done;
 * throws when anything fails (fork-build turns that into one summary line). With `dryRun` only
 * read-only gh calls run and `log` gets every write command.
 */
export async function publishMac({
  feedPath,
  id,
  uploaded = false,
  gh = runGh,
  dryRun = false,
  log = () => {},
}) {
  const feed = readFeed(feedPath);
  const record = feed.builds.find((build) => build.id === id);
  if (!record) throw new Error(`build ${id} is not in ${feedPath}`);
  if (!record.mac) return { published: false, reason: "this build offers no Mac app" };
  if (!existsSync(record.mac.path)) throw new Error(`tarball is gone: ${record.mac.path}`);

  const name = macAssetName(id);
  const macAssets = {
    [id]: {
      name,
      bytes: statSync(record.mac.path).size,
      sha256: await sha256File(record.mac.path),
    },
  };
  const json = `${JSON.stringify(publicFeed(feed, { macAssets }), null, 2)}\n`;

  // gh names an asset after its file, so the tarball gets its public name through a symlink.
  const dir = mkdtempSync(path.join(os.tmpdir(), "fork-mac-publish-"));
  try {
    const tarball = path.join(dir, name);
    const feedFile = path.join(dir, MAC_FEED_NAME);
    symlinkSync(record.mac.path, tarball);
    writeFileSync(feedFile, json);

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
        MAC_RELEASE_TAG,
        "--repo",
        REPO,
        "--target",
        "main",
        "--prerelease",
        "--latest=false",
        "--title",
        "Mac updates (not a release)",
        "--notes",
        NOTES,
      ]);
    }
    if (!uploaded || !existing?.includes(name)) {
      write(["release", "upload", MAC_RELEASE_TAG, tarball, "--repo", REPO, "--clobber"]);
    }
    write(["release", "upload", MAC_RELEASE_TAG, feedFile, "--repo", REPO, "--clobber"]);

    const stale = staleMacAssets([...(existing ?? []), name]);
    for (const old of stale) {
      write(["release", "delete-asset", MAC_RELEASE_TAG, old, "--repo", REPO, "--yes"]);
    }
    if (dryRun) log(`${MAC_FEED_NAME}:\n${json.trimEnd()}`);
    return { published: true, created, asset: name, bytes: macAssets[id].bytes, deleted: stale };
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
    process.stderr.write("usage: fork-mac-publish.mjs --build <id> [--dry-run]\n");
    process.exit(2);
  }
  try {
    const result = await publishMac({
      feedPath: defaultFeedPath(os.homedir()),
      id: values.build,
      uploaded: values.uploaded,
      dryRun: values["dry-run"],
      log: (message) => process.stderr.write(`[fork-mac-publish] ${message}\n`),
    });
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    process.stderr.write(`[fork-mac-publish] ${error instanceof Error ? error.message : error}\n`);
    process.exit(1);
  }
}
