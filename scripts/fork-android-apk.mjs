#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// Builds the fork Android app ("Paseo Debug", sh.paseo.debug, arm64) from the current checkout
// and checks the APK. See "Build it" in CLAUDE.md.
//
//   node scripts/fork-android-apk.mjs            build, copy to ~/Downloads/paseo-fork-main.apk
//   node scripts/fork-android-apk.mjs --dry-run  say what would run; change nothing
//   --out <path>   copy the APK there instead
//   --full         compile the app even when only JavaScript changed
//   --plan         only say which it would be: exit 0 JavaScript alone, 6 a full build
//   --js <dir>     the JavaScript GitHub made from this commit (fork-apps.mjs) into the last full
//                  build; exit 6 when that needs a full build after all
//   --shell <dir>  the full build GitHub made from this commit: check it and keep it as the last one
//
// Only JavaScript changed since the last full build (fork-native-key.mjs): the new bundle goes into
// that build's APK, kept in ~/.cache/paseo-fork-shell/android, and Gradle never starts. The result
// has the files a full build would have; see "JavaScript-only builds" in docs/fork-updates.md. Any
// doubt (uncommitted changes, another native input, other images, another bytecode version, a
// failed step) is a full build.
//
// A full build is incremental: packages/app/android and its build directory are kept.
// `expo prebuild --clean` runs only when the native config changed (app.config.js, the app's
// package.json, config plugins, local module plugins, image assets, patches/, versions of native
// dependencies, the .secrets files, the variant env), or android/ is missing. Gradle runs with its
// build cache. Exit 4: not enough free disk.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { heavy } from "./fork-heavy.mjs";
import {
  ANDROID_MIN_FREE_GB,
  createTimer,
  freeGb,
  gitRoot,
  hashInputs,
  readStamp,
} from "./fork-build-lib.mjs";
import { checkApk } from "./fork-android-r8.mjs";
import { bundleApp, hermesVersion, treeHash } from "./fork-js-bundle.mjs";
import { metroTmpDir } from "./fork-metro-cache.mjs";
import { nativeChanges, uncommitted } from "./fork-native-key.mjs";
import { readEntry, rewriteZip } from "./fork-zip.mjs";

const { values: args } = parseArgs({
  options: {
    "dry-run": { type: "boolean", default: false },
    out: { type: "string", default: path.join(os.homedir(), "Downloads", "paseo-fork-main.apk") },
    full: { type: "boolean", default: false },
    plan: { type: "boolean", default: false },
    js: { type: "string" },
    shell: { type: "string" },
  },
});
const dryRun = args["dry-run"];
const log = (message) => process.stderr.write(`[fork-android-apk] ${message}\n`);
const fail = (message, code = 1) => {
  log(message);
  process.exit(code);
};

const root = gitRoot();
const app = path.join(root, "packages/app");
const android = path.join(app, "android");
const timer = createTimer(log);
const PACKAGE_ID = "sh.paseo.debug";

// Without these the APK installs but never receives a push (CLAUDE.md "Running the fork").
const SECRETS = [".secrets/google-services.debug.json", ".secrets/eas.json"];
const missingSecrets = SECRETS.filter((file) => !existsSync(path.join(app, file)));
if (missingSecrets.length > 0) {
  const message = `missing ${missingSecrets.map((file) => `packages/app/${file}`).join(", ")}`;
  if (!dryRun) fail(message);
  log(`${message} (dry run continues)`);
}

// The Mac uses Homebrew's JDK and Android Studio's SDK; Linux (the build host) uses the mise
// installs .tool-versions pins, where .mise.toml points ANDROID_HOME.
function misePin(tool) {
  const pin = readFileSync(path.join(root, ".tool-versions"), "utf8")
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .find(([name]) => name === tool)?.[1];
  if (!pin) fail(`.tool-versions pins no ${tool}`);
  return pin;
}
const miseInstall = (tool) =>
  path.join(os.homedir(), ".local/share/mise/installs", tool, misePin(tool));
