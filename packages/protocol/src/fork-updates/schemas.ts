import { z } from "zod";

// Fork-only (Khang5687/paseo): the fork update feed. The build host's daemon reads the record its
// builds write and tells each app whether a newer fork build is ready for it. Gate every request
// on `server_info.features.forkUpdates`; upstream daemons never send it. See docs/fork-updates.md.

/** One change in a build: a merged fork PR (`pr` set) or an upstream sync (`pr` null). */
export const ForkUpdateChangeSchema = z.object({
  pr: z.number().nullable(),
  title: z.string(),
});

/**
 * A published build for one app. `path` is the APK on the host, for phones; null for the Mac.
 * `url` is the same APK on the GitHub release `android-updates`, when the build host uploaded it;
 * a phone downloads from there with Android's download manager and falls back to `path`.
 */
export const ForkUpdateBuildSchema = z.object({
  id: z.string(),
  sha: z.string(),
  builtAt: z.string(),
  path: z.string().nullable(),
  bytes: z.number().nullable(),
  url: z.string().optional(),
});

/** One build of fork main in the feed, for the "What's new" list. */
export const ForkUpdateFeedBuildSchema = z.object({
  id: z.string(),
  sha: z.string(),
  builtAt: z.string(),
  changes: z.array(ForkUpdateChangeSchema),
});

/**
 * Asks for the newest build of one app. `platform` is `android` or `mac`; it is open so a later
 * app does not break old daemons. `sha` is the fork main commit the asking app was built from.
 * A phone sends its push token, so the host can say "Paseo update ready" when a build lands.
 */
export const ForkUpdatesStatusRequestSchema = z.object({
  type: z.literal("fork.updates.status.request"),
  requestId: z.string(),
  platform: z.string(),
  sha: z.string(),
  pushToken: z.string().optional(),
});

export const ForkUpdatesStatusResponseSchema = z.object({
  type: z.literal("fork.updates.status.response"),
  payload: z.object({
    requestId: z.string(),
    // False when this host publishes no fork builds (it is not the build host).
    feed: z.boolean(),
    // The newest build published for the platform, whether or not the app runs it.
    newest: ForkUpdateBuildSchema.nullable(),
    // The app runs an older build than `newest`.
    updateAvailable: z.boolean(),
    // Changes between the app's build and `newest`, newest first. When the feed no longer has
    // the app's build, these are the changes the feed still has.
    changes: z.array(ForkUpdateChangeSchema),
    // Every build the feed keeps, newest first, whether or not it changed this app.
    builds: z.array(ForkUpdateFeedBuildSchema),
    error: z.string().nullable(),
  }),
});
