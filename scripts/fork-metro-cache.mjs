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
// and Metro config, and the installed packages that transform. Other packages are files like any
// other, whose contents Metro checks itself.
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { gitRoot, hashInputs } from "./fork-build-lib.mjs";
import { DEPENDENCIES, patchedPackage } from "./fork-native-key.mjs";

const KEY_INPUTS = [
  "packages/app/app.config.js",
  "packages/app/babel-plugin-onnxruntime-web-glue.js",
  "packages/app/babel.config.js",
  "packages/app/metro.config.cjs",
  "packages/app/native-release-version.js",
];
const UNUSED_DAYS = 3;
// The packages babel.config.js and metro.config.cjs start from; all they need counts too.
const TRANSFORMERS = [
  "@babel/core",
  "@expo/metro",
  "@expo/metro-config",
  "@react-native/babel-preset",
  "@react-native/metro-config",
  "babel-plugin-react-compiler",
  "babel-preset-expo",
  "metro",
  "react-native-reanimated",
  "react-native-unistyles",
  "react-native-worklets",
];
// babel-preset-expo asks whether these are there, and which version.
const ASKED_FOR = ["expo", "expo-router", "react", "react-native"];

/** The lockfile's entry for `name` as the package at `from` finds it, or undefined. */
function resolvePackage(packages, from, name) {
  for (let folder = from; ; folder = folder.slice(0, Math.max(folder.lastIndexOf("/"), 0))) {
    const key = `${folder && `${folder}/`}node_modules/${name}`;
    if (packages[key]) return key;
    if (!folder) return undefined;
  }
}

/** Every package that takes part in a transform, with its version: `["metro@0.84.0 sha512-…"]`. */
export function transformPackages({ packages = {} }) {
  const found = new Set();
  const add = (from, name, deep) => {
    const key = resolvePackage(packages, from, name);
    if (!key || found.has(key)) return;
    found.add(key);
    const { dependencies, optionalDependencies } = packages[key];
    if (!deep) return;
    for (const need of Object.keys({ ...dependencies, ...optionalDependencies })) {
      add(key, need, true);
    }
  };
  for (const name of TRANSFORMERS) add("packages/app", name, true);
  for (const name of ASKED_FOR) add("packages/app", name, false);
  return [...found]
    .toSorted()
    .map((key) => `${key}@${packages[key].version} ${packages[key].integrity}`);
}

const patchPrefix = (file) => path.basename(file).replace(/[^+]+$/, "");

/** The temp directory a Metro run of a fork build uses. Removes folders unused for three days. */
export function metroTmpDir(root, base = path.join(os.homedir(), ".cache", "paseo-fork-metro")) {
  const read = (file) =>
    existsSync(path.join(root, file)) ? readFileSync(path.join(root, file), "utf8") : "{}";
  const packages = transformPackages(JSON.parse(read("package-lock.json")));
  const names = new Set(packages.map((one) => /node_modules\/((?:@[^/]+\/)?[^/@]+)@/.exec(one)[1]));
  const patches = (
    existsSync(path.join(root, "patches")) ? readdirSync(path.join(root, "patches")) : []
  )
    .filter((file) => names.has(patchedPackage(file)))
    .map((file) => `patches/${file}`);
  // Which of those patches are applied; the other fields of the script are notes and other patches.
  const list = read("scripts/postinstall-patches.mjs");
  const applied = patches.filter((file) => list.includes(`"${patchPrefix(file)}"`));
  const { scripts: _scripts, ...manifest } = JSON.parse(read("packages/app/package.json"));
  for (const group of DEPENDENCIES) delete manifest[group];
  const node = `node ${process.versions.node.split(".")[0]}`;
  const extra = [node, ...packages, ...applied, JSON.stringify(manifest)];
  const name = hashInputs(root, [...KEY_INPUTS, ...patches], extra).slice(0, 16);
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