const linux = process.platform === "linux";
const env = {
  ...process.env,
  JAVA_HOME:
    process.env.JAVA_HOME ?? (linux ? miseInstall("java") : "/opt/homebrew/opt/openjdk@21"),
  ANDROID_HOME:
    process.env.ANDROID_HOME ??
    (linux ? miseInstall("android-sdk") : path.join(os.homedir(), "Library/Android/sdk")),
  APP_VARIANT: "development",
  NODE_ENV: "production",
  // The fork build this APK is (app.config.js extra.forkBuild), for the update feed
  // (docs/fork-updates.md). fork-build.mjs passes its run's id.
  PASEO_FORK_BUILD_SHA: execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: root,
    encoding: "utf8",
  }).trim(),
  PASEO_FORK_BUILD_ID: process.env.PASEO_FORK_BUILD_ID ?? "",
  PASEO_FORK_BUILD_TIME: new Date().toISOString(),
};
// Gradle installs the platform, build tools and NDK the app needs into ANDROID_HOME, but only
// once their licenses are accepted there. mise's SDK starts with cmdline-tools alone.
if (linux && !existsSync(path.join(env.ANDROID_HOME, "licenses"))) {
  const sdkmanager = path.join(
    env.ANDROID_HOME,
    "cmdline-tools",
    misePin("android-sdk"),
    "bin/sdkmanager",
  );
  const message = `no accepted SDK licenses in ${env.ANDROID_HOME}; run: yes | ${sdkmanager} --sdk_root=${env.ANDROID_HOME} --licenses`;
  if (!dryRun) fail(message);
  log(`${message} (dry run continues)`);
}

const secretStamps = SECRETS.map((file) => readStamp(path.join(app, file)));
const variant = ["APP_VARIANT", "PASEO_FDROID_BUILD", "PASEO_WATCHDOG_BUILD", "PASEO_PROFILE_BUILD"]
  .map((name) => `${name}=${env[name] ?? ""}`)
  .join(" ");

function buildTool(name) {
  const dir = path.join(env.ANDROID_HOME, "build-tools");
  const newest = (existsSync(dir) ? readdirSync(dir) : [])
    .filter((version) => existsSync(path.join(dir, version, name)))
    .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
    .at(-1);
  if (!newest) throw new Error(`no ${name} under ${dir}`);
  return path.join(dir, newest, name);
}
const toolOutput = (name, toolArgs) =>
  execFileSync(buildTool(name), toolArgs, { env, encoding: "utf8" });

// Every APK passes this, swapped or compiled: package and version, and R8 must keep what native
// libraries find by name, or the app aborts at first use (docs/realtime-voice.md, Hey Jarvis). No
// mapping means the build was not minified.
function verifyApk(apk, mappingPath) {
  const badging = toolOutput("aapt2", ["dump", "badging", apk]);
  const found = /^package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'/m.exec(badging);
  const { getNativeReleaseVersion } = createRequire(import.meta.url)(
    path.join(app, "native-release-version.js"),
  );
  const pkgVersion = JSON.parse(readFileSync(path.join(app, "package.json"), "utf8")).version;
  const expected = getNativeReleaseVersion(pkgVersion);
  const actual = found ? `${found[1]} ${found[3]} (${found[2]})` : "unreadable badging";
  const want = `${PACKAGE_ID} ${expected.appVersion} (${expected.androidVersionCode})`;
  if (actual !== want) fail(`APK is ${actual}, expected ${want}`);
  log(`${apk}: ${actual}`);
  if (existsSync(mappingPath)) {
    const problems = checkApk(apk, readFileSync(mappingPath, "utf8"));
    for (const problem of problems) log(`R8: ${problem}`);
    if (problems.length > 0) {
      fail("R8 stripped classes a native library finds by name; add a keep rule");
    }
    log("R8: every class a native library names is kept");
  } else {
    log("R8: no mapping.txt (build not minified), JNI keep check skipped");
  }
}

// The last full build, kept for the builds that change only JavaScript: its APK, R8's mapping, the
// key it was signed with, and shell.json, written last so a half-made one is never used. Its key
// holds what git cannot see: the toolchain, the variant and the secret files.
const shell = path.join(os.homedir(), ".cache", "paseo-fork-shell", "android");
const shellFile = (name) => path.join(shell, name);
const KEYSTORE = ["--ks-pass", "pass:android", "--ks-key-alias", "androiddebugkey"];
const signer = (apk) =>
  /certificate SHA-256 digest: (\w+)/.exec(
    toolOutput("apksigner", ["verify", "--print-certs", apk]),
  )?.[1];
/** Signs the way Gradle signs this app: v2 alone (minSdk 29). */
function sign(from, to, keystore) {
  const schemes = ["v1", "v3", "v4"].map((scheme) => `--${scheme}-signing-enabled=false`);
  // It also aligns the entries as it writes them, native libraries to 16 KB pages.
  toolOutput("apksigner", ["sign", "--ks", keystore, ...KEYSTORE, ...schemes, "--out", to, from]);
  toolOutput("zipalign", ["-c", "-P", "16", "4", to]);
}
const appKey = () =>
  createHash("sha256")
    .update([variant, env.JAVA_HOME, env.ANDROID_HOME, ...secretStamps].join("\0"))
    .digest("hex");

