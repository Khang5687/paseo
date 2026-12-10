import { z } from "zod";
import { invokeDesktopCommand } from "@/desktop/electron/invoke";
import type { ForkBuildIdentity, ForkUpdatePlatform } from "./model";

// The desktop main process reads Contents/Resources/fork-build.json, which
// scripts/fork-mac-app.mjs writes into the fork's Mac app.
const ForkBuildSchema = z.object({
  id: z.string().nullable(),
  sha: z.string().min(1),
  builtAt: z.string().nullable(),
});

/** The fork build this Mac app is; null for any other desktop build. */
export async function readOwnForkBuild(): Promise<{
  platform: ForkUpdatePlatform;
  build: ForkBuildIdentity;
} | null> {
  const parsed = ForkBuildSchema.safeParse(await invokeDesktopCommand<unknown>("get_fork_build"));
  return parsed.success ? { platform: "mac", build: parsed.data } : null;
}
