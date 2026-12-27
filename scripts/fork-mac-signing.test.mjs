import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { X509Certificate } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  bundleString,
  certificateHashes,
  compileRequirement,
  macBundleArgs,
  signArgs,
  signingIdentity,
} from "./fork-mac-signing.mjs";
import {
  assert as assertProperty,
  boolean,
  constantFrom,
  option,
  property,
  record,
} from "./property-tests.mjs";

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "fork-mac-signing.mjs");

test("signingIdentity: ad-hoc without files, both files to sign, one file alone is an error", () => {
  const dir = "/secrets";
  const has =
    (...names) =>
    (file) =>
      names.some((name) => file === path.join(dir, name));
  assert.equal(signingIdentity(dir, has()), null);
  assert.deepEqual(signingIdentity(dir, has("cert.pem", "key.pem")), {
    cert: "/secrets/cert.pem",
    key: "/secrets/key.pem",
  });
  assert.throws(() => signingIdentity(dir, has("cert.pem")), /has cert\.pem but not key\.pem/);
  assert.throws(() => signingIdentity(dir, has("key.pem")), /has key\.pem but not cert\.pem/);
});

test("compileRequirement writes Apple's compiled form of identifier and certificate leaf", () => {
  const sha1 = "e33f7d1d15a42896100d774d6e5cd692767d0881";
  // `rcodesign parse-code-signing-requirement` reads these bytes back as
  // (identifier "sh.paseo.desktop.helper") and (certificate leaf = H"e33f...0881").
  // The 23-byte identifier is padded to 24.
  assert.equal(
    compileRequirement("sh.paseo.desktop.helper", sha1).toString("hex"),
    [
      "fade0c00", // requirement blob
      "00000050", // length
      "00000001", // expression form
      "00000006", // and
      "00000002", // identifier
      "00000017",
      Buffer.from("sh.paseo.desktop.helper").toString("hex"),
      "00",
      "00000004", // anchor hash
      "00000000", // leaf
      "00000014",
      sha1,
    ].join(""),
  );
  assert.throws(() => compileRequirement("sh.paseo.desktop", "abc"), /not a SHA-1/);
});

test("signArgs: ad-hoc, or the certificate with no timestamp and one requirement per bundle", () => {
  assert.deepEqual(signArgs("/r/Paseo.app", null), ["sign", "/r/Paseo.app"]);
  assert.deepEqual(
    signArgs("/r/Paseo.app", { cert: "/s/cert.pem", key: "/s/key.pem" }, [
      { scope: "", file: "/t/0.req" },
      { scope: "Contents/Frameworks/Paseo Helper (GPU).app", file: "/t/1.req" },
    ]),
    [
      "sign",
      "--pem-file",
      "/s/cert.pem",
      "--pem-file",
      "/s/key.pem",
      "--timestamp-url",
      "none",
      "--code-requirements-file",
      "/t/0.req",
      "--code-requirements-file",
      "Contents/Frameworks/Paseo Helper (GPU).app:/t/1.req",
      "/r/Paseo.app",
    ],
  );
});

test("bundleString reads an XML Info.plist and refuses a binary one", () => {
  const plist = `<dict>\n\t<key>CFBundleExecutable</key>\n\t<string>Paseo Helper (GPU)</string>\n\t<key>CFBundleIdentifier</key>\n\t<string>sh.paseo.desktop.helper.GPU</string>\n</dict>`;
  assert.equal(bundleString(plist, "CFBundleIdentifier"), "sh.paseo.desktop.helper.GPU");
  assert.equal(bundleString(plist, "CFBundleExecutable"), "Paseo Helper (GPU)");
  assert.throws(() => bundleString("bplist00", "CFBundleIdentifier"), /binary plist/);
});

test("init makes a private 20-year code-signing certificate once and never replaces it", () => {
  const home = mkdtempSync(path.join(os.tmpdir(), "fork-mac-signing-"));
  const dir = path.join(home, "secrets", "mac-signing");
  const env = { ...process.env, PASEO_FORK_MAC_SIGNING_DIR: dir };
  try {
    const first = spawnSync(process.execPath, [script, "init"], { env, encoding: "utf8" });
    assert.equal(first.status, 0, first.stderr);
    const certFile = path.join(dir, "cert.pem");
    const keyFile = path.join(dir, "key.pem");
    assert.equal(statSync(dir).mode & 0o777, 0o700);
    assert.equal(statSync(keyFile).mode & 0o777, 0o600);

    const pem = readFileSync(certFile, "utf8");
    const cert = new X509Certificate(pem);
    assert.equal(cert.subject, "CN=Paseo Fork Signing");
    assert.equal(cert.issuer, cert.subject);
    assert.deepEqual(cert.keyUsage, ["1.3.6.1.5.5.7.3.3"]); // code signing
    const years = (Date.parse(cert.validTo) - Date.parse(cert.validFrom)) / (365.25 * 86400e3);
    assert.ok(years > 19.9, `valid for ${years} years`);

    const { sha1, sha256 } = certificateHashes(pem);
    const der = execFileSync("openssl", ["x509", "-outform", "DER", "-in", certFile]);
    const opensslSha1 = execFileSync("openssl", ["sha1", "-r"], { input: der })
      .toString()
      .split(" ")[0];
    assert.equal(sha1, opensslSha1);
    assert.match(sha256, /^[0-9a-f]{64}$/);
    assert.match(
      first.stdout,
      new RegExp(`identifier "sh\\.paseo\\.desktop" and certificate leaf = H"${sha1}"`),
    );

    writeFileSync(keyFile, "unchanged");
    const second = spawnSync(process.execPath, [script, "init"], { env, encoding: "utf8" });
    assert.equal(second.status, 1);
    assert.match(second.stderr, /never replaced/);
    assert.equal(readFileSync(keyFile, "utf8"), "unchanged");
    assert.equal(readFileSync(certFile, "utf8"), pem);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
});

test("rule: the Mac app made on Linux needs no Mac tool, whatever its settings file asks for", () => {
  const desktop = path.join(path.dirname(script), "../packages/desktop");
  const settingsFile = record({
    icon: constantFrom("assets/icon.icon", "assets/icon.png", "assets/new.icon"),
    identity: option(constantFrom("Developer ID Application: Someone", "-")),
    hardenedRuntime: boolean(),
    notarize: boolean(),
  });
  const literals = { null: null, true: true, false: false };
  assertProperty(
    property(settingsFile, (mac) => {
      // electron-builder puts each `-c.<key>=<value>` over what its file says.
      const settings = { ...mac };
      for (const arg of macBundleArgs("electron-builder.yml")) {
        const [, key, value] = /^-c\.mac\.(\w+)=(.*)$/.exec(arg) ?? [];
        if (key) settings[key] = value in literals ? literals[value] : value;
      }
      // Only Xcode compiles an .icon document; an .icns starts with these four letters.
      assert.match(settings.icon, /\.icns$/);
      const icon = readFileSync(path.join(desktop, settings.icon));
      assert.equal(icon.subarray(0, 4).toString("latin1"), "icns");
      assert.equal(settings.identity, null);
      assert.equal(settings.hardenedRuntime || settings.notarize, false);
    }),
  );
});
