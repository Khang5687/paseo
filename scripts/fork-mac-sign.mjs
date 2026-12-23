#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// Signs a packaged Mac app and packs it as the tarball a Mac installs. It needs the signing
// certificate, so it only ever runs on the build host: at the end of fork-mac-app.mjs there, or on
// the unsigned app GitHub built (fork-apps.mjs). It needs no node_modules.
//
//   node scripts/fork-mac-sign.mjs --unsigned <tar.zst> --out <dir>
//
// Writes <dir>/Paseo-mac-arm64.tgz and then <dir>/Paseo-mac-arm64.json ({ sha, dirty, version,
// sha256, ... }). The JSON is written last, so a JSON next to a tarball means the tarball is
// complete. Only the three newest tarballs under ~/.paseo-fork-build are kept.
//
// - electron-builder cannot sign on Linux; rcodesign signs with the fork's own certificate
//   (scripts/fork-mac-signing.mjs), so macOS keeps the app's permissions across updates, or
//   ad-hoc on a host without it. Hardened runtime stays off (see fork-update.sh).
//   `rcodesign verify` refuses bundles, so the Mac checks the signature with codesign before
//   installing.
// - tar, never zip: zip on Linux breaks the frameworks' Versions/Current symlinks.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { createTimer, gitRoot } from "./fork-build-lib.mjs";
import {
  bundleString,
  certificateHashes,
  compileRequirement,
  signArgs,
  signingDir,
  signingIdentity,
} from "./fork-mac-signing.mjs";
import { SMOKE_DIR } from "./fork-mac-smoke.mjs";
import { sha256File } from "./fork-updates-feed.mjs";
import { isMainModule } from "./is-main-module.mjs";

const cache = path.join(os.homedir(), ".cache", "paseo-fork-mac-app");
const buildRoot = path.join(os.homedir(), ".paseo-fork-build");
const TARBALL = "Paseo-mac-arm64.tgz";
const META = "Paseo-mac-arm64.json";
const KEEP_TARBALLS = 3;

const RCODESIGN = {
  url: "https://github.com/indygreg/apple-platform-rs/releases/download/apple-codesign%2F0.29.0/apple-codesign-0.29.0-x86_64-unknown-linux-musl.tar.gz",
  sha256: "dbe85cedd8ee4217b64e9a0e4c2aef92ab8bcaaa41f20bde99781ff02e600002",
  dir: "apple-codesign-0.29.0-x86_64-unknown-linux-musl",
};

/** Runs one named step to its end; throws when it fails. */
export function stepRunner({ timer, log }) {
  return (name, command, commandArgs, options = {}) =>
    timer.run(name, () => {
      log(`${command} ${commandArgs.join(" ")}`);
      const result = spawnSync(command, commandArgs, { stdio: ["ignore", 2, 2], ...options });
      if (result.status !== 0) throw new Error(`${name} failed (exit ${result.status})`);
    });
}

export function fileDigest(file, algorithm, encoding) {
  return createHash(algorithm).update(readFileSync(file)).digest(encoding);
}

async function download(url, file, log) {
  log(`downloading ${url}`);
  const response = await fetch(url);
  if (!response.ok) throw new Error(`download failed (${response.status}): ${url}`);
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, Buffer.from(await response.arrayBuffer()));
  renameSync(tmp, file);
}

/** Downloads `url` into the cache once; `check(file)` must hold every time it is used. */
export async function cached({ url, name, check, what, log }) {
  mkdirSync(cache, { recursive: true });
  const file = path.join(cache, name);
  if (!existsSync(file) || !check(file)) {
    await download(url, file, log);
    if (!check(file)) {
      rmSync(file, { force: true });
      throw new Error(`${what} does not match its expected hash; deleted it`);
    }
  }
  return file;
}

/**
 * Signs with the fork's certificate, or ad-hoc on a host that has none. The app and each helper app
 * get `identifier "<their id>" and certificate leaf = H"<cert>"` as their designated requirement,
 * which macOS keys permissions on: what Apple's codesign writes for a self-signed identity.
 * rcodesign alone would write `certificate root = H"<cert>"` (the same certificate here), which
 * frameworks and loose binaries keep.
 */
