// Fork-only (Khang5687/paseo); never upstreamed.
// Decides whether two commits need the same native app. When they do, a build puts the new
// JavaScript into the last built APK or IPA instead of compiling it again (fork-android-apk.mjs,
// fork-ios-ipa.mjs). See "JavaScript-only builds" in docs/fork-updates.md.
//
// It compares the two commits file by file, from git alone. A path nobody listed counts as native, so
// a new folder or tool costs a full build, never a wrong app. Four kinds of file change often and
// rarely reach the native part, so what changed inside them decides: the lockfile, package.json,
// patches/ and the script that applies the patches.
import { spawnSync } from "node:child_process";
import path from "node:path";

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
  "packages/app/fastlane/",
  "packages/app/gpui/",
  "packages/app/maestro/",
  "packages/app/perf/",
  // The web app's page.
  "packages/app/public/",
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
  "paseo.json",
  "tsconfig.base.json",
  "tsconfig.json",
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
const TEST_OR_DOC =
  /(\.(test|spec)\.[cm]?[jt]sx?|\.md|(^|\/)(LICENSE|\.gitignore|vitest\.[^/]+))$|\/(__tests__|src\/(test|androidTest))\//;
// The parts of a native library for the website and for the desktop.
const NOT_PHONE = /^packages\/react-native-enriched-markdown\/(desktop|src\/web)\//;
// Native code outside a native library is a surprise, so it counts wherever it sits. The desktop
// app's own Mac files are the exception: they are in no phone app.
const NATIVE_SOURCE =
  /(\.(kt|kts|java|swift|m|mm|c|cc|cpp|h|hpp|gradle|podspec|cmake|entitlements)|\/(CMakeLists\.txt|Podfile|expo-module\.config\.json|react-native\.config\.[cm]?js|app\.plugin\.[cm]?js))$/;
const DESKTOP = /^packages\/(desktop|website)\//;
// React Native's codegen reads only specs with these names (its own filter in
// @react-native/codegen combine-js-to-schema) and generates native code from them.
const CODEGEN_SPEC = /(^|\/)(Native[^/]+|[^/]+NativeComponent)\.[jt]sx?$/;

// What only one of the two phone systems compiles.
const ONLY = {
  android: /(^|\/)android\/|^scripts\/fork-android-/,
  ios: /(^|\/)(ios|apple)\/|\.podspec$|^\.github\/workflows\/fork-ios-ipa\.yml$/,
};
const isOthers = (file, platform) =>
  !ONLY[platform].test(file) && ONLY[platform === "android" ? "ios" : "android"].test(file);

/** Whether a change to `file` (a path from the repo root) can change the app of `platform`. */
export function isNativeInput(file, platform) {
  if (isOthers(file, platform)) return false;
  if (file.startsWith(IOS_ICON)) return platform === "ios";
  if (NATIVE_FILES.has(file)) return true;
  if (TEST_OR_DOC.test(file) || NOT_NATIVE_FILES.has(file) || NOT_PHONE.test(file)) return false;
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

// ---- Files whose content decides --------------------------------------------------------------

// Packages that are compiled into the app or shape how it is compiled. All of them are named after
// React Native or Expo, or say in the lockfile that they need one of them; the code highlighter
// compiles the tree-sitter grammars. fork-native-key.test.mjs looks for others in node_modules.
const NATIVE_PACKAGE =
  /(^@?|\/)(expo|react-native|hermes)|^@config-plugins\/|tree-sitter|^(@bacons\/)?xcode$/;
const NATIVE_HOSTS = ["react-native", "expo", "expo-modules-core", "@expo/config-plugins"];

/** Whether the package at `key` of a lockfile, with its `entry` there, can shape the app. */
export function isNativePackage(key, entry) {
  if (NOT_NATIVE_FOLDERS.some((folder) => key.startsWith(folder))) return false;
  const needs = { ...entry?.dependencies, ...entry?.peerDependencies };
  return NATIVE_PACKAGE.test(packageName(key)) || NATIVE_HOSTS.some((host) => host in needs);
}

const packageName = (key) => key.split("node_modules/").pop();

const installed = (lock) =>
  Object.entries(lock?.packages ?? {}).filter(
    ([key, entry]) => key.includes("node_modules/") && !entry.link,
  );

function lockChanges({ before, after }) {
  const [old, now] = [before, after].map((text) => Object.fromEntries(installed(parse(text))));
  const what = (entry) => entry && `${entry.version} ${entry.resolved} ${entry.integrity}`;
  return union(old, now).filter(
    (key) => what(old[key]) !== what(now[key]) && isNativePackage(key, now[key] ?? old[key]),
  );
}

// Fields of package.json no phone build reads. The lockfile says which versions the names below
// mean, so of those only the names count: autolinking takes what the app asks for by name.
export const DEPENDENCIES = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
];
const NOT_NATIVE_FIELDS = new Set([
  ...DEPENDENCIES,
  "exports",
  "files",
  "lint-staged",
  "main",
  "overrides",
  "packageManager",
  "scripts",
  "types",
  "workspaces",
]);

