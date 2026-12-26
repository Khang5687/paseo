import { Platform } from "react-native";
import { afterEach, expect, it, vi } from "vitest";
import { readOwnForkBuild } from "./own-build";

const extra = vi.hoisted((): { forkBuild: unknown } => ({ forkBuild: null }));
vi.mock("expo-constants", () => ({ default: { expoConfig: { extra } } }));

const realOs = Platform.OS;

afterEach(() => {
  Object.assign(Platform, { OS: realOs });
});

async function buildOf(os: "ios" | "android", forkBuild: unknown) {
  Object.assign(Platform, { OS: os });
  extra.forkBuild = forkBuild;
  return readOwnForkBuild();
}

const id = "2026-12-26T054856Z";
const sha = "74cc4875aa8fe304b54f69cadc1e52786b361430";

it("knows the build and its time in the published iOS app, whose config has `{}` for the time", async () => {
  expect(await buildOf("ios", { id, sha, builtAt: {} })).toEqual({
    platform: "ios",
    build: { id, sha, builtAt: "2026-12-26T05:48:56Z" },
  });
});

it("is no fork build in the App Store app, nor in a try-out build without a time", async () => {
  expect(await buildOf("ios", null)).toBeNull();
  expect(await buildOf("ios", {})).toBeNull();
  expect(await buildOf("ios", { id: "test-card", sha, builtAt: {} })).toBeNull();
});

it("keeps the Android app's own time", async () => {
  const build = { id, sha, builtAt: "2026-12-26T06:01:12.223Z" };
  expect(await buildOf("android", build)).toEqual({ platform: "android", build });
});
