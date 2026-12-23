#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// Packages the fork's macOS desktop app (arm64) on Linux, signs it (fork-mac-sign.mjs), and writes
// it as a tarball the Mac installs with `scripts/fork-update.sh --install`. See "Build it" in
// CLAUDE.md.
// Run it through `scripts/fork-update.sh --build-only` on Linux, which first runs fork-prepare and
// checks that upstream's `build:desktop` steps are still the ones this script runs.
//
//   PASEO_FORK_MAC_APP_OUT=<dir>  where the tarball goes (fork-build.mjs passes its log dir);
//                                 default ~/.paseo-fork-build/<time>/
//   PASEO_FORK_MAC_APP_UNSIGNED=<name>  on GitHub (fork-apps.mjs): stop before signing and write
//                                 the app to <dir>/<name>, a tar for fork-mac-sign.mjs
//
// The tarball holds Paseo.app and fork-smoke/, the smoke launch the Mac runs on the download before
// it installs it (scripts/fork-mac-smoke.mjs).
//
// Why each step (trial 2026-11-13: Apple codesign --verify --deep --strict and the packaged
// smoke passed on the Mac):
// - The app ships three native packages npm only installs for the host platform. Their
//   darwin-arm64 copies are fetched from the lockfile's URL, checked against its integrity, and
//   put beside the Linux ones so electron-builder packs them. node-pty ships darwin prebuilds.
// - esbuild's postinstall copied the Linux binary into esbuild/bin; the Mac one goes back.
// - The Linux copies ride along into app.asar.unpacked (~90 MB) and are pruned. Any ELF or PE
//   file left in the bundle fails the build: it would be a native the Mac cannot load.
import { spawn, spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  closeSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { heavy } from "./fork-heavy.mjs";
import { createTimer, gitRoot } from "./fork-build-lib.mjs";
import { MAC_FEED_URL } from "./fork-mac-publish.mjs";
import { metroTmpDir } from "./fork-metro-cache.mjs";
import { cached, fileDigest, signAndPack, stepRunner } from "./fork-mac-sign.mjs";
import { buildSmokeDriver, SMOKE_DIR } from "./fork-mac-smoke.mjs";

const log = (message) => process.stderr.write(`[fork-mac-app] ${message}\n`);
const fail = (message) => {
  log(message);
  process.exit(1);
};

if (process.platform !== "linux" || process.arch !== "x64") {
  fail("runs on Linux x64 only; on the Mac, build with scripts/fork-update.sh --build-only");
}

const root = gitRoot();
const desktop = path.join(root, "packages/desktop");
const timer = createTimer(log);
const run = stepRunner({ timer, log });
const stamp = new Date()
  .toISOString()
  .replace(/\.\d+Z$/, "Z")
  .replaceAll(":", "");
const outDir =
  process.env.PASEO_FORK_MAC_APP_OUT || path.join(os.homedir(), ".paseo-fork-build", stamp);

// Lockfile keys of the darwin-arm64 natives the app ships. A new native dependency shows up as
// an ELF file in the bundle check below; add its darwin-arm64 lockfile key here.
const DARWIN_PACKAGES = [
  "node_modules/@msgpackr-extract/msgpackr-extract-darwin-arm64",
  "node_modules/sherpa-onnx-darwin-arm64",
  "packages/server/node_modules/@esbuild/darwin-arm64",
];

/** Runs a step without holding up the ones beside it. One still running when another fails ends. */
async function runBeside(name, command, commandArgs, options) {
  const started = Date.now();
  log(`${command} ${commandArgs.join(" ")}`);
  const child = spawn(command, commandArgs, { stdio: ["ignore", 2, 2], ...options });
  const stop = () => child.kill();
  process.on("exit", stop);
  const status = await new Promise((resolve) => {
    child.on("error", (error) => {
      log(error.message);
      resolve(127);
    });
    child.on("close", resolve);
  });
  process.off("exit", stop);
  timer.record(name, (Date.now() - started) / 1000);
  if (status !== 0) fail(`${name} failed (exit ${status})`);
}

function git(gitArgs) {
  return spawnSync("git", gitArgs, { cwd: root, encoding: "utf8" }).stdout.trim();
}

// 1. darwin-arm64 natives into node_modules, at the lockfile's versions.
const lock = JSON.parse(readFileSync(path.join(root, "package-lock.json"), "utf8"));
const darwinNames = [];
for (const key of DARWIN_PACKAGES) {
  const entry = lock.packages?.[key];
  if (!entry?.resolved || !entry.integrity?.startsWith("sha512-")) {
    fail(`package-lock.json has no sha512 entry for ${key}; update DARWIN_PACKAGES`);
  }
  const name = key.slice(key.lastIndexOf("node_modules/") + "node_modules/".length);
  darwinNames.push(name);
  const want = entry.integrity.slice("sha512-".length);
  const tarball = await cached({
    url: entry.resolved,
    name: `${name.replace("/", "+")}-${entry.version}.tgz`,
    check: (file) => fileDigest(file, "sha512", "base64") === want,
    what: `${name}@${entry.version}`,
    log,
  });
  const target = path.join(root, key);
  rmSync(target, { recursive: true, force: true });
  mkdirSync(target, { recursive: true });
  run(`unpack ${name}@${entry.version}`, "tar", [
    "xzf",
    tarball,
    "-C",
    target,
    "--strip-components=1",
  ]);
}

// 2. The web app and the bundle around it, side by side: electron-builder only copies the web app
//    (`app-dist`) in, so its config here leaves that out and the copy happens after both are done.
const release = path.join(desktop, "release", "mac-arm64");
const app = path.join(release, "Paseo.app");
const webApp = path.join(root, "packages/app/dist");
rmSync(release, { recursive: true, force: true });

async function buildWebApp() {
  const metro = heavy("npx", ["expo", "export", "--platform", "web"]);
  await runBeside("expo export web", ...metro, {
    cwd: path.join(root, "packages/app"),
    env: { ...process.env, TMPDIR: metroTmpDir(root), PASEO_WEB_PLATFORM: "electron" },
  });
  await runBeside(
    "precompress web assets",
    "node",
    ["scripts/precompress-assets.mjs", "packages/app/dist"],
    { cwd: root },
  );
}

async function buildBundle() {
  const config = readFileSync(path.join(desktop, "electron-builder.yml"), "utf8");
  const parts = config.split("  - from: ../app/dist\n    to: app-dist\n");
  if (parts.length !== 2) {
    fail("electron-builder.yml copies the web app another way now; update buildBundle()");
  }
  const configFile = path.join(desktop, "release", "electron-builder.yml");
  mkdirSync(path.dirname(configFile), { recursive: true });
  writeFileSync(configFile, parts.join(""));
  await runBeside(
    "desktop build:main",
    "npm",
    ["run", "build:main", "--workspace=@getpaseo/desktop"],
    { cwd: root },
  );
  // Signing off (it cannot sign on Linux). The mac icon is an Icon Composer document that only
  // Xcode's actool compiles, so the cross-build uses the .icns built from it.
  await runBeside(
    "electron-builder",
    "npx",
    [
      "electron-builder",
      "--config",
      configFile,
      "--mac",
      "--dir",
      "--arm64",
      "-c.mac.identity=null",
      "-c.mac.hardenedRuntime=false",
      "-c.mac.notarize=false",
      "-c.mac.icon=assets/icon.icns",
    ],
    {
      cwd: desktop,
      env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: "false", PASEO_DESKTOP_SMOKE: "" },
    },
  );
}

