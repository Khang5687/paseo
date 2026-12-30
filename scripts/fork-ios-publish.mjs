#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// The iPhone feed: .github/workflows/fork-ios-ipa.yml builds an unsigned IPA of fork main on a
// macOS runner and this script puts it on the fixed GitHub release `ios-updates`, with an AltStore
// source (the app feed BariStore, SideStore and AltStore read). A free Apple ID re-signs it on the
// phone. See "iPhone feed" in docs/fork-updates.md.
//
//   node scripts/fork-ios-publish.mjs plan --sha <commit> [--force]
//       build=true|false (and why): whether files the phone app ships changed since the published
//       build. Writes `build=` to $GITHUB_OUTPUT when set.
//   node scripts/fork-ios-publish.mjs publish --ipa <file> --info <Info.plist as JSON> \
//       --build <id> --sha <commit> [--dry-run]
//       upload the IPA and the new source; --dry-run prints the gh commands and the source. Without
//       --info it reads the IPA's own. --if-pushed uploads the IPA and stops there unless main has
//       the commit by then: fork-build.mjs publishes it after its push (a build made ahead).
//
// Publish order, like fork-mac-publish.mjs: create the release once if missing (a prerelease that
// is never Latest, tag outside fork-*, v*, app-v*, desktop-v* and android-v*), upload
// Paseo-ios-<build id>.ipa (a new name each build), upload the source with --clobber last so it
// never names a file that is not there, then delete IPAs except the newest two.
import { execFileSync, spawnSync } from "node:child_process";
import {
  appendFileSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { runGh } from "./fork-mac-publish.mjs";
import { REPO } from "./fork-release-lib.mjs";
import { readChanges, sha256File, shippedTo } from "./fork-updates-feed.mjs";
import { readEntries, readEntry } from "./fork-zip.mjs";

export const IOS_RELEASE_TAG = "ios-updates";
export const IOS_SOURCE_NAME = "paseo-ios-source.json";
// The URL she adds in BariStore. A release-download URL: no REST rate limit, and it redirects to
// the file whatever Accept header the store sends.
export const IOS_SOURCE_URL = `https://github.com/${REPO}/releases/download/${IOS_RELEASE_TAG}/${IOS_SOURCE_NAME}`;
// The development variant's id, so it sits beside the App Store Paseo (sh.paseo).
export const IOS_BUNDLE_ID = "sh.paseo.debug";
// The name under the icon (owner Q411): "Paseo", not the variant's "Paseo Debug".
export const IOS_DISPLAY_NAME = "Paseo";
// IPAs kept on the release: the newest, and the one the previous source still points at.
export const KEEP_IOS_ASSETS = 2;

const ICON_URL = `https://raw.githubusercontent.com/${REPO}/main/packages/app/assets/images/icon.png`;
const TINT = "#20744A";
const MAX_NOTES = 30;

export const iosAssetName = (id) => `Paseo-ios-${id}.ipa`;
const IOS_ASSET = /^Paseo-ios-.+\.ipa$/;

/** IPA names to delete: every IPA but the newest `keep`. Build ids sort by time. */
export function staleIosAssets(names, keep = KEEP_IOS_ASSETS) {
  return [...new Set(names)]
    .filter((name) => IOS_ASSET.test(name))
    .toSorted()
    .toReversed()
    .slice(keep);
}

/**
 * The version the source gives a build: the app's version plus the build's time
 * (`0.14.3.20261211.150721`). BariStore offers Update only for a newer version, and the app's own
 * version stays the same between fork builds, so it must carry the build. With a dot, not a `+`:
 * BariStore 1.5.2 and later ignore everything after a `+`, so every fork build looked the same.
 */
export function sourceVersion(appVersion, buildId) {
  const digits = buildId.replace(/\D/g, "");
  if (digits.length < 12) throw new Error(`build id ${buildId} has no date and time`);
  return `${appVersion}.${digits.slice(0, 8)}.${digits.slice(8)}`;
}

/** What's new, one line per change, newest first; local paths cut out. */
export function whatsNew(changes) {
  if (changes.length === 0) return "Small fixes.";
  const lines = changes.map((change) => {
    const title = change.title.replace(/\/home\/\S*/g, "").trim();
    return change.pr === null ? `- ${title}` : `- #${change.pr} ${title}`;
  });
  const shown = lines.slice(0, MAX_NOTES);
  if (lines.length > shown.length) shown.push(`- and ${lines.length - shown.length} more`);
  return shown.join("\n");
}

/** The permissions AltStore 2 checks against the app: its privacy strings. Unsigned: no entitlements. */
function privacy(info) {
  return Object.fromEntries(
    Object.entries(info).filter(
      ([key, value]) => /^NS\w+UsageDescription$/.test(key) && typeof value === "string",
    ),
  );
}

/**
 * The AltStore source after publishing `version` (see makeVersion): it first, then the previous
 * source's versions whose IPA stays on the release (`keptAssets`). `paseoFork` records the build
 * and commit, so the next build knows what changed since; source readers ignore it.
 */
export function buildSource({ previous, version, info, build, sha, keptAssets }) {
  const keptUrl = (url) => keptAssets.some((name) => url.endsWith(`/${name}`));
  const older = (previous?.apps?.[0]?.versions ?? []).filter(
    (v) =>
      typeof v?.downloadURL === "string" &&
      keptUrl(v.downloadURL) &&
      v.downloadURL !== version.downloadURL,
  );
  const description =
    "The Paseo fork's iPhone app, rebuilt after every fork build. Monitor and control your coding agents from your phone. No push notifications: a free Apple ID cannot get them.";
  return {
    name: "Paseo fork",
    identifier: "io.github.khang5687.paseo",
    subtitle: "Paseo fork builds for iPhone",
    description,
    iconURL: ICON_URL,
    website: `https://github.com/${REPO}`,
    tintColor: TINT,
    sourceURL: IOS_SOURCE_URL,
    apps: [
      {
        name: IOS_DISPLAY_NAME,
        bundleIdentifier: IOS_BUNDLE_ID,
        developerName: "Paseo fork",
        subtitle: "Your coding agents, in your pocket",
        localizedDescription: description,
        iconURL: ICON_URL,
        tintColor: TINT,
        category: "developer",
        versions: [version, ...older],
        appPermissions: { entitlements: [], privacy: privacy(info) },
        // Flat fields of the newest version, for readers of the older source format.
        version: version.version,
        versionDate: version.date,
        versionDescription: version.localizedDescription,
        downloadURL: version.downloadURL,
        size: version.size,
      },
    ],
    news: [],
    paseoFork: { build, sha },
  };
}

/** One `versions[]` entry for the IPA of build `build`. */
export function makeVersion({ info, build, builtAt, notes, bytes, sha256 }) {
  return {
    version: sourceVersion(info.CFBundleShortVersionString, build),
    buildVersion: String(info.CFBundleVersion),
    date: builtAt,
    localizedDescription: notes,
    downloadURL: `https://github.com/${REPO}/releases/download/${IOS_RELEASE_TAG}/${iosAssetName(build)}`,
    size: bytes,
    sha256,
    minOSVersion: info.MinimumOSVersion,
  };
}

/** The Info.plist of an IPA. It is binary, which Node cannot read. */
export function readIpaInfo(ipa) {
  const { name } = readEntries(ipa).find((entry) =>
    /^Payload\/[^/]+\.app\/Info\.plist$/.test(entry.name),
  );
  const script =
    "import json, plistlib, sys; json.dump(plistlib.loads(sys.stdin.buffer.read()), sys.stdout)";
  return JSON.parse(
    execFileSync("python3", ["-c", script], { input: readEntry(ipa, name), encoding: "utf8" }),
  );
}

/** Stops when the built app is not the one the source promises. */
export function checkInfo(info) {
  const problems = [];
  if (info.CFBundleIdentifier !== IOS_BUNDLE_ID) {
    problems.push(`bundle id ${info.CFBundleIdentifier}, expected ${IOS_BUNDLE_ID}`);
  }
  if (info.CFBundleDisplayName !== IOS_DISPLAY_NAME) {
    problems.push(`display name ${info.CFBundleDisplayName}, expected ${IOS_DISPLAY_NAME}`);
  }
  for (const key of ["CFBundleShortVersionString", "CFBundleVersion", "MinimumOSVersion"]) {
    if (!info[key]) problems.push(`no ${key}`);
  }
  if (problems.length > 0)
    throw new Error(`the IPA is not the fork iPhone app: ${problems.join("; ")}`);
}

function git(root, gitArgs) {
  const result = spawnSync("git", gitArgs, { cwd: root, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${gitArgs.join(" ")}: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

const lines = (text) => text.split("\n").filter(Boolean);
const isAncestor = (root, commit, sha) =>
  spawnSync("git", ["merge-base", "--is-ancestor", commit, sha], { cwd: root }).status === 0;

/** The published source, or null when there is none yet (no release or no file: HTTP 404). */
export async function fetchPublishedSource(fetchImpl = fetch) {
  const response = await fetchImpl(IOS_SOURCE_URL, { headers: { Accept: "application/json" } });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`${IOS_SOURCE_URL}: HTTP ${response.status}`);
  return response.json();
}

/**
 * Whether `sha` needs a new iPhone build: the first build does, a source whose commit is not
 * behind `sha` (a reset main) does, and otherwise only a change to files the phone app ships.
 */
export function planIos({ root, previous, sha, force = false }) {
  if (force) return { build: true, reason: "forced" };
  const base = previous?.paseoFork?.sha;
  if (!base) return { build: true, reason: "nothing published yet" };
  if (base === sha) return { build: false, reason: `${sha} is already published` };
  if (!isAncestor(root, base, sha))
    return { build: true, reason: `published ${base} is not behind ${sha}` };
  const files = lines(git(root, ["diff", "--name-only", base, sha]));
  return shippedTo(files).phone
    ? { build: true, reason: `app files changed since ${base}` }
    : { build: false, reason: `no app file changed since ${base}` };
}

/** The changes on main's first-parent line since the published build (the last 20 without one). */
export function changesSince({ root, previous, sha }) {
  return readChanges({ root, base: previous?.paseoFork?.sha, sha });
}

function releaseAssets(gh) {
  try {
    const release = JSON.parse(
      gh(["release", "view", IOS_RELEASE_TAG, "--repo", REPO, "--json", "assets"]),
    );
    return release.assets.map((asset) => asset.name);
  } catch (error) {
    // gh prints "release not found" for a missing tag; every other failure (login, network) stops.
    if (/release not found/i.test(error.message)) return null;
    throw error;
  }
}

const NOTES = [
  "Not a release. Paseo fork iPhone builds for sideloading (BariStore, SideStore, AltStore).",
  "",
  `Add this source: ${IOS_SOURCE_URL}`,
  "",
  "`Paseo-ios-<build id>.ipa` is the unsigned app; the store signs it with your Apple ID. Scripts replace both on every green fork build that changes the app and keep the newest two IPAs.",
].join("\n");

/**
 * Publishes the IPA of build `build` (commit `sha`). `gh(args)` runs the GitHub CLI and `previous`
 * is the published source or null. Returns what was done; throws when anything fails. With `dryRun`
 * only read-only gh calls run and `log` gets every write command and the source. `isPushed` is
 * asked after the IPA's upload; when it says no, the IPA stays there and no source names it.
 */
export async function publishIos({
  root,
  ipa,
  info,
  build,
  sha,
  builtAt = new Date().toISOString(),
  previous,
  uploaded = false,
  isPushed = () => true,
  gh = runGh,
  dryRun = false,
  log = () => {},
}) {
  checkInfo(info);
  const name = iosAssetName(build);
  const version = makeVersion({
    info,
    build,
    builtAt,
    notes: whatsNew(changesSince({ root, previous, sha })),
    bytes: statSync(ipa).size,
    sha256: await sha256File(ipa),
  });

  let existing;
  try {
    existing = releaseAssets(gh);
  } catch (error) {
    if (!dryRun) throw error;
    log(`(dry run: gh release view failed: ${error.message}; assuming no release)`);
    existing = null;
  }
  const all = [...(existing ?? []), name];
  const stale = staleIosAssets(all);
  const kept = all.filter((asset) => IOS_ASSET.test(asset) && !stale.includes(asset));
  const source = buildSource({ previous, version, info, build, sha, keptAssets: kept });
  const json = `${JSON.stringify(source, null, 2)}\n`;

  // gh names an asset after its file, so the IPA gets its public name through a symlink.
  const dir = mkdtempSync(path.join(os.tmpdir(), "fork-ios-publish-"));
  try {
    const ipaLink = path.join(dir, name);
    const sourceFile = path.join(dir, IOS_SOURCE_NAME);
    symlinkSync(path.resolve(ipa), ipaLink);
    writeFileSync(sourceFile, json);

    const write = (ghArgs) => {
      if (dryRun) log(`gh ${ghArgs.join(" ")}`);
      else gh(ghArgs);
    };
    const created = existing === null;
    if (created) {
      write([
        "release",
        "create",
        IOS_RELEASE_TAG,
        "--repo",
        REPO,
        "--target",
        "main",
        "--prerelease",
        "--latest=false",
        "--title",
        "iPhone updates (not a release)",
        "--notes",
        NOTES,
      ]);
    }
    if (!uploaded || !existing?.includes(name)) {
      write(["release", "upload", IOS_RELEASE_TAG, ipaLink, "--repo", REPO, "--clobber"]);
    }
    if (!isPushed()) return { published: false, asset: name };
    write(["release", "upload", IOS_RELEASE_TAG, sourceFile, "--repo", REPO, "--clobber"]);
    for (const old of stale) {
      write(["release", "delete-asset", IOS_RELEASE_TAG, old, "--repo", REPO, "--yes"]);
    }
    if (dryRun) log(`${IOS_SOURCE_NAME}:\n${json.trimEnd()}`);
    return {
      published: true,
      created,
      asset: name,
      version: version.version,
      bytes: version.size,
      deleted: stale,
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      sha: { type: "string" },
      build: { type: "string" },
      ipa: { type: "string" },
      info: { type: "string" },
      force: { type: "boolean", default: false },
      uploaded: { type: "boolean", default: false },
      "if-pushed": { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
    },
  });
  const log = (message) => process.stderr.write(`[fork-ios-publish] ${message}\n`);
  const command = positionals[0];
  const usage =
    "usage: fork-ios-publish.mjs plan --sha <commit> [--force]\n" +
    "       fork-ios-publish.mjs publish --ipa <file> [--info <json>] --build <id> --sha <commit> [--if-pushed] [--dry-run]\n";
  const ready =
    command === "plan"
      ? values.sha
      : command === "publish" && values.sha && values.build && values.ipa;
  if (!ready) {
    process.stderr.write(usage);
    process.exit(2);
  }
  const root = process.cwd();
  try {
    const previous = await fetchPublishedSource();
    if (command === "plan") {
      const plan = planIos({ root, previous, sha: values.sha, force: values.force });
      log(`build=${plan.build}: ${plan.reason}`);
      if (process.env.GITHUB_OUTPUT)
        appendFileSync(process.env.GITHUB_OUTPUT, `build=${plan.build}\n`);
      process.stdout.write(`${JSON.stringify(plan)}\n`);
    } else {
      const result = await publishIos({
        root,
        ipa: values.ipa,
        info: values.info
          ? JSON.parse(readFileSync(values.info, "utf8"))
          : readIpaInfo(readFileSync(values.ipa)),
        build: values.build,
        sha: values.sha,
        previous,
        uploaded: values.uploaded,
        isPushed: () => {
          if (!values["if-pushed"]) return true;
          git(root, ["fetch", "--quiet", "origin", "main"]);
          return isAncestor(root, values.sha, "FETCH_HEAD");
        },
        dryRun: values["dry-run"],
        log,
      });
      process.stdout.write(`${JSON.stringify(result)}\n`);
    }
  } catch (error) {
    log(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