function saveShell(apk, mappingPath) {
  rmSync(shell, { recursive: true, force: true });
  if (uncommitted(root)) return log("uncommitted changes: this APK is not kept for later builds");
  mkdirSync(shell, { recursive: true });
  copyFileSync(apk, shellFile("app.apk"));
  if (existsSync(mappingPath)) copyFileSync(mappingPath, shellFile("mapping.txt"));
  copyFileSync(path.join(android, "app/debug.keystore"), shellFile("debug.keystore"));
  const bundle = path.join(
    android,
    "app/build/generated/assets/react/release/index.android.bundle",
  );
  const meta = {
    key: appKey(),
    sha: env.PASEO_FORK_BUILD_SHA,
    images: treeHash(path.join(android, "app/build/generated/res/react/release")),
    hermes: hermesVersion(readFileSync(bundle)),
    signer: signer(apk),
  };
  writeFileSync(shellFile("shell.json"), `${JSON.stringify(meta, null, 2)}\n`);
}

/** Why this build must compile the app, or null when the last full build's APK fits. */
function fullBuildReason() {
  if (args.full) return "--full";
  if (!existsSync(shellFile("shell.json"))) return "no earlier full build is kept";
  if (uncommitted(root)) return "uncommitted changes";
  const meta = JSON.parse(readFileSync(shellFile("shell.json"), "utf8"));
  if (meta.key !== appKey()) return "the toolchain, the variant or a secret file changed";
  let changed;
  try {
    changed = nativeChanges(root, meta.sha, "HEAD", "android");
  } catch (error) {
    return `the kept build's commit cannot be compared: ${error.message}`;
  }
  const shown = changed.slice(0, 5).join(", ");
  return changed.length > 0
    ? `${changed.length} native input(s) changed since ${meta.sha.slice(0, 9)}: ${shown}`
    : null;
}

/**
 * The JavaScript in `dir`, made on GitHub. app.config holds values of the .secrets files, which
 * GitHub does not have, so it is the kept APK's: every other input of it is a native one, and the
 * build's own id, commit and time go in here.
 */
function readJavaScript(dir) {
  const kept = readEntry(readFileSync(shellFile("app.apk")), "assets/app.config");
  const config = JSON.parse(kept.toString("utf8"));
  config.extra.forkBuild = {
    id: env.PASEO_FORK_BUILD_ID || null,
    sha: env.PASEO_FORK_BUILD_SHA,
    builtAt: env.PASEO_FORK_BUILD_TIME,
  };
  return {
    bundle: path.join(dir, "bundle.hbc"),
    assets: path.join(dir, "assets"),
    appConfig: Buffer.from(JSON.stringify(config)),
  };
}

/** Puts this commit's JavaScript into the kept APK. Throws when the result would not fit. */
function swapJavaScript() {
  const meta = JSON.parse(readFileSync(shellFile("shell.json"), "utf8"));
  const work = mkdtempSync(path.join(os.tmpdir(), "fork-android-swap-"));
  const bundleHere = () => {
    const out = path.join(work, "js");
    const made = bundleApp({ root, platform: "android", out, env, timer, log });
    return { ...made, appConfig: readFileSync(made.appConfig) };
  };
  try {
    const made = args.js ? readJavaScript(args.js) : bundleHere();
    // Android compiles images into its resource table, so a new or changed one needs Gradle.
    if (treeHash(made.assets) !== meta.images) throw new Error("the bundle's images changed");
    const bundle = readFileSync(made.bundle);
    if (hermesVersion(bundle) !== meta.hermes) throw new Error("the bytecode version changed");
    timer.run("swap and sign", () => {
      const unsigned = path.join(work, "unsigned.apk");
      const signed = path.join(work, "signed.apk");
      rewriteZip({
        source: shellFile("app.apk"),
        target: unsigned,
        drop: () => false,
        add: [
          { name: "assets/index.android.bundle", data: bundle, stored: true },
          { name: "assets/app.config", data: made.appConfig },
        ],
      });
      sign(unsigned, signed, shellFile("debug.keystore"));
      if (signer(signed) !== meta.signer) throw new Error("signed with another key");
      copyFileSync(signed, args.out);
    });
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

/**
 * Fails when GitHub's copies of the two secret files are not this machine's: the APK would install
 * and never receive a push.
 */
function verifySecrets(apk) {
  const [google, eas] = SECRETS.map((file) =>
    JSON.parse(readFileSync(path.join(app, file), "utf8")),
  );
  const appId = google.client.find(
    ({ client_info: info }) => info.android_client_info.package_name === PACKAGE_ID,
  )?.client_info.mobilesdk_app_id;
  const resources = execFileSync(buildTool("aapt2"), ["dump", "resources", apk], {
    encoding: "utf8",
    maxBuffer: 512 * 1024 * 1024,
  });
  const built = /string\/google_app_id\n\s*\(\) "([^"]*)"/.exec(resources)?.[1];
  const config = JSON.parse(readEntry(readFileSync(apk), "assets/app.config").toString("utf8"));
  if (!appId || built !== appId || config.extra.eas?.projectId !== eas.projectId) {
    fail("the APK's push credentials are not this machine's: update the repo secrets");
  }
}

