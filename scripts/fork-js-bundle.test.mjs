import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { hermesVersion, readTree, treeHash } from "./fork-js-bundle.mjs";
import { metroTmpDir } from "./fork-metro-cache.mjs";

let dir;
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), "fork-js-bundle-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function write(file, text) {
  mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  writeFileSync(path.join(dir, file), text);
}

test("hermesVersion reads the version and refuses plain JavaScript", () => {
  const bytecode = Buffer.from("c61fbc03c103191f6200000000", "hex");
  assert.equal(hermesVersion(bytecode), 98);
  assert.throws(() => hermesVersion(Buffer.from("var a = 1; // not bytecode")), /bytecode/);
});

test("treeHash changes with a file's name and its content", () => {
  write("a/drawable/x.png", "1");
  write("b/drawable/x.png", "1");
  write("c/drawable/y.png", "1");
  write("d/drawable/x.png", "2");
  const hash = (name) => treeHash(path.join(dir, name));
  assert.equal(hash("b"), hash("a"));
  assert.notEqual(hash("c"), hash("a"));
  assert.notEqual(hash("d"), hash("a"));
  const names = readTree(path.join(dir, "a")).map((file) => file.name);
  assert.deepEqual(names, ["drawable/x.png"]);
});

test("metroTmpDir changes with the Babel config, not with app code, and drops unused folders", () => {
  const base = path.join(dir, "cache");
  const root = path.join(dir, "repo");
  mkdirSync(root);
  execFileSync("git", ["init", "-q"], { cwd: root });
  write("repo/packages/app/babel.config.js", "1");
  write("repo/packages/app/src/a.ts", "1");
  const first = metroTmpDir(root, base);
  write("repo/packages/app/src/a.ts", "2");
  assert.equal(metroTmpDir(root, base), first);

  write("repo/packages/app/babel.config.js", "2");
  const second = metroTmpDir(root, base);
  assert.notEqual(second, first);
  assert.equal(existsSync(first), true);

  const lastWeek = new Date(Date.now() - 7 * 86_400_000);
  utimesSync(first, lastWeek, lastWeek);
  assert.equal(metroTmpDir(root, base), second);
  assert.equal(existsSync(first), false);
});
