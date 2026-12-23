import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, test } from "node:test";
import { isNativeInput, nativeChanges, nativeKey, uncommitted } from "./fork-native-key.mjs";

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
    ".github/workflows/ci.yml",
    "scripts/fork-build.mjs",
    "docs/android.md",
  ]) {
    test(`${file} reaches only the bundle or no phone app`, () => {
      assert.equal(isNativeInput(file), false);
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
    "packages/app/modules/paseo-scroll/android/src/main/java/A.java",
    "packages/expo-two-way-audio/ios/Module.swift",
    "packages/react-native-enriched-markdown/src/EnrichedMarkdownTextNativeComponent.ts",
    "packages/react-native-enriched-markdown/cpp/md4c/md4c.c",
    "packages/client/android/build.gradle",
    ".github/workflows/fork-ios-ipa.yml",
    "scripts/fork-android-apk.mjs",
    "scripts/postinstall-patches.mjs",
    "packages/a-new-package/src/index.ts",
    "a-new-file",
  ]) {
    test(`${file} needs a full build`, () => {
      assert.equal(isNativeInput(file), true);
    });
  }

  test("every image the app config names needs a full build", () => {
    const app = path.join(import.meta.dirname, "..", "packages", "app");
    const config = readFileSync(path.join(app, "app.config.js"), "utf8");
    const images = [...config.matchAll(/"\.\/(assets\/[^"]+)"/g)].map((match) => match[1]);
    assert.ok(images.includes("assets/images/icon.png"));
    for (const image of images) {
      const file = statSync(path.join(app, image)).isDirectory() ? `${image}/icon.json` : image;
      assert.equal(isNativeInput(`packages/app/${file}`), true, file);
    }
  });
});

describe("nativeKey", () => {
  let root;
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  const commit = (files) => {
    for (const [file, text] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), text);
    }
    git("add", "-A");
    git("-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "c", "--no-verify");
    return git("rev-parse", "HEAD");
  };

  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), "fork-native-key-"));
    git("init", "-q");
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  test("stays the same for JavaScript and changes for native files and outside values", () => {
    const first = commit({ "package-lock.json": "1", "packages/app/src/a.ts": "1" });
    const script = commit({ "packages/app/src/a.ts": "2", "packages/server/src/b.ts": "1" });
    const native = commit({ "package-lock.json": "2", "packages/app/src/a.ts": "3" });

    assert.equal(nativeKey(root, script), nativeKey(root, first));
    assert.notEqual(nativeKey(root, native), nativeKey(root, first));
    assert.notEqual(nativeKey(root, first, ["java 21"]), nativeKey(root, first, ["java 17"]));
    assert.deepEqual(nativeChanges(root, first, script), []);
    assert.deepEqual(nativeChanges(root, first, native), ["package-lock.json"]);
  });

  test("sees a native file that was moved without a change of content", () => {
    const first = commit({ "packages/app/modules/m/android/A.kt": "class A" });
    git("mv", "packages/app/modules/m/android/A.kt", "packages/app/modules/m/android/B.kt");
    const moved = commit({});
    assert.notEqual(nativeKey(root, moved), nativeKey(root, first));
  });

  test("reports files the commit does not have", () => {
    commit({ "a.ts": "1" });
    assert.equal(uncommitted(root), "");
    writeFileSync(path.join(root, "new.kt"), "class New");
    assert.match(uncommitted(root), /new\.kt/);
  });
});
