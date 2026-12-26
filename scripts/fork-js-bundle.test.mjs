import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { hermesVersion, readTree, treeHash } from "./fork-js-bundle.mjs";
import { metroTmpDir, transformPackages } from "./fork-metro-cache.mjs";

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

test("transformPackages follows what a transformer needs, from where it is installed", () => {
  const lock = (versions) => ({
    packages: Object.fromEntries(
      Object.entries(versions).map(([key, [version, dependencies]]) => [
        `${key}`,
        { version, dependencies },
      ]),
    ),
  });
  const packages = {
    "node_modules/metro": ["1", { helper: "*" }],
    "node_modules/helper": ["1"],
    "node_modules/metro/node_modules/helper": ["2", { deep: "*" }],
    "node_modules/deep": ["3"],
    "node_modules/react": ["19", { other: "*" }],
    "node_modules/other": ["1"],
    "packages/app/node_modules/babel-preset-expo": ["57"],
  };
  const names = transformPackages(lock(packages)).map((one) => one.split(" ")[0]);
  assert.deepEqual(names, [
    "node_modules/deep@3",
    "node_modules/metro@1",
    "node_modules/metro/node_modules/helper@2",
    "node_modules/react@19",
    "packages/app/node_modules/babel-preset-expo@57",
  ]);
});

test("metroTmpDir changes with a transformer or its patch, not with other packages", () => {
  const base = path.join(dir, "cache");
  mkdirSync(path.join(dir, "repo"));
  const root = path.join(dir, "repo");
  execFileSync("git", ["init", "-q"], { cwd: root });
  const lock = (metro, three) =>
    write(
      "repo/package-lock.json",
      JSON.stringify({
        packages: {
          "node_modules/metro": { version: metro },
          "node_modules/three": { version: three },
        },
      }),
    );
  const seen = [];
  const add = () => seen.push(metroTmpDir(root, base));
  lock("1", "1");
  add();
  lock("1", "2");
  write("repo/patches/three+1.0.0.patch", "1");
  write("repo/packages/app/package.json", JSON.stringify({ dependencies: { three: "2" } }));
  metroTmpDir(root, base);
  write("repo/packages/app/package.json", JSON.stringify({ scripts: { a: "1" } }));
  add();
  write("repo/patches/metro+1.0.0.patch", "1");
  add();
  write("repo/scripts/postinstall-patches.mjs", 'patchPrefix: "metro+"');
  add();
  lock("2", "2");
  add();
  assert.equal(seen[1], seen[0]);
  assert.equal(new Set(seen).size, 4);
});
