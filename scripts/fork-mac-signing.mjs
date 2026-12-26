#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// The one code-signing certificate every fork Mac build is signed with (docs/fork-updates.md,
// "Mac signing"). macOS keeps privacy permissions (microphone, folders, keychain) per app by its
// designated requirement. An ad-hoc signature's requirement is its cdhash, new every build, so
// every update asked again. Signed with this certificate the requirement is
// `identifier "<bundle id>" and certificate leaf = H"<sha1 of the cert>"`, the same every build.
//
//   node scripts/fork-mac-signing.mjs init    makes the certificate and key once, never replaces them
//   node scripts/fork-mac-signing.mjs show    prints the certificate's hashes and the requirement
//
// The key stays in ~/.paseo-fork-secrets/mac-signing/ (PASEO_FORK_MAC_SIGNING_DIR overrides it);
// nothing here prints, logs or copies it. fork-mac-app.mjs signs with it when it is there.
import { spawnSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { gitRoot } from "./fork-build-lib.mjs";
import { isMainModule } from "./is-main-module.mjs";

export const CERT_FILE = "cert.pem";
export const KEY_FILE = "key.pem";
export const COMMON_NAME = "Paseo Fork Signing";
const VALIDITY_DAYS = 7305; // 20 years

export function signingDir(env = process.env) {
  return (
    env.PASEO_FORK_MAC_SIGNING_DIR || path.join(os.homedir(), ".paseo-fork-secrets", "mac-signing")
  );
}

/**
 * The certificate and key to sign with, or null for ad-hoc. Only one of the two present is an
 * error: signing ad-hoc then would quietly cost every Mac its permissions again.
 */
export function signingIdentity(dir, exists = existsSync) {
  const cert = path.join(dir, CERT_FILE);
  const key = path.join(dir, KEY_FILE);
  const hasCert = exists(cert);
  const hasKey = exists(key);
  if (!hasCert && !hasKey) return null;
  if (!hasCert || !hasKey) {
    throw new Error(
      `${dir} has ${hasCert ? CERT_FILE : KEY_FILE} but not ${hasCert ? KEY_FILE : CERT_FILE}`,
    );
  }
  return { cert, key };
}

/** SHA-1 (what a requirement's H"..." holds) and SHA-256 of a PEM certificate, lowercase hex. */
export function certificateHashes(pem) {
  const cert = new X509Certificate(pem);
  const hex = (fingerprint) => fingerprint.replaceAll(":", "").toLowerCase();
  return { sha1: hex(cert.fingerprint), sha256: hex(cert.fingerprint256) };
}

export function requirementText(identifier, sha1) {
  return `identifier "${identifier}" and certificate leaf = H"${sha1}"`;
}

// Apple's compiled requirement format (Security framework, requirement.h); the same bytes
// `csreq -r '=<text>' -b <file>` writes, which is what rcodesign --code-requirements-file reads.
const REQUIREMENT_MAGIC = 0xfade0c00;
const EXPR_FORM = 1;
const OP_IDENT = 2;
const OP_ANCHOR_HASH = 4;
const OP_AND = 6;
const LEAF_SLOT = 0;

function u32(value) {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32BE(value);
  return buffer;
}

function data(bytes) {
  const padding = (4 - (bytes.length % 4)) % 4;
  return Buffer.concat([u32(bytes.length), bytes, Buffer.alloc(padding)]);
}

/** Compiled `identifier "<identifier>" and certificate leaf = H"<sha1>"`. */
export function compileRequirement(identifier, sha1) {
  if (!/^[0-9a-f]{40}$/.test(sha1)) throw new Error(`not a SHA-1 hex digest: ${sha1}`);
  const body = Buffer.concat([
    u32(OP_AND),
    u32(OP_IDENT),
    data(Buffer.from(identifier, "utf8")),
    u32(OP_ANCHOR_HASH),
    u32(LEAF_SLOT),
    data(Buffer.from(sha1, "hex")),
  ]);
  return Buffer.concat([u32(REQUIREMENT_MAGIC), u32(12 + body.length), u32(EXPR_FORM), body]);
}

/**
 * rcodesign arguments for `app`. `requirements` maps a bundle-relative scope ("" for the app
 * itself) to its compiled requirement file. Without an identity the signature is ad-hoc.
 */
export function signArgs(app, identity, requirements = []) {
  if (!identity) return ["sign", app];
  const args = [
    "sign",
    "--pem-file",
    identity.cert,
    "--pem-file",
    identity.key,
    // A self-signed certificate gets nothing from Apple's timestamp server, and a build must not
    // depend on reaching it.
    "--timestamp-url",
    "none",
  ];
  for (const { scope, file } of requirements) {
    args.push("--code-requirements-file", scope ? `${scope}:${file}` : file);
  }
  args.push(app);
  return args;
}

/**
 * electron-builder's arguments for the Mac app made on Linux. Signing off: it cannot sign there.
 * The mac icon is an Icon Composer document that only Xcode's actool compiles, so this build uses
 * the .icns made from it.
 */
export function macBundleArgs(configFile) {
  return [
    "--config",
    configFile,
    "--mac",
    "--dir",
    "--arm64",
    "-c.mac.identity=null",
    "-c.mac.hardenedRuntime=false",
    "-c.mac.notarize=false",
    "-c.mac.icon=assets/icon.icns",
  ];
}

/** A string value from an XML Info.plist; electron-builder writes them as XML. */
export function bundleString(plistXml, key) {
  const match = new RegExp(`<key>${key}</key>\\s*<string>([^<]+)</string>`).exec(plistXml);
  if (!match) throw new Error(`Info.plist has no ${key} string (binary plist?)`);
  return match[1];
}

function appId() {
  const config = readFileSync(
    path.join(gitRoot(), "packages/desktop/electron-builder.yml"),
    "utf8",
  );
  const match = /^appId:\s*(\S+)/m.exec(config);
  if (!match) throw new Error("packages/desktop/electron-builder.yml has no appId");
  return match[1];
}

function show(dir) {
  const identity = signingIdentity(dir);
  if (!identity) {
    console.log(`No signing certificate in ${dir}; fork Mac builds are signed ad-hoc.`);
    return;
  }
  const { sha1, sha256 } = certificateHashes(readFileSync(identity.cert, "utf8"));
  const cert = new X509Certificate(readFileSync(identity.cert, "utf8"));
  console.log(`certificate: ${identity.cert}`);
  console.log(`subject:     ${cert.subject.replaceAll("\n", ", ")}`);
  console.log(`valid:       ${cert.validFrom} to ${cert.validTo}`);
  console.log(`sha256:      ${sha256}`);
  console.log(`sha1:        ${sha1}`);
  console.log(`requirement: ${requirementText(appId(), sha1)}`);
}

function init(dir) {
  if (existsSync(path.join(dir, CERT_FILE)) || existsSync(path.join(dir, KEY_FILE))) {
    console.error(`${dir} already holds a signing certificate; it is never replaced.`);
    console.error("Losing or replacing it makes every Mac ask for its permissions again.");
    show(dir);
    process.exit(1);
  }
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(dir, 0o700);
  const cert = path.join(dir, CERT_FILE);
  const key = path.join(dir, KEY_FILE);
  const result = spawnSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:3072",
      "-sha256",
      "-nodes",
      "-days",
      String(VALIDITY_DAYS),
      "-subj",
      `/CN=${COMMON_NAME}`,
      "-addext",
      "basicConstraints=critical,CA:FALSE",
      "-addext",
      "keyUsage=critical,digitalSignature",
      "-addext",
      "extendedKeyUsage=critical,codeSigning",
      "-keyout",
      key,
      "-out",
      cert,
    ],
    { stdio: ["ignore", "ignore", "pipe"], encoding: "utf8" },
  );
  if (result.status !== 0) {
    rmSync(cert, { force: true });
    rmSync(key, { force: true });
    console.error(`openssl failed (exit ${result.status}):\n${result.stderr}`);
    process.exit(1);
  }
  chmodSync(key, 0o600);
  chmodSync(cert, 0o600);
  show(dir);
}

if (isMainModule(import.meta.url)) {
  const command = process.argv[2];
  const dir = signingDir();
  if (command === "init") init(dir);
  else if (command === "show") show(dir);
  else {
    console.error("usage: node scripts/fork-mac-signing.mjs init|show");
    process.exit(2);
  }
}
