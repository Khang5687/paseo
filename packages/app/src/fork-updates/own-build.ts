import Constants from "expo-constants";
import { Platform } from "react-native";
import { z } from "zod";
import { forkBuildTime } from "./ios-update";
import type { ForkBuildIdentity, ForkUpdatePlatform } from "./model";

// app.config.js `extra.forkBuild`: set when scripts/fork-android-apk.mjs builds the fork APK, and
// when the fork's iOS app is built.
const ForkBuildSchema = z.object({
  id: z.string().nullable(),
  sha: z.string().min(1),
  builtAt: z.string().nullable(),
});
// The iOS builds set no time, which the app config carries as `{}`; the id holds the time.
const IosForkBuildSchema = z.object({ id: z.string(), sha: z.string().min(1) });

interface OwnForkBuild {
  platform: ForkUpdatePlatform;
  build: ForkBuildIdentity;
}

/**
 * The fork build this app is, and which update it takes. Only the fork's Android and iOS apps have
 * one. A web dev server started with PASEO_FORK_BUILD_SHA acts as the Android phone, or as an iPad
 * with EXPO_PUBLIC_FORK_UPDATES_AS=ios, so the card and the About rows can be checked in a browser
 * (docs/fork-updates.md).
 */
export async function readOwnForkBuild(): Promise<OwnForkBuild | null> {
  const forkBuild: unknown = Constants.expoConfig?.extra?.forkBuild;
  const devWeb = Platform.OS === "web" && __DEV__;
  if (Platform.OS === "ios" || (devWeb && process.env.EXPO_PUBLIC_FORK_UPDATES_AS === "ios")) {
    return readIosBuild(forkBuild);
  }
  const parsed = ForkBuildSchema.safeParse(forkBuild);
  if (!parsed.success) return null;
  return Platform.OS === "android" || devWeb ? { platform: "android", build: parsed.data } : null;
}

/** Null without a time in the id: such a build cannot tell whether another one is newer. */
function readIosBuild(forkBuild: unknown): OwnForkBuild | null {
  const parsed = IosForkBuildSchema.safeParse(forkBuild);
  if (!parsed.success) return null;
  const builtAt = forkBuildTime(parsed.data.id);
  return builtAt ? { platform: "ios", build: { ...parsed.data, builtAt } } : null;
}
