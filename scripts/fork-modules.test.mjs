import assert from "node:assert/strict";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import {
  applyModulesDelta,
  modulesHash,
  modulesRun,
  packModules,
  readModules,
  writeModulesDelta,
} from "./fork-modules.mjs";

let dir;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "fork-modules-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function install(name, files) {
  const root = path.join(dir, name);
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(path.join(root, file), text);
  }
  return root;
}

const OLD = {
  "node_modules/same/index.js": "same",
  "node_modules/changed/index.js": "old",
  "node_modules/gone/index.js": "gone",
  "packages/server/node_modules/@scope/moved/dist/index.js": "moved",
  "node_modules/tool/run.js": "tool",
  "node_modules/becomes/folder": "a file",
  "packages/server/node_modules/own/index.js": "own",
  "packages/app/node_modules/phone/index.js": "phone",
};

function twoInstalls() {
  const old = install("old", OLD);
  const {
    "node_modules/gone/index.js": _gone,
    "packages/server/node_modules/@scope/moved/dist/index.js": _moved,
    "node_modules/becomes/folder": _file,
    ...kept
  } = OLD;
  const now = install("now", {
    ...kept,
    "node_modules/changed/index.js": "new",
    "node_modules/@scope/moved/dist/index.js": "moved",
    "node_modules/becomes/folder/index.js": "now a folder",
    "packages/cli/node_modules/new/a file.js": "new package",
  });
  chmodSync(path.join(now, "node_modules/tool/run.js"), 0o755);
  mkdirSync(path.join(now, "node_modules/.bin"));
  symlinkSync("../tool/run.js", path.join(now, "node_modules/.bin/tool"));
  packModules({ root: old, file: path.join(dir, "old.tar"), run: 1 });
  const files = packModules({ root: now, file: path.join(dir, "now.tar"), run: 2 });
  const delta = path.join(dir, "delta");
  const count = writeModulesDelta({ root: now, files, old, dir: delta });
  return { old, now, delta, count };
}

test("the changed files alone make the new packages, and leave the old ones as they are", () => {
  const { old, now, delta, count } = twoInstalls();
  const before = modulesHash(readModules(old));
  const target = path.join(dir, "target");
  mkdirSync(target);
  applyModulesDelta({ base: old, dir: delta, target });

  assert.deepEqual(count, { changed: 6, removed: 3 });
  assert.equal(modulesHash(readModules(target)), modulesHash(readModules(now)));
  assert.equal(modulesHash(readModules(old)), before);
  assert.equal(readFileSync(path.join(old, "node_modules/changed/index.js"), "utf8"), "old");
  assert.equal(statSync(path.join(old, "node_modules/tool/run.js")).mode & 0o111, 0);
  assert.deepEqual([modulesRun(old), modulesRun(target)], [1, 2]);
  assert.equal(existsSync(path.join(target, "packages/app")), false);
  assert.equal(existsSync(path.join(target, "packages/server/node_modules/@scope")), false);
  assert.equal(existsSync(path.join(old, "packages/server/node_modules/@scope/moved")), true);
});

test("packages that are not the ones the difference was made for are refused", () => {
  const { old, delta } = twoInstalls();
  writeFileSync(path.join(old, "node_modules/same/index.js"), "touched");
  const target = path.join(dir, "target");
  mkdirSync(target);
  assert.throws(() => applyModulesDelta({ base: old, dir: delta, target }), /not/);
});

test("a tool's cache in the folder does not count", () => {
  const { old, now, delta } = twoInstalls();
  mkdirSync(path.join(old, "node_modules/.cache"));
  writeFileSync(path.join(old, "node_modules/.cache/x"), "x");
  const target = path.join(dir, "target");
  mkdirSync(target);
  applyModulesDelta({ base: old, dir: delta, target });
  assert.equal(modulesHash(readModules(target)), modulesHash(readModules(now)));
});
