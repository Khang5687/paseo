import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { isNativeInput, isNativePackage, nativeChanges, uncommitted } from "./fork-native-key.mjs";

const PLATFORMS = ["android", "ios"];

describe("isNativeInput", () => {
  for (const file of [
    "packages/app/src/app/_layout.tsx",
    "packages/app/src/native/NativeThing.ts",
    "packages/app/index.ts",
    "packages/app/babel.config.js",
    "packages/app/assets/images/editor-apps/zed.png",
    "packages/protocol/src/messages.ts",
    "packages/server/src/server/index.ts",
    "packages/desktop/native/mac/helper.swift",
    "packages/expo-two-way-audio/src/events.ts",
    "packages/app/modules/paseo-scroll/index.ts",
    "packages/app/modules/paseo-scroll/src/view.test.tsx",
    "packages/react-native-enriched-markdown/lib/module/web/styles.js",
    "packages/react-native-enriched-markdown/README.md",
    "packages/react-native-enriched-markdown/src/web/wasm/md4c.js",
    "packages/react-native-enriched-markdown/desktop/src/lib.rs",
    "packages/app/modules/paseo-scroll/android/src/androidTest/java/A.kt",
    "packages/app/public/index.html",
    "vitest.property-tests.ts",
    ".github/workflows/ci.yml",
    "scripts/fork-build.mjs",
    "docs/android.md",
  ]) {
    test(`${file} reaches only the bundle or no phone app`, () => {
      for (const platform of PLATFORMS) assert.equal(isNativeInput(file, platform), false);
    });
  }

  for (const file of [
    "package-lock.json",
    "package.json",
    ".tool-versions",
    "patches/react-native+0.86.0.patch",
    "packages/app/package.json",
    "packages/app/app.config.js",
    "packages/app/native-release-version.js",
    "packages/app/plugins/with-paste-input.js",
    "packages/app/assets/images/icon.png",
    "packages/app/scripts/verify-android-ndk.gradle",
    "packages/app/modules/paseo-scroll/app.plugin.js",
    "packages/react-native-enriched-markdown/src/EnrichedMarkdownTextNativeComponent.ts",
    "packages/react-native-enriched-markdown/cpp/md4c/md4c.c",
    "scripts/postinstall-patches.mjs",
    "packages/a-new-package/src/index.ts",
    "a-new-file",
  ]) {
    test(`${file} needs a full build`, () => {
      for (const platform of PLATFORMS) assert.equal(isNativeInput(file, platform), true);
    });
  }

  for (const [file, only] of [
    ["packages/app/modules/paseo-scroll/android/src/main/java/A.java", "android"],
    ["packages/client/android/build.gradle", "android"],
    ["scripts/fork-android-apk.mjs", "android"],
    ["packages/expo-two-way-audio/ios/Module.swift", "ios"],
    ["packages/react-native-enriched-markdown/ReactNativeEnrichedMarkdown.podspec", "ios"],
    ["packages/app/assets/images/Paseo.icon/icon.json", "ios"],
    [".github/workflows/fork-ios-ipa.yml", "ios"],
  ]) {
    test(`${file} needs a full build of ${only} alone`, () => {
      for (const platform of PLATFORMS) {
        assert.equal(isNativeInput(file, platform), platform === only);
      }
    });
  }

  test("every image the app config names needs a full build", () => {
    const app = path.join(import.meta.dirname, "..", "packages", "app");
    const config = readFileSync(path.join(app, "app.config.js"), "utf8");
    const images = [...config.matchAll(/"\.\/(assets\/[^"]+)"/g)].map((match) => match[1]);
    assert.ok(images.includes("assets/images/icon.png"));
    for (const image of images) {
      const file = statSync(path.join(app, image)).isDirectory() ? `${image}/icon.json` : image;
      assert.equal(isNativeInput(`packages/app/${file}`, "ios"), true, file);
    }
  });
});

