#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// Makes packages/app/ios with `expo prebuild` for fork-ios-ipa.yml, unless the folder an earlier job
// left there (fork-kept.mjs) is of the same project: a new one has new files, and Xcode would do
// everything again. Arguments are part of the key: what makes the folder and git does not track.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gitRoot, readStamp } from "./fork-build-lib.mjs";
import { isMainModule } from "./is-main-module.mjs";
import { isNativeInput, isNativePackage } from "./fork-native-key.mjs";

// CocoaPods writes a source file's name into the project; what is in it only Xcode reads.
const SOURCE = /\.(?:c|cc|cpp|h|hpp|m|mm|swift)$/;

/** Changes with everything the project is made from: configs, podspecs, native packages, names. */
export function prebuildKey(root, extra = []) {
  const listed = execFileSync("git", ["ls-files", "-s", "-z", "--", "packages", "patches"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  const files = listed
    .split("\0")
    .filter(Boolean)
    .map((line) => ({ file: line.slice(line.indexOf("\t") + 1), blob: line.split(" ")[1] }))
    .filter(({ file }) => isNativeInput(file, "ios"))
    .map(({ file, blob }) => (SOURCE.test(file) ? file : `${file} ${blob}`));
  const lock = JSON.parse(readFileSync(path.join(root, "package-lock.json"), "utf8"));
  const packages = Object.entries(lock.packages)
    .filter(([key, entry]) => isNativePackage(key, entry))
    .map(([key, entry]) => `${key}@${entry.version} ${entry.integrity}`);
  const all = JSON.stringify([files, packages, extra]);
  return createHash("sha256").update(all).digest("hex");
}

if (isMainModule(import.meta.url)) {
  const root = gitRoot();
  const app = path.join(root, "packages/app");
  const stamp = path.join(app, "ios/.fork-prebuild-stamp");
  const key = prebuildKey(root, process.argv.slice(2));
  if (readStamp(stamp) === key) {
    process.stderr.write("[fork-ios-prebuild] skipped: the kept project is of the same inputs\n");
  } else {
    const args = ["expo", "prebuild", "--platform", "ios", "--clean", "--non-interactive"];
    execFileSync("npx", args, { cwd: app, stdio: "inherit" });
    writeFileSync(stamp, key);
  }
}
