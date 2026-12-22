// Fork-only (Khang5687/paseo); never upstreamed.
// Decides whether two commits need the same native app. When they do, a build puts the new
// JavaScript into the last built APK or IPA instead of compiling it again (fork-android-apk.mjs,
// fork-ios-ipa.mjs). See "JavaScript-only builds" in docs/fork-updates.md.
//
// The key is a hash over the git tree of the commit: every file, except the ones named here that
// can only reach the JavaScript bundle or no app at all. A path nobody listed counts as native, so
// a new folder or tool costs a full build, never a wrong app.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

// Whole folders that never reach the native part of the phone app.
const NOT_NATIVE_FOLDERS = [
  ".agents/",
  ".claude/",
  ".github/",
  "assets/",
  "docker/",
  "docs/",
  "fastlane/",
  "nix/",
  "packages/app/.eas/",
  // The bundle step copies the images JavaScript loads. The Android build compares those by itself.
  "packages/app/assets/",
  "packages/app/e2e/",
  "packages/app/gpui/",
  "packages/app/maestro/",
  "packages/app/perf/",
  "packages/app/scripts/",
  "packages/app/src/",
  "packages/app/test-stubs/",
  "packages/cli/",
  "packages/client/",
  "packages/desktop/",
  "packages/highlight/",
  "packages/plugin/",
  "packages/protocol/",
  "packages/relay/",
  "packages/server/",
  "packages/website/",
  "packages/workflows/",
  "plugin-examples/",
  "plugins/",
  "public-docs/",
  "scripts/",
  "skills/",
];
// Single files outside those folders. The two configs shape the bundle, which every build makes.
const NOT_NATIVE_FILES = new Set([
  ".dockerignore",
  ".gitattributes",
  ".gitignore",
  ".oxfmtrc.json",
  ".oxlintrc.json",
  "LICENSE",
  "cli-client-id",
  "flake.lock",
  "flake.nix",
  "knip.json",
  "lefthook.yml",
  "packages/app/babel-plugin-onnxruntime-web-glue.js",
  "packages/app/babel.config.js",
  "packages/app/eslint.config.js",
  "packages/app/global.d.ts",
  "packages/app/index.ts",
  "packages/app/metro.config.cjs",
  "packages/app/playwright.config.ts",
  "packages/app/playwright.profile.config.ts",
  "packages/app/vitest.config.ts",
  "paseo.json",
  "tsconfig.base.json",
  "tsconfig.json",
  "vitest.config.ts",
]);
// Files inside those folders that do shape the native app. The images are the ones app.config.js
// names (icons, splash); fork-native-key.test.mjs fails when it names another.
const NATIVE_FILES = new Set([
  ".github/workflows/fork-ios-ipa.yml",
  "packages/app/assets/images/android-icon-foreground.png",
  "packages/app/assets/images/android-icon-monochrome.png",
  "packages/app/assets/images/favicon.png",
  "packages/app/assets/images/icon.png",
  "packages/app/assets/images/notification-icon.png",
  "packages/app/assets/images/splash-icon.png",
  "scripts/fork-android-apk.mjs",
  "scripts/fork-android-r8.mjs",
  "scripts/postinstall-patches.mjs",
]);
// Native libraries of our own: their TypeScript, and the JavaScript in lib/ made from it, are
// bundled like the app's; the rest is compiled.
const NATIVE_LIBRARIES = [
  "packages/app/modules/",
  "packages/expo-two-way-audio/",
  "packages/react-native-enriched-markdown/",
];
// The iOS app icon, a folder.
const IOS_ICON = "packages/app/assets/images/Paseo.icon/";
const TEST_OR_DOC = /(\.(test|spec)\.[cm]?[jt]sx?|\.md)$/;
// Native code outside a native library is a surprise, so it counts wherever it sits. The desktop
// app's own Mac files are the exception: they are in no phone app.
const NATIVE_SOURCE =
  /(\.(kt|kts|java|swift|m|mm|c|cc|cpp|h|hpp|gradle|podspec|cmake|entitlements)|\/(CMakeLists\.txt|Podfile|expo-module\.config\.json|react-native\.config\.[cm]?js|app\.plugin\.[cm]?js))$/;
const DESKTOP = /^packages\/(desktop|website)\//;
// React Native's codegen reads only specs with these names (its own filter in
// @react-native/codegen combine-js-to-schema) and generates native code from them.
const CODEGEN_SPEC = /(^|\/)(Native[^/]+|[^/]+NativeComponent)\.[jt]sx?$/;

/** Whether a change to `file` (a path from the repo root) can change the compiled phone app. */
export function isNativeInput(file) {
  if (NATIVE_FILES.has(file) || file.startsWith(IOS_ICON)) return true;
  if (TEST_OR_DOC.test(file) || NOT_NATIVE_FILES.has(file)) return false;
  if (NATIVE_LIBRARIES.some((folder) => file.startsWith(folder))) {
    return CODEGEN_SPEC.test(file) || !/(\.tsx?|\/lib\/.+\.js(\.map)?)$/.test(file);
  }
  if (NATIVE_SOURCE.test(file) && !DESKTOP.test(file)) return true;
  return !NOT_NATIVE_FOLDERS.some((folder) => file.startsWith(folder));
}

function git(root, args) {
  const result = spawnSync("git", args, {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")}: ${result.stderr.trim()}`);
  return result.stdout;
}

/**
 * The key of commit `rev`: equal keys mean the same compiled app. `extra` adds what git cannot see
 * (toolchain versions, build variables, secret files' hashes).
 */
export function nativeKey(root, rev, extra = []) {
  const hash = createHash("sha256");
  for (const value of extra) hash.update(`${value}\0`);
  for (const entry of git(root, ["ls-tree", "-r", "-z", rev]).split("\0")) {
    // "<mode> blob <sha>\t<path>"
    if (entry && isNativeInput(entry.slice(entry.indexOf("\t") + 1))) hash.update(`${entry}\0`);
  }
  return hash.digest("hex");
}

/** The native inputs that differ between two commits: why a full build runs. */
export function nativeChanges(root, from, to) {
  return git(root, ["diff", "--name-only", "--no-renames", "-z", from, to])
    .split("\0")
    .filter((file) => file && isNativeInput(file));
}

/** Uncommitted changes the key of HEAD does not cover, or "" when the tree is clean. */
export function uncommitted(root) {
  return git(root, ["status", "--porcelain"]).trim();
}