function manifestChanges({ before, after, lock }) {
  if (before === null || after === null) return ["the file itself"];
  const [old, now] = [before, after].map(parse);
  const fields = union(old, now).filter(
    (field) =>
      !NOT_NATIVE_FIELDS.has(field) && JSON.stringify(old[field]) !== JSON.stringify(now[field]),
  );
  const names = DEPENDENCIES.flatMap((group) => {
    const [had, has] = [old[group] ?? {}, now[group] ?? {}];
    return union(had, has).filter((name) => name in had !== name in has);
  });
  return [...fields, ...names.filter((name) => isNativePackage(name, lock(name)))];
}

// These packages' JavaScript runs while the app is compiled, so any change of them counts.
const BUILD_TOOL = /^(@expo\/|@react-native\/|@config-plugins\/|expo-modules-autolinking$)/;
const JAVASCRIPT = /\.([cm]?[jt]sx?|map|css|md)$/;
const BUILD_SCRIPT =
  /(^|\/)(plugin|scripts|cli)\/|(^|\/)(app\.plugin|react-native\.config)\.[cm]?js$/;

function isNativePatch(name, file, platform) {
  if (BUILD_TOOL.test(name)) return true;
  if (isOthers(file, platform) || TEST_OR_DOC.test(file)) return false;
  if (!JAVASCRIPT.test(file) || CODEGEN_SPEC.test(file) || BUILD_SCRIPT.test(file)) return true;
  // React Native's own package holds the build scripts too.
  return name === "react-native" && !/^(Libraries|src)\//.test(file);
}

/** "patches/@a+b+1.2.3.patch" -> "@a/b"; a patch of a nested package names the innermost. */
export const patchedPackage = (file) =>
  path
    .basename(file, ".patch")
    .split("++")
    .pop()
    .replace(/\+[^+]+$/, "")
    .replace("+", "/");

/** What a package's patch does to each of its files: `{ "src/a.ts": "<hunks>" }`. */
function patchedFiles(text) {
  const sections = (text ?? "").split(/^diff --git /m).slice(1);
  return Object.fromEntries(
    sections.map((section) => {
      const file = /^a\/(\S+)/.exec(section)[1];
      const name = packageName(file);
      return [
        name
          .split("/")
          .slice(name.startsWith("@") ? 2 : 1)
          .join("/"),
        section,
      ];
    }),
  );
}

function patchChanges({ name, before, after, lock, platform }) {
  if (!isNativePackage(name, lock(name))) return [];
  const [old, now] = [before, after].map(patchedFiles);
  return union(old, now).filter(
    (file) => old[file] !== now[file] && isNativePatch(name, file, platform),
  );
}

// postinstall-patches.mjs is a list of the patches to apply, with notes, and the code that does it.
const PATCH_ENTRY = /\{[^{}]*patchPrefix:\s*"([^"]+)\+"[^{}]*\}/g;

