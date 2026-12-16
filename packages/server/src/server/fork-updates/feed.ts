import { z } from "zod";

// Fork-only (Khang5687/paseo). The record `scripts/fork-updates-feed.mjs` writes after each build
// of fork main, newest build first. A build publishes an app (`phone`, `mac`) only when files that
// app ships changed; a build that changed only tests or scripts publishes neither. See
// docs/fork-updates.md.

const ChangeSchema = z.object({ pr: z.number().nullable(), title: z.string() });

const FeedBuildSchema = z.object({
  id: z.string(),
  sha: z.string(),
  builtAt: z.string(),
  changes: z.array(ChangeSchema),
  // `url`: the APK on the GitHub release `android-updates`, written by
  // scripts/fork-android-publish.mjs once the upload worked.
  phone: z
    .object({ path: z.string(), bytes: z.number(), sha256: z.string(), url: z.string().optional() })
    .nullable(),
  // The build host's own feed has only `path` (the tarball on the host). The GitHub feed for other
  // Macs (`mac-updates.json`) names a release asset and adds its size and sha256.
  mac: z
    .object({ path: z.string(), bytes: z.number().optional(), sha256: z.string().optional() })
    .nullable(),
});

const FeedSchema = z.object({
  version: z.literal(1),
  builds: z.array(FeedBuildSchema),
});

export type ForkFeed = z.infer<typeof FeedSchema>;
export type ForkFeedBuild = z.infer<typeof FeedBuildSchema>;
export type ForkUpdateChange = z.infer<typeof ChangeSchema>;

/** The app asking: `android` is the fork phone app, `mac` the Mac window. */
export type ForkUpdatePlatform = "android" | "mac";

export function parseForkFeed(text: string): ForkFeed {
  return FeedSchema.parse(JSON.parse(text));
}

export function parseForkUpdatePlatform(value: string): ForkUpdatePlatform | null {
  return value === "android" || value === "mac" ? value : null;
}

export interface ForkUpdateResolution {
  newest: ForkFeedBuild | null;
  updateAvailable: boolean;
  /** Newest first. */
  changes: ForkUpdateChange[];
}

/**
 * Whether an app built from `sha` should update. The newest build that published this app is the
 * update. An app that runs that build, or any build after it (a later build that only changed
 * tests), is current. An app whose build the feed does not have (too old, or built by hand) is
 * offered the newest build with every change the feed still has.
 */
export function resolveForkUpdate(
  feed: ForkFeed,
  input: { platform: ForkUpdatePlatform; sha: string },
): ForkUpdateResolution {
  const newestIndex = feed.builds.findIndex((build) =>
    input.platform === "android" ? build.phone !== null : build.mac !== null,
  );
  if (newestIndex === -1) return { newest: null, updateAvailable: false, changes: [] };
  const newest = feed.builds[newestIndex];
  const deviceIndex = feed.builds.findIndex((build) => build.sha === input.sha);
  if (deviceIndex !== -1 && deviceIndex <= newestIndex) {
    return { newest, updateAvailable: false, changes: [] };
  }
  const end = deviceIndex === -1 ? feed.builds.length : deviceIndex;
  return {
    newest,
    updateAvailable: true,
    changes: feed.builds.slice(newestIndex, end).flatMap((build) => build.changes),
  };
}
