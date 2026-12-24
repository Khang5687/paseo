import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildSmokeDriver, SMOKE_ENTRY } from "./fork-mac-smoke.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** A checkout whose smoke imports `module` late, as the real one does after it launched the app. */
async function buildWith(module) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "fork-mac-smoke-"));
  try {
    const desktop = path.join(dir, "packages", "desktop");
    mkdirSync(path.join(desktop, "e2e"), { recursive: true });
    writeFileSync(path.join(desktop, "package.json"), "{}");
    for (const name of ["playwright", "playwright-core"]) {
      cpSync(
        path.join(root, "node_modules", name, "package.json"),
        path.join(dir, "node_modules", name, "package.json"),
      );
    }
    writeFileSync(path.join(desktop, "e2e", "late.mjs"), module);
    writeFileSync(
      path.join(desktop, "e2e", "packaged-app-smoke.js"),
      'module.exports = async () => {\n  await import("./late.mjs");\n};\n',
    );
    const outDir = path.join(dir, "out");
    await buildSmokeDriver({ root: dir, outDir });
    return (
      existsSync(path.join(outDir, SMOKE_ENTRY)) && !existsSync(path.join(outDir, "probe.cjs"))
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("a late module that needs its own URL as it loads works in the bundle", async () => {
  const module = [
    'import { createRequire } from "node:module";',
    'import { fileURLToPath } from "node:url";',
    "createRequire(import.meta.url);",
    'if (fileURLToPath(import.meta.url) === process.argv[1]) throw new Error("ran as program");',
  ].join("\n");
  assert.equal(await buildWith(module), true);
});

test("a late module that cannot load fails the build, not the Mac", async () => {
  await assert.rejects(buildWith('throw new Error("cannot load");'), /Command failed/);
});
