import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { addToStore, parseKeys, touchAndPrune } from "./fork-worktree.mjs";

const scripts = import.meta.dirname;

function tempDir(t) {
  const dir = mkdtempSync(path.join(os.tmpdir(), "fork-worktree-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** A repo with a remote, whose main checkout has the install and build of its current commit. */
function createRepo(t) {
  const home = tempDir(t);
  const main = path.join(home, "paseo");
  const env = {
    ...process.env,
    HOME: home,
    HEAVY_HELD: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@t",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@t",
  };
  const run = (cwd, command, ...args) => {
    const result = spawnSync(command, args, { cwd, env, encoding: "utf8" });
    return { ...result, ok: result.status === 0, output: `${result.stdout}${result.stderr}` };
  };
  const git = (cwd, ...args) => {
    const result = run(cwd, "git", ...args);
    assert.ok(result.ok, result.output);
    return result.stdout.trim();
  };
  const write = (cwd, file, content) => {
    mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
    writeFileSync(path.join(cwd, file), content);
  };
  mkdirSync(main);
  git(home, "init", "-q", "--bare", "remote.git");
  git(main, "init", "-q", "-b", "main");
  git(main, "remote", "add", "origin", path.join(home, "remote.git"));
  write(main, "package.json", JSON.stringify({ workspaces: ["packages/protocol"] }));
  write(main, "package-lock.json", "{}");
  write(main, "patches/a.patch", "");
  write(main, "scripts/postinstall-patches.mjs", "");
  write(main, "packages/protocol/src/index.ts", "export const a = 1;\n");
  write(main, ".gitignore", "node_modules/\ndist/\n.dev/\n");
  git(main, "add", ".");
  git(main, "commit", "-qm", "base");
  git(main, "push", "-q", "origin", "main");

  const keys = parseKeys(
    run(main, process.execPath, path.join(scripts, "fork-prepare.mjs"), "--keys").stdout,
  );
  write(main, "node_modules/lib/index.js", "installed\n");
  write(main, "node_modules/.package-lock.json", "{}");
  write(main, "node_modules/.vite/cache.json", "{}");
  write(main, "node_modules/.fork-install-stamp", keys.install);
  write(main, "node_modules/.fork-packages-stamp", keys.packages);
  write(main, "packages/protocol/dist/index.js", "built\n");
  const worktree = (...args) =>
    run(main, process.execPath, path.join(scripts, "fork-worktree.mjs"), ...args);
  return { home, main, git, write, worktree };
}

test("a new worktree shares the install read-only and gets its own build and stamps", (t) => {
  const { home, main, git, worktree } = createRepo(t);
  const added = worktree("add", "one", "feat/one", "origin/main", "--no-refill");
  assert.ok(added.ok, added.output);

  const one = path.join(home, "paseo-one");
  assert.equal(added.stdout.trim(), one);
  assert.equal(git(one, "branch", "--show-current"), "feat/one");
  const second = worktree("add", "two", "feat/two", "origin/main", "--no-refill");
  assert.ok(second.ok, second.output);
  const stat = (dir, file) => statSync(path.join(dir, file));
  const two = path.join(home, "paseo-two");
  const library = "node_modules/lib/index.js";
  assert.equal(stat(one, library).ino, stat(two, library).ino);
  assert.equal(stat(one, library).mode & 0o222, 0);
  // Editing or reinstalling in a worktree must never reach the main checkout.
  assert.notEqual(stat(one, library).ino, stat(main, library).ino);
  assert.notEqual(stat(main, library).mode & 0o200, 0);
  for (const own of ["node_modules/.package-lock.json", "node_modules/.fork-install-stamp"]) {
    assert.notEqual(stat(one, own).ino, stat(two, own).ino);
    assert.notEqual(stat(one, own).mode & 0o200, 0);
  }
  const built = "packages/protocol/dist/index.js";
  assert.equal(readFileSync(path.join(one, built), "utf8"), "built\n");
  assert.notEqual(stat(one, built).ino, stat(two, built).ino);
  assert.equal(existsSync(path.join(one, "node_modules/.vite")), false);
  // The commit hook of a branch without the quick check is pointed at it, out of git's sight.
  assert.match(readFileSync(path.join(one, "lefthook-local.yml"), "utf8"), /fork-typecheck\.mjs/);
  assert.equal(git(one, "status", "--porcelain"), "");
});

test("a new worktree starts at the base when its spare is behind, and two adds get two spares", (t) => {
  const { home, main, git, write, worktree } = createRepo(t);
  const setBase = () => git(main, "update-ref", "refs/remotes/upstream/main", "HEAD");
  setBase();
  const spares = worktree("spare");
  assert.ok(spares.ok, spares.output);
  write(main, "readme.md", "newer\n");
  git(main, "add", ".");
  git(main, "commit", "-qm", "newer");
  setBase();
  for (const slug of ["one", "two"]) {
    const added = worktree("add", slug, `feat/${slug}`, "upstream/main", "--no-refill");
    assert.ok(added.ok, added.output);
    assert.match(added.output, /take the spare/);
    const dir = path.join(home, `paseo-${slug}`);
    assert.equal(readFileSync(path.join(dir, "readme.md"), "utf8"), "newer\n");
    assert.equal(readFileSync(path.join(dir, "node_modules/lib/index.js"), "utf8"), "installed\n");
  }
});

test("a worktree with work that exists nowhere else is not removed", (t) => {
  const { home, git, write, worktree } = createRepo(t);
  assert.ok(worktree("add", "one", "feat/one", "origin/main", "--no-refill").ok);
  const one = path.join(home, "paseo-one");

  write(one, "new.txt", "x");
  assert.match(worktree("remove", "one").output, /uncommitted changes/);
  git(one, "add", ".");
  git(one, "commit", "-qm", "work");
  assert.match(worktree("remove", "one").output, /1 commit\(s\) on no remote/);
  assert.ok(existsSync(path.join(one, "new.txt")));
  git(one, "push", "-q", "origin", "feat/one");
  const removed = worktree("remove", "one");
  assert.ok(removed.ok, removed.output);
  assert.equal(existsSync(one), false);
  assert.match(git(path.join(home, "paseo"), "branch", "--list", "feat/one"), /feat\/one/);
});

test("a store entry that could not be filled is not left behind", (t) => {
  const entry = path.join(tempDir(t), "modules", "key");
  assert.throws(
    () =>
      addToStore(entry, (partial) => {
        writeFileSync(path.join(partial, "half"), "");
        throw new Error("disk full");
      }),
    /disk full/,
  );
  assert.deepEqual(readdirSync(path.dirname(entry)), []);
});

test("the store keeps the entries used last", (t) => {
  const dir = tempDir(t);
  for (const [index, name] of ["old", "used", "new"].entries()) {
    mkdirSync(path.join(dir, name));
    utimesSync(path.join(dir, name), 1000 + index, 1000 + index);
  }
  touchAndPrune(path.join(dir, "old"), 2);
  assert.deepEqual(readdirSync(dir).sort(), ["new", "old"]);
});
