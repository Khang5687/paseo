// Fork-only (Khang5687/paseo); never upstreamed.
// Makes the JavaScript part of the phone app on its own, with the commands the Gradle and Xcode
// builds run, so a build can put it into an app that is already compiled (fork-android-apk.mjs,
// fork-ios-ipa.mjs). What the native builds would add on top is nothing: an APK swapped this way
// has the same files as a full build of the same commit ("JavaScript-only builds" in
// docs/fork-updates.md).
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { heavy } from "./fork-heavy.mjs";
import { metroTmpDir } from "./fork-metro-cache.mjs";

// First 8 bytes of every Hermes bytecode file, then its version as a 32-bit number.
const HERMES_MAGIC = 0x1f1903c103bc1fc6n;

/** The bytecode version of a compiled bundle; the app's Hermes runs that one and no other. */
export function hermesVersion(bundle) {
  if (bundle.length < 12 || bundle.readBigUInt64LE(0) !== HERMES_MAGIC) {
    throw new Error("the bundle is not Hermes bytecode");
  }
  return bundle.readUInt32LE(8);
}

/** Every file under `dir` as `{ name, data }`, names relative to it, sorted. */
export function readTree(dir) {
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort()
    .map((file) => ({ name: path.relative(dir, file), data: readFileSync(file) }));
}

/** One hash over the names and contents of `dir`: whether two builds bundle the same images. */
export function treeHash(dir) {
  const hash = createHash("sha256");
  for (const { name, data } of readTree(dir)) hash.update(`${name}\0${data.length}\0`).update(data);
  return hash.digest("hex");
}

/**
 * Bundles the app for `platform` ("android" or "ios") into `out` (emptied first). Returns
 * `{ bundle, assets, appConfig }`: the Hermes bytecode, the folder that holds the images the bundle
 * names (as Android resource folders, or as the iOS app's `assets/`), and expo-constants'
 * app.config. `env` is the app's build environment (APP_VARIANT, PASEO_FORK_BUILD_*).
 */
export function bundleApp({ root, platform, out, env, timer, log }) {
  const app = path.join(root, "packages/app");
  const resolve = createRequire(path.join(app, "package.json")).resolve;
  const assets = path.join(out, "assets");
  // The names Gradle and Xcode use: the map's name ends up in the script, and the script's hash in
  // the bytecode, so with these the result equals a full build's byte for byte.
  const android = platform === "android";
  const script = path.join(out, android ? "index.android.bundle" : "main.jsbundle");
  const bundle = `${script}.hbc`;
  rmSync(out, { recursive: true, force: true });
  mkdirSync(assets, { recursive: true });

  const run = (name, command, args, extraEnv = {}) =>
    timer.run(name, () => {
      log(`${command} ${args.join(" ")}`);
      const childEnv = {
        ...env,
        NODE_ENV: "production",
        TMPDIR: metroTmpDir(root),
        ...extraEnv,
      };
      const [first, rest] = heavy(command, args, childEnv);
      const done = spawnSync(first, rest, { cwd: app, env: childEnv, stdio: ["ignore", 2, 2] });
      if (done.status !== 0) throw new Error(`${name} failed (exit ${done.status})`);
    });

  // The arguments of BundleHermesCTask.kt and react-native-xcode.sh, without --reset-cache. Only
  // Gradle asks for source maps, and asking changes the bytecode, so only Android does here.
  run(`bundle ${platform}`, "npx", [
    "expo",
    "export:embed",
    "--platform",
    platform,
    "--dev",
    "false",
    "--entry-file",
    path.join(app, "index.ts"),
    "--bundle-output",
    script,
    "--assets-dest",
    assets,
    ...(android ? ["--sourcemap-output", `${script}.packager.map`] : []),
    "--minify",
    "false",
  ]);
  const hermes = path.dirname(
    createRequire(resolve("react-native/package.json")).resolve("hermes-compiler/package.json"),
  );
  const host = process.platform === "darwin" ? "osx-bin" : "linux64-bin";
  // One thread for over a minute, the longest step of a JavaScript-only build. Letting malloc keep
  // its memory saves about an eighth of it; the output is the same.
  const keepMemory = ["top_pad=268435456", "trim_threshold=4294967296", "mmap_threshold=4294967296"]
    .map((setting) => `glibc.malloc.${setting}`)
    .join(":");
  run(
    `hermes ${platform}`,
    path.join(hermes, "hermesc", host, "hermesc"),
    [
      "-w",
      "-emit-binary",
      "-max-diagnostic-width=80",
      "-O",
      ...(android ? ["-output-source-map"] : []),
      "-out",
      bundle,
      script,
    ],
    { GLIBC_TUNABLES: keepMemory },
  );
  run(`app.config ${platform}`, "node", [
    path.join(path.dirname(resolve("expo-constants/package.json")), "scripts/getAppConfig.js"),
    app,
    out,
  ]);
  return { bundle, assets, appConfig: path.join(out, "app.config") };
}
