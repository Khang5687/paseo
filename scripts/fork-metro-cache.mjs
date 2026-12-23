#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// Where the fork builds keep Metro's transform cache. Metro puts it in the temp directory every
// checkout on the machine shares, and `expo export:embed --reset-cache` (which the Gradle and Xcode
// steps always pass) empties it, so each APK build made its own bundle and the web bundles beside
// it start from nothing: 3 minutes instead of 15 seconds.
//
//   TMPDIR="$(node scripts/fork-metro-cache.mjs)" npx expo export ...   what a shell script does
//
// Every fork build on this machine shares one folder: Metro's keys hold file contents and paths
// relative to the app, so any checkout can use what another one transformed. What Metro leaves out
// of its keys goes into the folder's name: the app config (inlined into the web bundle), the Babel
// and Metro config, and the installed packages.
import { mkdirSync, readdirSync, rmSync, statSync, utimesSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { gitRoot, hashInputs } from "./fork-build-lib.mjs";

const KEY_INPUTS = [
  "package-lock.json",
  "packages/app/app.config.js",
  "packages/app/babel-plugin-onnxruntime-web-glue.js",
  "packages/app/babel.config.js",
  "packages/app/metro.config.cjs",
  "packages/app/native-release-version.js",
  "packages/app/package.json",
  "patches",
  "scripts/postinstall-patches.mjs",
];
const UNUSED_DAYS = 3;

/** The temp directory a Metro run of a fork build uses. Removes folders unused for three days. */
export function metroTmpDir(root, base = path.join(os.homedir(), ".cache", "paseo-fork-metro")) {
  const name = hashInputs(root, KEY_INPUTS, [process.version]).slice(0, 16);
  const dir = path.join(base, name);
  mkdirSync(dir, { recursive: true });
  const now = new Date();
  utimesSync(dir, now, now);
  for (const entry of readdirSync(base)) {
    const other = path.join(base, entry);
    const unusedMs = now.getTime() - statSync(other).mtimeMs;
    if (unusedMs > UNUSED_DAYS * 86_400_000) rmSync(other, { recursive: true, force: true });
  }
  return dir;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.stdout.write(`${metroTmpDir(gitRoot())}\n`);
}