async function sign({ app, run, log }) {
  const rcodesignTarball = await cached({
    url: RCODESIGN.url,
    name: path.basename(decodeURIComponent(RCODESIGN.url)),
    check: (file) => fileDigest(file, "sha256", "hex") === RCODESIGN.sha256,
    what: "rcodesign",
    log,
  });
  const rcodesign = path.join(cache, RCODESIGN.dir, "rcodesign");
  if (!existsSync(rcodesign)) {
    run("unpack rcodesign", "tar", ["xzf", rcodesignTarball, "-C", cache]);
  }
  let identity;
  try {
    identity = signingIdentity(signingDir());
  } catch (error) {
    throw new Error(`signing certificate: ${error.message}`, { cause: error });
  }
  const signed = [];
  const requirementDir = mkdtempSync(path.join(os.tmpdir(), "paseo-fork-mac-requirements-"));
  if (identity) {
    const { sha1, sha256 } = certificateHashes(readFileSync(identity.cert, "utf8"));
    log(`signing with the fork certificate, sha256 ${sha256}`);
    const frameworks = path.join(app, "Contents", "Frameworks");
    const bundles = [
      "",
      ...readdirSync(frameworks)
        .filter((name) => name.endsWith(".app"))
        .map((name) => path.join("Contents", "Frameworks", name)),
    ];
    for (const [index, scope] of bundles.entries()) {
      const plist = readFileSync(path.join(app, scope, "Contents", "Info.plist"), "utf8");
      const identifier = bundleString(plist, "CFBundleIdentifier");
      const file = path.join(requirementDir, `${index}.req`);
      writeFileSync(file, compileRequirement(identifier, sha1));
      signed.push({
        scope,
        file,
        executable: path.join(
          app,
          scope,
          "Contents",
          "MacOS",
          bundleString(plist, "CFBundleExecutable"),
        ),
        // How `rcodesign print-signature-info` prints it.
        expect: `(identifier "${identifier}") and (certificate leaf = H"${sha1}")`,
      });
    }
  } else {
    log(
      `WARNING: no signing certificate in ${signingDir()}; signing ad-hoc, so every Mac asks for its permissions again after this update (node scripts/fork-mac-signing.mjs init)`,
    );
  }
  run("rcodesign sign", rcodesign, signArgs(app, identity, signed));
  rmSync(requirementDir, { recursive: true, force: true });
  // rcodesign takes a scoped setting for a path it never signs without a word; check each
  // executable carries its requirement.
  for (const { executable, expect } of signed) {
    const info = spawnSync(rcodesign, ["print-signature-info", executable], { encoding: "utf8" });
    if (info.status !== 0 || !info.stdout.includes(`designated(3): 0: ${expect};`)) {
      throw new Error(`${path.relative(app, executable)} is not signed with ${expect}`);
    }
  }
}

/** Signs `release`/Paseo.app and packs it with the smoke launch beside it into `outDir`. */
export async function signAndPack({ root, release, outDir, timer, log }) {
  const run = stepRunner({ timer, log });
  await sign({ app: path.join(release, "Paseo.app"), run, log });

  // The tarball, then the JSON that marks it complete.
  mkdirSync(outDir, { recursive: true });
  const tarball = path.join(outDir, TARBALL);
  const partial = path.join(outDir, `.${TARBALL}.partial`);
  // pigz is gzip on every core; its output is a plain .tgz.
  const pigz = spawnSync("pigz", ["--version"]).status === 0;
  run("tar", "tar", [
    ...(pigz ? ["-I", "pigz"] : ["-z"]),
    "-cf",
    partial,
    "-C",
    release,
    "Paseo.app",
    SMOKE_DIR,
  ]);
  renameSync(partial, tarball);
  const git = (...gitArgs) =>
    spawnSync("git", gitArgs, { cwd: root, encoding: "utf8" }).stdout.trim();
  const desktop = path.join(root, "packages/desktop/package.json");
  const meta = {
    sha: git("rev-parse", "HEAD"),
    branch: git("branch", "--show-current"),
    dirty: git("status", "--porcelain") !== "",
    version: JSON.parse(readFileSync(desktop, "utf8")).version,
    builtAt: new Date().toISOString(),
    tarball: TARBALL,
    bytes: statSync(tarball).size,
    sha256: await sha256File(tarball),
  };
  writeFileSync(path.join(outDir, META), `${JSON.stringify(meta, null, 2)}\n`);
  log(`${tarball}: ${(meta.bytes / 1024 ** 2).toFixed(0)} MB, sha256 ${meta.sha256}`);
  log(`main ${meta.sha.slice(0, 9)}${meta.dirty ? " with uncommitted changes" : ""}`);

  // Keep the newest tarballs only; the build logs beside them stay.
  if (existsSync(buildRoot)) {
    const builds = readdirSync(buildRoot)
      .filter((name) => existsSync(path.join(buildRoot, name, TARBALL)))
      .sort()
      .toReversed();
    for (const name of builds.slice(KEEP_TARBALLS)) {
      rmSync(path.join(buildRoot, name, META), { force: true });
      rmSync(path.join(buildRoot, name, TARBALL), { force: true });
    }
  }
}

if (isMainModule(import.meta.url)) {
  const { values: args } = parseArgs({
    options: { unsigned: { type: "string" }, out: { type: "string" } },
  });
  if (!args.unsigned || !args.out) {
    process.stderr.write(
      "usage: node scripts/fork-mac-sign.mjs --unsigned <tar.zst> --out <dir>\n",
    );
    process.exit(2);
  }
  const log = (message) => process.stderr.write(`[fork-mac-sign] ${message}\n`);
  const timer = createTimer(log);
  const outDir = path.resolve(args.out);
  mkdirSync(outDir, { recursive: true });
  const release = mkdtempSync(path.join(outDir, "mac-unsigned-"));
  process.on("exit", () => rmSync(release, { recursive: true, force: true }));
  const unpack = ["-I", "zstd -d", "-xf", path.resolve(args.unsigned), "-C", release];
  stepRunner({ timer, log })("unpack", "tar", unpack);
  await signAndPack({ root: gitRoot(), release, outDir, timer, log });
  process.stderr.write(`${timer.table()}\n`);
}