/** Checks the full build in `dir`, made on GitHub, and keeps it as the last one here. */
function takeShell(dir) {
  const meta = JSON.parse(readFileSync(path.join(dir, "shell.json"), "utf8"));
  if (meta.sha !== env.PASEO_FORK_BUILD_SHA) fail(`the full build is of ${meta.sha}`);
  const apk = path.join(dir, "app.apk");
  // This machine signs, with the key of the last full build.
  const keystore = existsSync(shellFile("debug.keystore"))
    ? shellFile("debug.keystore")
    : path.join(dir, "debug.keystore");
  const unsigned = path.join(dir, "github.apk");
  renameSync(apk, unsigned);
  timer.run("sign", () => sign(unsigned, apk, keystore));
  copyFileSync(keystore, path.join(dir, "keystore"));
  // Android installs an update only when the same key signed it.
  const last = existsSync(shellFile("shell.json"))
    ? JSON.parse(readFileSync(shellFile("shell.json"), "utf8")).signer
    : meta.signer;
  if (signer(apk) !== last) fail("signed with another key than the last full build");
  verifySecrets(apk);
  verifyApk(apk, path.join(dir, "mapping.txt"));
  copyFileSync(apk, args.out);
  rmSync(shell, { recursive: true, force: true });
  mkdirSync(shell, { recursive: true });
  copyFileSync(path.join(dir, "keystore"), shellFile("debug.keystore"));
  for (const name of ["app.apk", "mapping.txt"]) {
    if (existsSync(path.join(dir, name))) copyFileSync(path.join(dir, name), shellFile(name));
  }
  // The key holds this machine's toolchain and secret files, so it is this machine's to write.
  const kept = `${JSON.stringify({ ...meta, key: appKey() }, null, 2)}\n`;
  writeFileSync(shellFile("shell.json"), kept);
}

if (args.plan) {
  const reason = fullBuildReason();
  fail(reason ?? "only JavaScript changed since the last full build", reason ? 6 : 0);
}
if (args.shell) {
  takeShell(args.shell);
  process.exit(0);
}
if (args.js) {
  const reason = fullBuildReason();
  if (reason) fail(`full build: ${reason}`, 6);
  try {
    swapJavaScript();
  } catch (error) {
    fail(`full build: ${error.message}`, 6);
  }
  verifyApk(args.out, shellFile("mapping.txt"));
  log("only JavaScript changed: swapped into the last full build");
  process.stderr.write(`${timer.table()}\n`);
  process.exit(0);
}

const free = freeGb();
if (free < ANDROID_MIN_FREE_GB) {
  const message = `${free.toFixed(1)} GB free; the APK build needs ${ANDROID_MIN_FREE_GB} GB`;
  if (!dryRun) fail(`${message}. Free disk space and rerun.`, 4);
  log(`${message} (dry run continues)`);
}

function run(name, command, commandArgs, cwd) {
  if (dryRun) return timer.record(name, 0, "would run");
  timer.run(name, () => {
    log(`${command} ${commandArgs.join(" ")}`);
    const [first, rest] = heavy(command, commandArgs, env);
    const result = spawnSync(first, rest, { cwd, env, stdio: ["ignore", 2, 2] });
    if (result.status !== 0) fail(`${name} failed (exit ${result.status})`);
  });
}

timer.run("prepare", () => {
  const prepare = ["scripts/fork-prepare.mjs", ...(dryRun ? ["--dry-run"] : [])];
  // process.env, not env: npm ci under NODE_ENV=production leaves out devDependencies.
  const result = spawnSync("node", prepare, { cwd: root, stdio: ["ignore", 2, 2] });
  if (result.status !== 0) fail(`prepare failed (exit ${result.status})`);
});

