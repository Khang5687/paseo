import { z } from "zod";
import type { ForkUpdatesStatus } from "@getpaseo/client/internal/daemon-client";
import type { ForkUpdateSource } from "./model";

// Fork-only (Khang5687/paseo): the update on an iPhone or iPad. BariStore installs it from the
// AltStore source the build host publishes, so that source says whether an update is out. See
// "iPhone and iPad" in docs/fork-updates.md.

/** IOS_SOURCE_URL and IOS_BUNDLE_ID of scripts/fork-ios-publish.mjs; ios-update.test.ts compares. */
export const IOS_SOURCE_URL =
  "https://github.com/Khang5687/paseo/releases/download/ios-updates/paseo-ios-source.json";
export const IOS_BUNDLE_ID = "sh.paseo.debug";

/**
 * Opens Paseo's page in BariStore, which runs inside a-Shell. A link's parts may be base64url,
 * which needs no quoting on the command line a-Shell makes of it (BariStore's baristore/links.py).
 */
export const BARISTORE_PASEO_LINK = `ashell://baristore%20open%20sourceapp.${base64Url(IOS_SOURCE_URL)}.${base64Url(IOS_BUNDLE_ID)}`;

function base64Url(ascii: string): string {
  return btoa(ascii).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

type FeedBuild = ForkUpdatesStatus["builds"][number];

/** A build of the iOS app. Ids are UTC times of one width, so they sort by time as text. */
export interface IosBuild {
  id: string;
  sha: string;
  builtAt: string;
}

/** The newest published iOS build, and the builds the source still has, newest first. */
export interface IosRelease extends IosBuild {
  builds: FeedBuild[];
}

const BUILD_ID = /^(\d{4}-\d{2}-\d{2}T\d{2})(\d{2})(\d{2})Z$/;

/** `2026-12-26T054856Z` as an ISO time; null for an id that holds no time (a `test-…` build). */
export function forkBuildTime(id: string): string | null {
  const match = BUILD_ID.exec(id);
  if (!match) return null;
  const iso = `${match[1]}:${match[2]}:${match[3]}Z`;
  return Number.isNaN(Date.parse(iso)) ? null : iso;
}

const SourceSchema = z.object({
  apps: z.array(
    z.object({
      bundleIdentifier: z.string(),
      versions: z.array(z.object({ downloadURL: z.string(), localizedDescription: z.string() })),
    }),
  ),
  paseoFork: z.object({ build: z.string(), sha: z.string().min(1) }),
});

const IPA_BUILD = /\/Paseo-ios-([^/]+)\.ipa$/;

/** What the source offers; null when it is broken or does not have the build it names. */
export function readIosSource(json: unknown): IosRelease | null {
  const source = SourceSchema.safeParse(json);
  if (!source.success) return null;
  const { build: id, sha } = source.data.paseoFork;
  const app = source.data.apps.find((entry) => entry.bundleIdentifier === IOS_BUNDLE_ID);
  const builds = (app?.versions ?? []).flatMap((version): FeedBuild[] => {
    const versionId = IPA_BUILD.exec(version.downloadURL)?.[1] ?? "";
    const builtAt = forkBuildTime(versionId);
    if (!builtAt) return [];
    const changes = readNotes(version.localizedDescription);
    // The source names only the newest build's commit.
    return [{ id: versionId, sha: versionId === id ? sha : "", builtAt, changes }];
  });
  const newest = builds.find((build) => build.id === id);
  return newest ? { id, sha, builtAt: newest.builtAt, builds } : null;
}

/** The changes in a version's text: one per line, `- #608 fix(app): …` or `- and 3 more`. */
function readNotes(notes: string): FeedBuild["changes"] {
  return notes
    .split("\n")
    .map((line) => line.replace(/^- /, "").trim())
    .filter((line) => line.length > 0)
    .map((line) => {
      const change = /^#(\d+) (.+)$/.exec(line);
      return change ? { pr: Number(change[1]), title: change[2] } : { pr: null, title: line };
    });
}

/** The newest published build; null when GitHub cannot be reached or the source is broken. */
export async function fetchIosRelease(): Promise<IosRelease | null> {
  try {
    const response = await fetch(IOS_SOURCE_URL, { headers: { Accept: "application/json" } });
    return response.ok ? readIosSource(await response.json()) : null;
  } catch {
    return null;
  }
}

/**
 * The update for this app. A host with the feed knows every build between the two; without one, or
 * when its list has a hole there, What's new shows the source's own text, which goes back two
 * builds. The number of changes is known only when the host's list has both builds.
 */
export function describeIosUpdate(
  own: IosBuild,
  release: IosRelease,
  hostBuilds: readonly FeedBuild[],
): ForkUpdateSource {
  const updateAvailable = release.id > own.id;
  const { id, sha, builtAt } = updateAvailable ? release : own;
  const onHost = new Set(hostBuilds.map((build) => build.id));
  const oldestOnHost = hostBuilds.at(-1)?.id ?? "";
  const hostCovers = onHost.has(id) && (onHost.has(own.id) || own.id < oldestOnHost);
  const builds = (hostCovers ? hostBuilds : release.builds)
    // BariStore does not have the host's later builds yet.
    .filter((build) => build.id <= id)
    .map((build) => ({
      id: build.id,
      sha: build.id === own.id ? own.sha : build.sha,
      // The host says when a build ended. This app only knows its own id, which says when it began.
      builtAt: forkBuildTime(build.id) ?? build.builtAt,
      changes: build.changes,
    }));
  const changes = builds.filter((build) => build.id > own.id).flatMap((build) => build.changes);
  return {
    serverId: null,
    status: {
      feed: true,
      newest: { id, sha, builtAt, path: null, bytes: null },
      updateAvailable,
      changes,
      builds,
    },
    partialChanges: updateAvailable && !(hostCovers && onHost.has(own.id)),
  };
}
