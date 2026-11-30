import Constants from "expo-constants";
import { Platform } from "react-native";
import { z } from "zod";
import type { ForkBuildIdentity, ForkUpdatePlatform } from "./model";

// app.config.js `extra.forkBuild`: set when scripts/fork-android-apk.mjs builds the fork APK.
const ForkBuildSchema = z.object({
  id: z.string().nullable(),
  sha: z.string().min(1),
  builtAt: z.string().nullable(),
});

/**
 * The fork build this app is, and which update it takes. Only the fork's Android app has one. A
 * web dev server started with PASEO_FORK_BUILD_SHA acts as that phone, so the card and the About
 * rows can be checked in a browser (docs/fork-updates.md).
 */
export async function readOwnForkBuild(): Promise<{
  platform: ForkUpdatePlatform;
  build: ForkBuildIdentity;
} | null> {
  const parsed = ForkBuildSchema.safeParse(Constants.expoConfig?.extra?.forkBuild);
  if (!parsed.success) return null;
  if (Platform.OS === "android" || (Platform.OS === "web" && __DEV__)) {
    return { platform: "android", build: parsed.data };
  }
  return null;
}