const fullReason = fullBuildReason();
if (fullReason === null) {
  if (dryRun) {
    timer.record("JavaScript swap", 0, "would run");
    process.stderr.write(`${timer.table()}\n`);
    process.exit(0);
  }
  try {
    swapJavaScript();
    verifyApk(args.out, shellFile("mapping.txt"));
    log("only JavaScript changed: swapped into the last full build");
    process.stderr.write(`${timer.table()}\n`);
    process.exit(0);
  } catch (error) {
    log(`full build: the swap did not work: ${error.message}`);
  }
} else {
  log(`full build: ${fullReason}`);
}

// Gradle bundles the app with --reset-cache, which the Expo CLI ignores only under CI. The
// cache's own folder keys what Metro does not (fork-metro-cache.mjs).
env.CI = "1";
if (!dryRun) env.TMPDIR = metroTmpDir(root);

// Prebuild bakes config plugins, icons, google-services.json and the version into android/.
// Autolinking and native sources are Gradle inputs and need no prebuild.
function nativeDependencyVersions() {
  const lock = JSON.parse(readFileSync(path.join(root, "package-lock.json"), "utf8"));
  const native = [];
  for (const [key, entry] of Object.entries(lock.packages ?? {})) {
    if (!key.includes("node_modules/") || entry.link) continue;
    const dir = path.join(root, key);
    if (
      existsSync(path.join(dir, "android")) ||
      existsSync(path.join(dir, "app.plugin.js")) ||
      existsSync(path.join(dir, "expo-module.config.json"))
    ) {
      native.push(`${key}@${entry.version}`);
    }
  }
  return native.sort();
}
const nativeKey = timer.run("hash native config", () => {
  const modulePlugins = readdirSync(path.join(app, "modules")).flatMap((name) =>
    ["app.plugin.js", "expo-module.config.json"].map(
      (file) => `packages/app/modules/${name}/${file}`,
    ),
  );
  return hashInputs(
    root,
    [
      "packages/app/app.config.js",
      "packages/app/package.json",
      "packages/app/native-release-version.js",
      "packages/app/plugins",
      "packages/app/assets/images",
      "patches",
      ...modulePlugins,
    ],
    [variant, ...secretStamps, ...nativeDependencyVersions()],
  );
});
const prebuildStamp = path.join(android, ".fork-prebuild-stamp");
if (readStamp(prebuildStamp) === nativeKey) {
  timer.record("expo prebuild", 0, "skipped: native config unchanged");
  // GitHub's job deletes prebuild's copy before it keeps the folder.
  const google = path.join(android, "app/google-services.json");
  if (!dryRun) copyFileSync(path.join(app, SECRETS[0]), google);
} else {
  run(
    "expo prebuild",
    "npx",
    ["expo", "prebuild", "--platform", "android", "--no-install", "--clean"],
    app,
  );
  if (!dryRun) writeFileSync(prebuildStamp, nativeKey);
}

// Gradle's JS bundle task ignores node_modules, so a change in a workspace package's dist would
// not rerun it. Deleting its outputs forces a fresh bundle; native outputs stay up to date.
if (!dryRun) {
  for (const dir of ["generated/assets", "generated/res/createBundleReleaseJsAndAssets"]) {
    rmSync(path.join(android, "app/build", dir), { recursive: true, force: true });
  }
}
// The build host has agents beside it; a GitHub machine has nothing else to do.
const onGithub = process.env.GITHUB_ACTIONS === "true";
run(
  "gradle assembleRelease",
  "./gradlew",
  [
    "assembleRelease",
    "--no-daemon",
    "--build-cache",
    `--max-workers=${onGithub ? os.availableParallelism() : 2}`,
    `-Dorg.gradle.parallel=${onGithub}`,
    "-PreactNativeArchitectures=arm64-v8a",
  ],
  android,
);

if (!dryRun) {
  copyFileSync(path.join(android, "app/build/outputs/apk/release/app-release.apk"), args.out);
  const mappingPath = path.join(android, "app/build/outputs/mapping/release/mapping.txt");
  verifyApk(args.out, mappingPath);
  timer.run("keep for JavaScript-only builds", () => saveShell(args.out, mappingPath));
  const size = spawnSync("du", ["-sh", path.join(android, "app/build")], { encoding: "utf8" });
  log(`android build dir: ${size.stdout.split("\t")[0]}`);
}
process.stderr.write(`${timer.table()}\n`);
