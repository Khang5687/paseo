import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { isNativeInput, nativeChanges, nativeKey, uncommitted } from "./fork-native-key.mjs";

describe("isNativeInput", () => {
  test.each([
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
  ])("%s reaches only the bundle or no phone app", (file) => {
    expect(isNativeInput(file)).toBe(false);
  });

  test.each([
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
  ])("%s needs a full build", (file) => {
    expect(isNativeInput(file)).toBe(true);
  });

  test("every image the app config names needs a full build", () => {
    const app = path.join(import.meta.dirname, "..", "packages", "app");
    const config = readFileSync(path.join(app, "app.config.js"), "utf8");
    const images = [...config.matchAll(/"\.\/(assets\/[^"]+)"/g)].map((match) => match[1]);
    expect(images).toContain("assets/images/icon.png");
    for (const image of images) {
      const file = statSync(path.join(app, image)).isDirectory() ? `${image}/icon.json` : image;
      expect(isNativeInput(`packages/app/${file}`), file).toBe(true);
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

    expect(nativeKey(root, script)).toBe(nativeKey(root, first));
    expect(nativeKey(root, native)).not.toBe(nativeKey(root, first));
    expect(nativeKey(root, first, ["java 21"])).not.toBe(nativeKey(root, first, ["java 17"]));
    expect(nativeChanges(root, first, script)).toEqual([]);
    expect(nativeChanges(root, first, native)).toEqual(["package-lock.json"]);
  });

  test("sees a native file that was moved without a change of content", () => {
    const first = commit({ "packages/app/modules/m/android/A.kt": "class A" });
    git("mv", "packages/app/modules/m/android/A.kt", "packages/app/modules/m/android/B.kt");
    const moved = commit({});
    expect(nativeKey(root, moved)).not.toBe(nativeKey(root, first));
  });

  test("reports files the commit does not have", () => {
    commit({ "a.ts": "1" });
    expect(uncommitted(root)).toBe("");
    writeFileSync(path.join(root, "new.kt"), "class New");
    expect(uncommitted(root)).toContain("new.kt");
  });
});
