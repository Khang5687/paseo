#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// Packs the packaged smoke launch (packages/desktop/e2e/packaged-app-smoke.js) into a folder that
// runs on its own: one bundled file plus playwright-core, which does not bundle. The build host
// puts it beside Paseo.app in the Mac tarball (scripts/fork-mac-app.mjs), and the Mac runs it from
// the download with the new app's own Electron as Node, so the Mac needs no checkout build to test
// a build before it installs it (docs/fork-updates.md "Mac").
//
//   node scripts/fork-mac-smoke.mjs <dir>   writes <dir>/smoke.cjs and <dir>/node_modules/
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Where the driver sits in the tarball, next to Paseo.app; fork-update.sh and the window read it. */
export const SMOKE_DIR = "fork-smoke";
export const SMOKE_ENTRY = "smoke.cjs";

// Server modules take import.meta.url as they load, and a cjs bundle has none. They get a file
// beside the bundle, never the bundle itself: a module that compares its URL with argv[1] would
// take itself for the program.
const MODULE_URL =
  'const __smokeModuleUrl = require("node:url").pathToFileURL(require("node:path").join(__dirname, "module.js")).href;';

export async function buildSmokeDriver({ root, outDir }) {
  const desktop = path.join(root, "packages", "desktop");
  const entry = path.join(desktop, "e2e", "packaged-app-smoke.js");
  rmSync(outDir, { recursive: true, force: true });
  mkdirSync(outDir, { recursive: true });
  // Imported here: fork-mac-sign.mjs reads SMOKE_DIR in a checkout without node_modules.
  const { build } = await import("esbuild");
  const options = {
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
    define: { "import.meta.url": "__smokeModuleUrl" },
    // The Mac runs this file with ELECTRON_RUN_AS_NODE=1, and the smoke hands its environment to
    // the app it launches, which would then start as Node too and exit at once.
    banner: { js: `delete process.env.ELECTRON_RUN_AS_NODE;${MODULE_URL}` },
    logLevel: "warning",
  };
  await build({ ...options, entryPoints: [entry], outfile: path.join(outDir, SMOKE_ENTRY) });
  // The smoke imports these only after it launched the app on the Mac, so one that cannot load in
  // the bundle would stop every Mac from updating. Load them here and fail the build instead.
  const late = [...readFileSync(entry, "utf8").matchAll(/\bimport\(\s*("[^"]+")\s*\)/g)];
  const probe = path.join(outDir, "probe.cjs");
  await build({
    ...options,
    stdin: {
      contents: `Promise.all([${late.map(([call]) => call).join(", ")}]).then(() => process.exit(0));`,
      resolveDir: path.dirname(entry),
    },
    outfile: probe,
  });
  execFileSync(process.execPath, [probe], { stdio: "inherit" });
  rmSync(probe);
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