test("every installed package with native code counts as one", (t) => {
  const root = path.join(import.meta.dirname, "..");
  if (!existsSync(path.join(root, "node_modules/react-native"))) return t.skip("not installed");
  const { packages } = JSON.parse(readFileSync(path.join(root, "package-lock.json"), "utf8"));
  // Compiled for the phone, or run while the phone app is compiled.
  const native =
    /^(android|apple|ios|expo-module\.config\.json|app\.plugin\.js|react-native\.config\.js)$|\.podspec$/;
  const missed = Object.entries(packages)
    .filter(([key, entry]) => key.includes("node_modules/") && !entry.link)
    .filter(
      ([key]) => /^(node_modules|packages\/app)\//.test(key) && existsSync(path.join(root, key)),
    )
    .filter(([key]) => readdirSync(path.join(root, key)).some((name) => native.test(name)))
    .filter(([key, entry]) => !isNativePackage(key, entry))
    .map(([key]) => key);
  assert.deepEqual(missed, []);
});

describe("nativeChanges", () => {
  let root;
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const commit = (files) => {
    for (const [file, value] of Object.entries(files)) {
      if (value === null) {
        rmSync(path.join(root, file));
        continue;
      }
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      const text = typeof value === "string" ? value : JSON.stringify(value);
      writeFileSync(path.join(root, file), text);
    }
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "c", "--no-verify");
    return git("rev-parse", "HEAD");
  };
  const changes = (from, to) =>
    PLATFORMS.map((platform) => nativeChanges(root, from, to, platform));
  const lock = (versions) => ({
    packages: Object.fromEntries(
      Object.entries(versions).map(([name, version]) => [
        `node_modules/${name}`,
        name === "pressable" ? { version, peerDependencies: { "react-native": "*" } } : { version },
      ]),
    ),
  });
  const patch = (name, files) =>
    Object.entries(files)
      .map(([file, line]) => {
        const at = `node_modules/${name}/${file}`;
        return `diff --git a/${at} b/${at}\n--- a/${at}\n+++ b/${at}\n@@ -1 +1 @@\n-old\n+${line}\n`;
      })
      .join("");

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), "fork-native-key-"));
    git("init", "-q");
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  test("JavaScript changes nothing; a native file changes its own platform", () => {
    const first = commit({ "packages/app/src/a.ts": "1" });
    const script = commit({ "packages/app/src/a.ts": "2", "packages/server/src/b.ts": "1" });
    const kotlin = commit({ "packages/app/modules/m/android/A.kt": "class A" });
    assert.deepEqual(changes(first, script), [[], []]);
    assert.deepEqual(changes(script, kotlin), [["packages/app/modules/m/android/A.kt"], []]);
  });

  test("a module for one platform is no change for the other", () => {
    const first = commit({ "a.ts": "1" });
    const module = "packages/app/modules/pencil";
    const added = commit({
      [`${module}/expo-module.config.json`]: { platforms: ["ios"] },
      [`${module}/package.json`]: { name: "pencil" },
      [`${module}/ios/P.swift`]: "1",
    });
    const plugin = commit({ [`${module}/app.plugin.js`]: "1" });
    const [android, ios] = changes(first, added);
    assert.deepEqual(android, []);
    assert.equal(ios.length, 3);
    assert.deepEqual(changes(added, plugin)[0], [`${module}/app.plugin.js`]);
  });

  test("sees a native file that was moved without a change of content", () => {
    const first = commit({ "packages/app/modules/m/android/A.kt": "class A" });
    git("mv", "packages/app/modules/m/android/A.kt", "packages/app/modules/m/android/B.kt");
    assert.equal(changes(first, commit({}))[0].length, 2);
  });

  test("of the lockfile only packages with native code count", () => {
    const first = commit({
      "package-lock.json": lock({ three: "1", pressable: "1", "react-native-svg": "1" }),
    });
    const javascript = commit({
      "package-lock.json": lock({ three: "2", new: "1", pressable: "1", "react-native-svg": "1" }),
    });
    const removed = commit({
      "package-lock.json": lock({ three: "2", new: "1", pressable: "2" }),
    });
    assert.deepEqual(changes(first, javascript), [[], []]);
    assert.deepEqual(changes(javascript, removed)[0], [
      "package-lock.json (node_modules/pressable)",
      "package-lock.json (node_modules/react-native-svg)",
    ]);
  });

  test("of package.json scripts and JavaScript packages do not count", () => {
    const app = "packages/app/package.json";
    const base = { version: "1", scripts: { a: "1" }, dependencies: { three: "1" } };
    const first = commit({ [app]: base, "package-lock.json": lock({ pressable: "1", new: "1" }) });
    const javascript = commit({
      [app]: { ...base, scripts: { a: "2" }, dependencies: { three: "2", new: "1" } },
    });
    const native = commit({
      [app]: { ...base, version: "2", dependencies: { pressable: "1" }, codegenConfig: {} },
    });
    assert.deepEqual(changes(first, javascript), [[], []]);
    assert.deepEqual(changes(javascript, native)[1], [
      `${app} (version)`,
      `${app} (codegenConfig)`,
      `${app} (pressable)`,
    ]);
  });

  test("of a patch only the files that changed in it count, each by what it is", () => {
    const name = "react-native-thing";
    const file = `patches/${name}+1.0.0.patch`;
    const files = { "src/a.ts": "1", "android/A.kt": "1", "ios/A.mm": "1" };
    const first = commit({ [file]: patch(name, files) });
    const javascript = commit({ [file]: patch(name, { ...files, "src/a.ts": "2" }) });
    const kotlin = commit({ [file]: patch(name, { ...files, "android/A.kt": "2" }) });
    const spec = commit({ [file]: patch(name, { ...files, "src/NativeA.ts": "1" }) });
    assert.deepEqual(changes(first, javascript), [[], []]);
    assert.deepEqual(changes(javascript, kotlin), [[`patches/ (${name}/android/A.kt)`], []]);
    assert.equal(changes(first, spec)[1].length, 1);
  });

  test("a patch that goes away or moves to a new version still counts", () => {
    const [old, now] = ["1.0.0", "1.1.0"].map(
      (version) => `patches/@a+react-native-b+${version}.patch`,
    );
    const text = patch("@a/react-native-b", { "android/A.kt": "1" });
    const first = commit({ [old]: text });
    const moved = commit({ [old]: null, [now]: text });
    const gone = commit({ [now]: null });
    assert.deepEqual(changes(first, moved), [[], []]);
    assert.deepEqual(changes(moved, gone), [["patches/ (@a/react-native-b/android/A.kt)"], []]);
  });

  test("patches of build tools and of packages outside the phone app", () => {
    const first = commit({ "a.ts": "1" });
    const other = commit({
      "patches/node-pty+1.0.0.patch": patch("node-pty", { "src/unix/pty.cc": "1" }),
      "patches/react-dom+1.0.0.patch": patch("react-dom", { "cjs/react-dom.js": "1" }),
    });
    const tool = commit({
      "patches/@expo+config-plugins+1.0.0.patch": patch("@expo/config-plugins", {
        "build/index.js": "1",
      }),
    });
    assert.deepEqual(changes(first, other), [[], []]);
    assert.deepEqual(
      changes(other, tool).map((one) => one.length),
      [1, 1],
    );
  });

  test("the list of patches counts by the patches it adds, its code always", () => {
    const list = "scripts/postinstall-patches.mjs";
    const script = (names, code = "apply();") =>
      `const all = [\n${names
        .map((name) => `  // Why.\n  {\n    patchPrefix: "${name}+",\n  },\n`)
        .join("")}];\n${code}\n`;
    const first = commit({
      [list]: script([]),
      "patches/i18next+1.0.0.patch": patch("i18next", { "dist/a.js": "1" }),
      "patches/react-native-c+1.0.0.patch": patch("react-native-c", { "ios/A.mm": "1" }),
    });
    const javascript = commit({ [list]: script(["i18next"]) });
    const native = commit({ [list]: script(["i18next", "react-native-c"]) });
    const code = commit({ [list]: script(["i18next", "react-native-c"], "applyAll();") });
    assert.deepEqual(changes(first, javascript), [[], []]);
    assert.deepEqual(changes(javascript, native), [[], ["patches/ (react-native-c/ios/A.mm)"]]);
    assert.deepEqual(changes(native, code), [[list], [list]]);
  });

  test("reports files the commit does not have", () => {
    commit({ "a.ts": "1" });
    assert.equal(uncommitted(root), "");
    writeFileSync(path.join(root, "new.kt"), "class New");
    assert.match(uncommitted(root), /new\.kt/);
  });
});