/** The packages whose entry in that list changed, or null when the script itself did. */
function patchListChanges({ before, after }) {
  const [old, now] = [before, after].map((text) => {
    const code = (text ?? "").replace(/^\s*\/\/.*$/gm, "");
    return {
      entries: Object.fromEntries(
        [...code.matchAll(PATCH_ENTRY)].map((match) => [match[1].replace("+", "/"), match[0]]),
      ),
      rest: code.replace(PATCH_ENTRY, "").replace(/[\s,]+/g, " "),
    };
  });
  if (old.rest !== now.rest) return null;
  return union(old.entries, now.entries).filter((name) => old.entries[name] !== now.entries[name]);
}

const parse = (text) => (text ? JSON.parse(text) : {});
const union = (a, b) => [...new Set([...Object.keys(a), ...Object.keys(b)])];

/** Whether the local Expo module that holds `file` leaves `platform` out in both commits. */
function isOtherModule(file, platform, read) {
  const folder = /^packages\/app\/modules\/[^/]+\//.exec(file)?.[0];
  if (!folder) return false;
  const configs = read(`${folder}expo-module.config.json`).filter(Boolean).map(parse);
  return (
    configs.length > 0 &&
    configs.every(({ platforms }) => platforms?.length > 0 && !platforms.includes(platform)) &&
    // A config plugin runs for both.
    read(`${folder}app.plugin.js`).every((text) => text === null)
  );
}

/**
 * What differs between commits `from` and `to` that the app of `platform` ("android" or "ios") is
 * compiled from; empty when the same app fits both.
 */
export function nativeChanges(root, from, to, platform) {
  const files = git(root, ["diff", "--name-only", "--no-renames", "-z", from, to])
    .split("\0")
    .filter((file) => file && isNativeInput(file, platform));
  const show = (rev, file) =>
    file && git(root, ["ls-tree", "--name-only", rev, "--", file])
      ? git(root, ["show", `${rev}:${file}`])
      : null;
  const read = (file) => [show(from, file), show(to, file)];
  let locks;
  const lock = (name) => {
    locks ??= read("package-lock.json")
      .toReversed()
      .map((text) => installed(parse(text)));
    return locks.flat().find(([key]) => packageName(key) === name)?.[1];
  };
  // A patch whose version changed is another file, and still the same package's.
  const patches = [from, to].map((rev) => {
    const names = git(root, ["ls-tree", "-r", "--name-only", rev, "--", "patches/"]).split("\n");
    return new Map(names.filter(Boolean).map((file) => [patchedPackage(file), file]));
  });
  const patchOf = (name) => [show(from, patches[0].get(name)), show(to, patches[1].get(name))];
  const patched = new Map();

  const changes = files.flatMap((file) => {
    const [before, after] = file.startsWith("patches/") ? [] : read(file);
    const inside = (names) => names.map((name) => `${file} (${name})`);
    if (file === "package-lock.json") return inside(lockChanges({ before, after }));
    if (isOtherModule(file, platform, read)) return [];
    if (path.basename(file) === "package.json") {
      return inside(manifestChanges({ before, after, lock }));
    }
    if (file === "scripts/postinstall-patches.mjs") {
      const names = patchListChanges({ before, after });
      if (names === null) return [file];
      // Applying a patch for the first time does all that it holds.
      for (const name of names) patched.set(name, true);
      return [];
    }
    if (file.startsWith("patches/") && file.endsWith(".patch")) {
      const name = patchedPackage(file);
      if (!patched.has(name)) patched.set(name, false);
      return [];
    }
    return [file];
  });
  for (const [name, listed] of patched) {
    const [before, after] = patchOf(name);
    const ways = listed
      ? [
          { before: null, after },
          { before, after: null },
        ]
      : [{ before, after }];
    const inPackage = ways.flatMap((way) => patchChanges({ name, ...way, lock, platform }));
    changes.push(...[...new Set(inPackage)].map((file) => `patches/ (${name}/${file})`));
  }
  return changes;
}

/** Uncommitted changes, which no comparison of commits covers, or "" when the tree is clean. */
export function uncommitted(root) {
  return git(root, ["status", "--porcelain"]).trim();
}
