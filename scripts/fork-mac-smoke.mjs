#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// Packs the packaged smoke launch (packages/desktop/e2e/packaged-app-smoke.js) into a folder that
// runs on its own: one bundled file plus playwright-core, which does not bundle. The build host
// puts it beside Paseo.app in the Mac tarball (scripts/fork-mac-app.mjs), and the Mac runs it from
// the download with the new app's own Electron as Node, so the Mac needs no checkout build to test
// a build before it installs it (docs/fork-updates.md "Mac").
//
//   node scripts/fork-mac-smoke.mjs <dir>   writes <dir>/smoke.cjs and <dir>/node_modules/
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Where the driver sits in the tarball, next to Paseo.app; fork-update.sh and the window read it. */
export const SMOKE_DIR = "fork-smoke";
export const SMOKE_ENTRY = "smoke.cjs";

export async function buildSmokeDriver({ root, outDir }) {
  const desktop = path.join(root, "packages", "desktop");
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  // Imported here: fork-mac-sign.mjs reads SMOKE_DIR in a checkout without node_modules.
  const { build } = await import("esbuild");
  await build({
    entryPoints: [path.join(desktop, "e2e", "packaged-app-smoke.js")],
    outfile: path.join(outDir, SMOKE_ENTRY),
    absWorkingDir: desktop,
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node20",
    // The smoke only connects to the app over CDP; playwright-core is that part of playwright.
    alias: { playwright: "playwright-core" },
    // ws loads these optional natives inside a try; @electron/asar takes original-fs when it runs
    // in Electron, as here.
    external: ["playwright-core", "bufferutil", "utf-8-validate", "original-fs"],
    // The built-in plugin list module has a path helper the smoke never calls.
    logOverride: { "empty-import-meta": "silent" },
    // The Mac runs this file with ELECTRON_RUN_AS_NODE=1, and the smoke hands its environment to
    // the app it launches, which would then start as Node too and exit at once.
    banner: { js: "delete process.env.ELECTRON_RUN_AS_NODE;" },
    logLevel: "warning",
  });
  // playwright-core reads its own files at run time, so it ships whole. It has no dependencies.
  const fromPlaywright = createRequire(
    createRequire(path.join(desktop, "package.json")).resolve("playwright/package.json"),
  );
  cpSync(
    path.dirname(fromPlaywright.resolve("playwright-core/package.json")),
    path.join(outDir, "node_modules", "playwright-core"),
    { recursive: true, dereference: true },
  );
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const outDir = process.argv[2];
  if (!outDir) {
    process.stderr.write("usage: node scripts/fork-mac-smoke.mjs <dir>\n");
    process.exit(2);
  }
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  await buildSmokeDriver({ root, outDir: path.resolve(outDir) });
}