await Promise.all([buildWebApp(), buildBundle()]);
run("copy the web app in", "cp", ["-a", webApp, path.join(app, "Contents/Resources/app-dist")]);
const unpacked = path.join(app, "Contents/Resources/app.asar.unpacked");

function walk(dir, visit) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (visit(full, entry) === false) continue;
    if (entry.isDirectory()) walk(full, visit);
  }
}

// 3. Fix esbuild, prune the Linux copies, and refuse any non-Mac native left.
timer.run("fix up natives", () => {
  const found = new Set();
  const platformDir = /^(?:linux|win32|darwin|freebsd|openbsd|netbsd|sunos|aix|android)-[a-z0-9]+$/;
  const pruned = [];
  walk(unpacked, (full, entry) => {
    if (!entry.isDirectory()) return;
    const rel = path.relative(unpacked, full);
    for (const name of darwinNames) {
      // name is e.g. "@esbuild/darwin-arm64" or "sherpa-onnx-darwin-arm64".
      const prefix = name.slice(0, -"darwin-arm64".length);
      if (rel === `node_modules/${name}` || rel.endsWith(`/node_modules/${name}`)) {
        found.add(name);
        return;
      }
      const at = rel.lastIndexOf("node_modules/");
      if (at < 0) continue;
      const base = rel.slice(at + "node_modules/".length);
      if (base.startsWith(prefix) && platformDir.test(base.slice(prefix.length))) {
        rmSync(full, { recursive: true, force: true });
        pruned.push(rel);
        return false;
      }
    }
  });
  const missing = darwinNames.filter((name) => !found.has(name));
  if (missing.length > 0) fail(`electron-builder did not pack ${missing.join(", ")}`);
  log(`pruned ${pruned.length} non-Mac native package(s): ${pruned.join(", ")}`);

  walk(unpacked, (full, entry) => {
    if (!entry.isDirectory() || entry.name !== "esbuild") return;
    const parent = path.dirname(full);
    const mac = path.join(parent, "@esbuild/darwin-arm64");
    if (!existsSync(path.join(full, "bin/esbuild"))) return;
    if (!existsSync(mac))
      fail(`${path.relative(unpacked, full)} has no @esbuild/darwin-arm64 beside it`);
    const version = (dir) =>
      JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")).version;
    if (version(full) !== version(mac)) {
      fail(`esbuild ${version(full)} but @esbuild/darwin-arm64 ${version(mac)} in the app`);
    }
    copyFileSync(path.join(mac, "bin/esbuild"), path.join(full, "bin/esbuild"));
  });

  const foreign = [];
  const head = Buffer.alloc(4);
  walk(app, (full, entry) => {
    if (!entry.isFile()) return;
    const fd = openSync(full, "r");
    try {
      const bytes = readSync(fd, head, 0, 4, 0);
      if (bytes === 4 && head.readUInt32BE(0) === 0x7f454c46) foreign.push(`${full} (ELF)`);
      else if (bytes >= 2 && head[0] === 0x4d && head[1] === 0x5a) {
        // MZ alone is common in data; a PE file has "PE\0\0" at the offset stored at 0x3c.
        const offset = Buffer.alloc(4);
        if (readSync(fd, offset, 0, 4, 0x3c) === 4) {
          const pe = Buffer.alloc(4);
          if (
            readSync(fd, pe, 0, 4, offset.readUInt32LE(0)) === 4 &&
            pe.readUInt32BE(0) === 0x50450000
          ) {
            foreign.push(`${full} (PE)`);
          }
        }
      }
    } finally {
      closeSync(fd);
    }
  });
  if (foreign.length > 0) {
    fail(
      `non-Mac binaries left in the app (add their darwin-arm64 package to DARWIN_PACKAGES):\n  ${foreign.join("\n  ")}`,
    );
  }
});

// The build the window reports to the update feed (docs/fork-updates.md); written before signing
// so the signature covers it. The desktop app reads it from its Resources folder. `updates` is the
// GitHub feed a Mac that cannot reach the build host reads.
writeFileSync(
  path.join(app, "Contents", "Resources", "fork-build.json"),
  `${JSON.stringify({
    id: process.env.PASEO_FORK_BUILD_ID || stamp,
    sha: git(["rev-parse", "HEAD"]),
    builtAt: new Date().toISOString(),
    updates: MAC_FEED_URL,
  })}\n`,
);

// 4. The smoke launch beside the app, so the Mac tests the build without building anything.
const smokeStarted = Date.now();
await buildSmokeDriver({ root, outDir: path.join(release, SMOKE_DIR) });
timer.record("smoke driver", (Date.now() - smokeStarted) / 1000);

// 5. Sign and pack; on GitHub, only pack.
const unsigned = process.env.PASEO_FORK_MAC_APP_UNSIGNED;
if (unsigned) {
  mkdirSync(outDir, { recursive: true });
  const target = path.join(outDir, unsigned);
  run("tar", "tar", ["-cf", target, "-C", release, "Paseo.app", SMOKE_DIR]);
} else {
  await signAndPack({ root, release, outDir, timer, log });
}
process.stderr.write(`${timer.table()}\n`);
