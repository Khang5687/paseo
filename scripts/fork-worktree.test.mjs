import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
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
import { setTimeout as sleep } from "node:timers/promises";
import { isAlive } from "./fork-build-lib.mjs";
import { SCRIPTS_FILE, typecheckScripts } from "./fork-typecheck-program.mjs";
import { addToStore, copyTypecheckState, parseKeys, touchAndPrune } from "./fork-worktree.mjs";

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
    // With it, the quick type check of a spare is the full one, which saves nothing.
    GITHUB_ACTIONS: "",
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
  write(main, "packages/protocol/package.json", JSON.stringify({ name: "@x/protocol" }));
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
  // Never the real one: what goes on in the background would wait in the line of this machine.
  env.PATH = fakeProgram({ home, env, write }, "heavy", `HEAVY_HELD=1 exec "$@"`);
  const script = path.join(scripts, "fork-worktree.mjs");
  const worktree = (...args) => run(main, process.execPath, script, ...args);
  /** Starts the script without waiting for it; `extra` is added to its environment. */
  const start = (args, extra) =>
    spawn(process.execPath, [script, ...args], {
      cwd: main,
      env: { ...env, ...extra },
      stdio: "ignore",
    });
  return { home, main, env, git, write, worktree, start };
}

/** Fork main and upstream are both at the checkout's commit, as after a sync. */
function sync(main, git) {
  for (const remote of ["origin", "upstream"]) {
    git(main, "update-ref", `refs/remotes/${remote}/main`, "HEAD");
  }
}

/** Puts a program called `name` first on the PATH and returns that PATH. */
function fakeProgram({ home, env, write }, name, script) {
  const real = spawnSync("sh", ["-c", `command -v ${name}`], { env, encoding: "utf8" }).stdout;
  write(home, `bin/${name}`, `#!/bin/sh\n${script.replaceAll("REAL", real.trim())}\n`);
  chmodSync(path.join(home, "bin", name), 0o755);
  return `${path.join(home, "bin")}${path.delimiter}${env.PATH}`;
}

/** Whether the packages of a checkout are built from its sources and install. */
function isBuilt(checkout, { env }) {
  const prepare = [path.join(scripts, "fork-prepare.mjs"), "--keys"];
  const { stdout } = spawnSync(process.execPath, prepare, { cwd: checkout, env, encoding: "utf8" });
  const stamp = path.join(checkout, "node_modules/.fork-packages-stamp");
  return existsSync(stamp) && readFileSync(stamp, "utf8").trim() === parseKeys(stdout).packages;
}

async function until(what, isTrue) {
  const end = Date.now() + 20_000;
  while (!isTrue()) {
    assert.ok(Date.now() < end, `waited 20 s until ${what}`);
    await sleep(50);
  }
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
  const setBase = () => sync(main, git);
  setBase();
  assert.ok(worktree("spare").ok);
  const scriptsFile = path.join(home, ".paseo-spare-upstream-main", SCRIPTS_FILE);
  mkdirSync(path.dirname(scriptsFile), { recursive: true });
  writeFileSync(scriptsFile, "older scripts");
  const spares = worktree("spare");
  assert.ok(spares.ok, spares.output);
  assert.notEqual(readFileSync(scriptsFile, "utf8"), "older scripts");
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

test("a new branch starts at the newest upstream commit fork main has, or at a base named by hand", (t) => {
  const { home, main, git, worktree } = createRepo(t);
  const commit = (message) => {
    git(main, "commit", "-q", "--allow-empty", "-m", message);
    return git(main, "rev-parse", "HEAD");
  };
  const synced = commit("upstream, in fork main");
  sync(main, git);
  assert.ok(worktree("spare").ok);
  git(main, "switch", "-qc", "upstream");
  const ahead = commit("upstream, not in fork main yet");
  git(main, "update-ref", "refs/remotes/upstream/main", "HEAD");
  git(main, "switch", "-q", "main");
  const fork = commit("a fork change");
  git(main, "update-ref", "refs/remotes/origin/main", "HEAD");

  const startOf = (slug, ...base) => {
    const added = worktree("add", slug, `feat/${slug}`, ...base, "--no-refill");
    assert.ok(added.ok, added.output);
    return git(path.join(home, `paseo-${slug}`), "rev-parse", "HEAD");
  };
  // The first two take a spare, the others make their own worktree.
  assert.equal(startOf("one"), synced);
  assert.equal(startOf("two", "upstream/main"), ahead);
  assert.equal(startOf("three", "origin/main"), fork);
  assert.equal(startOf("four"), synced);
  assert.equal(startOf("five", ahead), ahead);
});

test("a `spare` in a heavy job waits for another one that works", async (t) => {
  const { home, main, git, start } = createRepo(t);
  sync(main, git);
  const lock = path.join(home, ".paseo-fork-build/worktree-store/spares.lock");
  mkdirSync(path.dirname(lock), { recursive: true });
  writeFileSync(lock, String(process.pid));
  const spare = start(["spare"]);
  const ended = once(spare, "exit");
  await sleep(3000);
  assert.equal(spare.exitCode, null);
  rmSync(lock);
  assert.deepEqual(await ended, [0, null]);
});

test("a spare that waits for its turn in `heavy` holds up no new worktree", async (t) => {
  const repo = createRepo(t);
  const { home, main, git, write, worktree, start } = repo;
  const upstream = () => sync(main, git);
  assert.ok(worktree("add", "zero", "feat/zero", "origin/main", "--no-refill").ok);
  write(main, "packages/protocol/src/index.ts", "export const a = 2;\n");
  git(main, "commit", "-qam", "nobody built this yet");
  upstream();
  const PATH = fakeProgram(
    repo,
    "heavy",
    `echo x >> "$HOME/waiting"
while [ ! -e "$HOME/go" ]; do [ -d "$HOME" ] || exit 1; sleep 0.05; done
HEAVY_HELD=1 exec "$@"`,
  );
  fakeProgram(
    repo,
    "npm",
    `case "$*" in --version) exec REAL --version ;; esac\necho new > packages/protocol/dist/index.js
for name in highlight client relay plugin server cli; do mkdir -p packages/$name/dist; done
mkdir -p packages/expo-two-way-audio/build`,
  );
  const inLine = { PATH, HEAVY_HELD: "" };
  const spare = start(["spare"], inLine);
  const ended = once(spare, "exit");
  const waiting = path.join(home, "waiting");
  await until("the spare waits", () => existsSync(waiting));

  const built = (slug) =>
    readFileSync(path.join(home, `paseo-${slug}/packages/protocol/dist/index.js`), "utf8");
  for (const [slug, base] of [
    ["one", "origin/main"],
    ["two", "upstream/main"],
  ]) {
    const added = start(["add", slug, `feat/${slug}`, base, "--no-refill"], inLine);
    const [code] = await Promise.race([
      once(added, "exit"),
      sleep(15_000, ["still waiting"], { ref: false }),
    ]);
    assert.equal(code, 0, slug);
    assert.ok(existsSync(path.join(home, `paseo-${slug}/node_modules/lib/index.js`)));
    assert.equal(built(slug), "built\n");
  }
  assert.equal(spare.exitCode, null);

  // A job that has the turn would wait for ever: the first spare gets its turn only after it.
  const inTurn = start(["spare"], { PATH });
  const [refused] = await Promise.race([
    once(inTurn, "exit"),
    sleep(15_000, ["still waiting"], { ref: false }),
  ]);
  inTurn.kill();
  assert.equal(refused, 1);

  // The second one's packages are built once it is their turn.
  await until("its build waits", () => readFileSync(waiting, "utf8").length >= 4);
  writeFileSync(path.join(home, "go"), "");
  await until("its packages are built", () => built("two") === "new\n");
  await ended;
  await until("nothing builds there", () => {
    const { stdout } = spawnSync("ps", ["-A", "-o", "args="], { encoding: "utf8" });
    return !stdout.includes(`${path.join(scripts, "fork-worktree.mjs")} fill`);
  });
});

test("making the spares cleans up what would make the first commit of a new worktree slow", (t) => {
  const { main, git, write, worktree } = createRepo(t);
  sync(main, git);
  const looseObjects = () => Number.parseInt(git(main, "count-objects"), 10);
  const addUnused = (count) => {
    const files = Array.from({ length: count }, (_, i) => `node_modules/unused/${count}-${i}`);
    for (const file of files) write(main, file, file);
    git(main, "hash-object", "-w", ...files);
  };

  addUnused(100);
  const before = looseObjects();
  assert.ok(worktree("spare").ok);
  assert.ok(looseObjects() >= before, "few enough to leave alone");

  addUnused(3001);
  const made = worktree("spare");
  assert.ok(made.ok, made.output);
  assert.ok(looseObjects() < 100, git(main, "count-objects"));
  assert.match(git(main, "log", "--format=%s"), /base/);
});

test("a spare that installed itself is brought up to date when only the packages change", (t) => {
  const repo = createRepo(t);
  const { home, main, git, write, worktree } = repo;
  repo.env.PATH = fakeProgram(
    repo,
    "npm",
    `case "$*" in --version) exec REAL --version ;; esac
mkdir -p node_modules/lib
[ -e node_modules/lib/index.js ] || echo new > node_modules/lib/index.js
[ -e node_modules/.package-lock.json ] || echo '{}' > node_modules/.package-lock.json
mkdir -p packages/protocol/dist
cp packages/protocol/src/index.ts packages/protocol/dist/index.js
for name in highlight client relay plugin server cli; do mkdir -p packages/$name/dist; done
mkdir -p packages/expo-two-way-audio/build`,
  );
  write(main, "scripts/npm-retry.mjs", readFileSync(path.join(scripts, "npm-retry.mjs"), "utf8"));
  // Nothing in the store has this lockfile: the first spare installs and fills the store.
  write(main, "package-lock.json", '{ "new": true }');
  const spareWith = (source) => {
    write(main, "packages/protocol/src/index.ts", source);
    git(main, "add", ".");
    git(main, "commit", "-qm", "newer");
    sync(main, git);
    const made = worktree("spare");
    assert.ok(made.ok, made.output);
  };
  const spare = path.join(home, ".paseo-spare-upstream-main");
  spareWith("one\n");
  for (const own of [".fork-packages-stamp", ".fork-install-stamp", ".package-lock.json"]) {
    assert.notEqual(statSync(path.join(spare, "node_modules", own)).mode & 0o200, 0, own);
  }
  assert.equal(statSync(path.join(spare, "node_modules/lib/index.js")).mode & 0o222, 0);
  // As the version before this one left it.
  chmodSync(path.join(spare, "node_modules/.fork-packages-stamp"), 0o444);
  spareWith("two\n");
  assert.equal(readFileSync(path.join(spare, "packages/protocol/dist/index.js"), "utf8"), "two\n");

  const lockfileOnly = () => {
    const made = worktree("spare", "--lockfile");
    assert.ok(made.ok, made.output);
    return git(spare, "rev-parse", "HEAD") === git(main, "rev-parse", "HEAD");
  };
  const moveBase = (file) => {
    write(main, file, "three\n");
    git(main, "add", ".");
    git(main, "commit", "-qm", "newest");
    sync(main, git);
  };
  moveBase("packages/protocol/src/index.ts");
  assert.equal(lockfileOnly(), false, "nothing to install");
  for (const input of ["package-lock.json", "patches/a.patch"]) {
    moveBase(input);
    assert.equal(lockfileOnly(), true, input);
  }
});

test("a new lockfile only brings what differs, with fresh packages for other patches", async (t) => {
  const repo = createRepo(t);
  const { home, main, git, write, worktree } = repo;
  repo.env.PATH = fakeProgram(
    repo,
    "npm",
    `case "$*" in --version) cat "$HOME/npm-version" 2>/dev/null || exec REAL --version; exit ;; esac
[ "$1" = run ] || echo "$1" >> "$HOME/npm-calls"
[ "$1" != ci ] || rm -rf node_modules
if [ "$1" = install ] && [ -e "$HOME/moves-lockfile" ]; then echo moved > package-lock.json; fi
if [ "$1" = install ] && [ -e "$HOME/fails" ]; then exit 1; fi
for name in lib patched; do
  mkdir -p node_modules/$name
  [ -e node_modules/$name/index.js ] || cat package-lock.json > node_modules/$name/index.js
done
echo '{}' > node_modules/.package-lock.json
[ "$2" != build:server:clean ] || rm -rf packages/protocol/dist
for name in highlight protocol client relay plugin server cli; do mkdir -p packages/$name/dist; done
mkdir -p packages/expo-two-way-audio/build
case "$2" in build:server*)
  ls packages/protocol/dist > "$HOME/during-build"
  echo built > "packages/protocol/dist/$(cat package-lock.json).js"
esac`,
  );
  write(main, "scripts/npm-retry.mjs", readFileSync(path.join(scripts, "npm-retry.mjs"), "utf8"));
  const moveBase = (version) => {
    write(main, "package-lock.json", version);
    write(
      main,
      "patches/patched+1.patch",
      `diff --git a/node_modules/patched/index.js b/node_modules/patched/index.js\n${version}\n`,
    );
    git(main, "add", ".");
    git(main, "commit", "-qm", version);
    sync(main, git);
  };
  const calls = () => readFileSync(path.join(home, "npm-calls"), "utf8").trim().split("\n");
  const spare = path.join(home, ".paseo-spare-upstream-main");
  const installed = (dir) =>
    ["lib", "patched"].map((name) =>
      readFileSync(path.join(dir, `node_modules/${name}/index.js`), "utf8"),
    );

  // The main checkout's install does not say which patches it has.
  moveBase("one");
  const made = worktree("spare");
  assert.ok(made.ok, made.output);
  assert.deepEqual(calls(), ["ci"]);

  moveBase("two");
  assert.ok(worktree("spare").ok);
  assert.deepEqual(calls(), ["ci", "install"]);
  assert.deepEqual(installed(spare), ["one", "two"]);
  assert.equal(statSync(path.join(spare, "node_modules/patched/index.js")).mode & 0o222, 0);

  moveBase("three");
  const added = worktree("add", "one", "feat/one", "upstream/main", "--no-refill");
  assert.ok(added.ok, added.output);
  assert.match(added.output, /building the packages in the background/);
  assert.deepEqual(calls(), ["ci", "install", "install"]);
  assert.deepEqual(installed(path.join(home, "paseo-one")), ["one", "three"]);
  await until("its packages are built", () => isBuilt(path.join(home, "paseo-one"), repo));
  // A test that runs meanwhile still finds the old build.
  assert.equal(readFileSync(path.join(home, "during-build"), "utf8"), "two.js\n");
  assert.deepEqual(readdirSync(path.join(home, "paseo-one/packages/protocol/dist")), ["three.js"]);

  // npm found the lockfile wrong: then it is not a small step from the last one.
  write(home, "moves-lockfile", "");
  moveBase("four");
  const again = worktree("spare");
  assert.ok(again.ok, again.output);
  assert.deepEqual(calls().slice(3), ["install", "ci"]);
  assert.deepEqual(installed(spare), ["four", "four"]);
  assert.equal(git(spare, "status", "--porcelain"), "");

  rmSync(path.join(home, "moves-lockfile"));
  write(home, "fails", "");
  moveBase("five");
  assert.ok(worktree("spare").ok);
  assert.deepEqual(calls().slice(5), ["install", "ci"]);
  assert.deepEqual(installed(spare), ["five", "five"]);

  rmSync(path.join(home, "fails"));
  write(home, "npm-version", "1.0.0\n");
  moveBase("six");
  assert.ok(worktree("spare").ok);
  assert.deepEqual(calls().slice(7), ["ci"], "another npm starts from nothing");

  // Without a spare, an install goes on from the last one in the store. A run that died while it
  // stored one left this.
  const store = path.join(home, ".paseo-fork-build/worktree-store");
  write(store, "modules/dead.partial-x/node_modules/lib/index.js", "half\n");
  for (const name of ["upstream-main", "upstream-main-2", "origin-main"]) {
    rmSync(path.join(home, `.paseo-spare-${name}`, ".dev/spare-ready"));
  }
  moveBase("seven");
  const without = worktree("add", "two", "feat/two", "upstream/main", "--no-refill");
  assert.ok(without.ok, without.output);
  assert.deepEqual(calls().slice(8), ["install"]);
  assert.deepEqual(installed(path.join(home, "paseo-two")), ["six", "seven"]);
  await until("its packages are built", () => isBuilt(path.join(home, "paseo-two"), repo));

  // Its agent can edit while the builds run, so they are nobody else's.
  const own = readFileSync(path.join(home, "paseo-one/node_modules/.fork-packages-stamp"), "utf8");
  assert.equal(existsSync(path.join(store, "outputs", own)), false);
});

test("a build that fails or is stopped never counts, and leaves nothing older to test with", async (t) => {
  const repo = createRepo(t);
  const { home, main, git, write, worktree } = repo;
  repo.env.PATH = fakeProgram(
    repo,
    "npm",
    `case "$*" in --version) exec REAL --version ;; esac
for name in highlight protocol client relay plugin server cli; do mkdir -p packages/$name/dist; done
mkdir -p packages/expo-two-way-audio/build
case "$2" in build:server*)
  cp packages/protocol/src/index.ts packages/protocol/dist/new.js
  if [ -e "$HOME/hang" ]; then echo $$ > "$HOME/half"; exec sleep 300; fi
  [ ! -e "$HOME/fails" ] || exit 1
esac`,
  );
  sync(main, git);
  assert.ok(worktree("spare").ok);
  const moveBase = (source) => {
    write(main, "packages/protocol/src/index.ts", source);
    git(main, "add", ".");
    git(main, "commit", "-qm", source);
    sync(main, git);
  };
  const add = async (slug) => {
    const added = worktree("add", slug, `feat/${slug}`, "upstream/main", "--no-refill");
    assert.ok(added.ok, added.output);
    const dir = path.join(home, `paseo-${slug}`);
    const output = path.join(dir, ".dev/package-build.log");
    assert.ok(added.output.includes(output), "it names the log");
    const read = () => readFileSync(output, "utf8");
    await until("the build ended", () => /the (packages are built|build failed)/.test(read()));
    return { dir, output: read() };
  };
  const builtIn = (dir) => readdirSync(path.join(dir, "packages/protocol/dist"));

  write(home, "fails", "");
  moveBase("one\n");
  const failed = await add("one");
  assert.match(failed.output, /the build failed \(exit 1\)/);
  assert.deepEqual(builtIn(failed.dir), ["new.js"], "only what this build wrote");
  assert.equal(isBuilt(failed.dir, repo), false);
  rmSync(path.join(home, "fails"));

  // `heavy` gives up before the build starts.
  const turn = readFileSync(path.join(home, "bin/heavy"), "utf8");
  fakeProgram(repo, "heavy", "exit 75");
  moveBase("two\n");
  const refused = await add("two");
  assert.match(refused.output, /the build failed \(exit 75\)/);
  assert.deepEqual(builtIn(refused.dir), []);
  write(home, "bin/heavy", turn);

  const prepare = [path.join(scripts, "fork-prepare.mjs"), "--update"];
  const options = { cwd: refused.dir, env: repo.env, stdio: "ignore" };
  assert.equal(spawnSync(process.execPath, prepare, options).status, 0);
  assert.equal(isBuilt(refused.dir, repo), true);
  // Stopped halfway with another source, which then goes back to what it was.
  const source = "packages/protocol/src/index.ts";
  write(refused.dir, source, "three\n");
  write(home, "hang", "");
  const half = path.join(home, "half");
  const stopped = spawn(process.execPath, prepare, options);
  await until("the build is halfway", () => existsSync(half) && readFileSync(half, "utf8"));
  stopped.kill("SIGTERM");
  await once(stopped, "exit");
  write(refused.dir, source, "two\n");
  assert.equal(isBuilt(refused.dir, repo), false);
});

test("a spare whose install was stopped halfway is installed from nothing the next time", async (t) => {
  const repo = createRepo(t);
  const { home, main, git, write, worktree, start } = repo;
  repo.env.PATH = fakeProgram(
    repo,
    "npm",
    `case "$*" in --version) exec REAL --version ;; esac
[ "$1" = run ] || echo "$1" >> "$HOME/npm-calls"
[ "$1" != ci ] || rm -rf node_modules
mkdir -p node_modules/lib
if [ "$1" = install ] && [ -e "$HOME/hang" ]; then
  rm -f node_modules/lib/index.js
  echo $$ > "$HOME/half"
  exec sleep 300
fi
# As the real one: a package that has a package.json is left as it is.
if [ ! -e node_modules/lib/package.json ]; then
  echo '{}' > node_modules/lib/package.json
  cat package-lock.json > node_modules/lib/index.js
fi
echo '{}' > node_modules/.package-lock.json
for name in highlight protocol client relay plugin server cli; do mkdir -p packages/$name/dist; done
mkdir -p packages/expo-two-way-audio/build`,
  );
  write(main, "scripts/npm-retry.mjs", readFileSync(path.join(scripts, "npm-retry.mjs"), "utf8"));
  const moveBase = (version) => {
    write(main, "package-lock.json", version);
    git(main, "add", ".");
    git(main, "commit", "-qm", version);
    sync(main, git);
  };
  moveBase("one");
  assert.ok(worktree("spare").ok);
  moveBase("two");
  write(home, "hang", "");
  const half = path.join(home, "half");
  const stopped = start(["spare"]);
  await until("npm is halfway", () => existsSync(half) && readFileSync(half, "utf8") !== "");
  stopped.kill("SIGTERM");
  await until("npm is gone", () => !isAlive(Number(readFileSync(half, "utf8"))));
  rmSync(path.join(home, "hang"));

  const again = worktree("spare");
  assert.ok(again.ok, again.output);
  const calls = readFileSync(path.join(home, "npm-calls"), "utf8").trim().split("\n");
  assert.deepEqual(calls, ["ci", "install", "ci"]);
  assert.ok(worktree("add", "one", "feat/one", "upstream/main", "--no-refill").ok);
  const lib = path.join(home, "paseo-one/node_modules/lib/index.js");
  assert.equal(readFileSync(lib, "utf8"), "two");
});

test("a spare that was stopped while it got its packages gets the rest the next time", async (t) => {
  for (const [what, copied, stamp, file] of [
    [
      "install",
      `*" -a -l "*"/worktree-store/modules/"*"/node_modules "*`,
      "node_modules/.fork-install-stamp",
      "node_modules/lib/index.js",
    ],
    [
      "builds",
      `*"/worktree-store/outputs/"*" "*"/.paseo-spare-upstream-main "*`,
      "node_modules/.fork-packages-stamp",
      "packages/protocol/dist/index.js",
    ],
  ]) {
    const repo = createRepo(t);
    const { home, main, git, worktree, start } = repo;
    sync(main, git);
    // Fills the store.
    assert.ok(worktree("add", "zero", "feat/zero", "origin/main", "--no-refill").ok);
    const half = path.join(home, "half");
    // `cp` takes the files of a folder in the order of their inodes, so a stamp can come first.
    const PATH = fakeProgram(
      repo,
      "cp",
      `case " $* " in ${copied})
  for target; do :; done
  for from; do case "$from" in *worktree-store*)
    [ ! -e "$from/.fork-install-stamp" ] || { mkdir "$target"; REAL "$from/.fork-install-stamp" "$target/"; }
    [ ! -e "$from/${stamp}" ] || REAL "$from/${stamp}" "$target/${stamp}"
  esac; done
  echo $$ > "$HOME/half"
  exec sleep 300 ;;
esac
exec REAL "$@"`,
    );
    const stopped = start(["spare"], { PATH });
    await until(`the ${what} are halfway`, () => existsSync(half) && readFileSync(half, "utf8"));
    stopped.kill("SIGKILL");
    process.kill(Number(readFileSync(half, "utf8")));
    await once(stopped, "exit");
    rmSync(path.join(home, "bin/cp"));

    const again = worktree("spare");
    assert.ok(again.ok, again.output);
    const spare = path.join(home, ".paseo-spare-upstream-main");
    assert.ok(existsSync(path.join(spare, ".dev/spare-ready")));
    assert.ok(existsSync(path.join(spare, file)), `the spare is ready without its ${what}`);
  }
});

test("a new worktree that is cancelled stops its install", async (t) => {
  const repo = createRepo(t);
  const { home, main, git, write, start } = repo;
  write(main, "package-lock.json", '{ "new": true }');
  write(main, "scripts/npm-retry.mjs", readFileSync(path.join(scripts, "npm-retry.mjs"), "utf8"));
  git(main, "add", ".");
  git(main, "commit", "-qm", "another lockfile");
  git(main, "push", "-q", "origin", "main");
  const PATH = fakeProgram(
    repo,
    "npm",
    `case "$*" in --version) exec REAL --version ;; esac\necho $$ >> "$HOME/installs"\nsleep 300 &\necho $! >> "$HOME/installs"\nwait`,
  );
  const pids = () =>
    existsSync(path.join(home, "installs"))
      ? readFileSync(path.join(home, "installs"), "utf8").trim().split("\n").map(Number)
      : [];
  let started = 0;
  for (const signal of ["SIGTERM", "SIGKILL"]) {
    const added = start(["add", signal, `feat/${signal}`, "origin/main", "--no-refill"], { PATH });
    await until("the install runs", () => pids().length === started + 2);
    started += 2;
    added.kill(signal);
    await until("the install has stopped", () => !pids().some(isAlive));
  }
  // npm-retry.mjs would start another one.
  await sleep(1500);
  assert.equal(pids().length, started);
});

test("the typecheck state comes from a checkout with the same scripts, a killed check or not", (t) => {
  const { home, main, git, write } = createRepo(t);
  const state = "packages/protocol/.dev/typecheck/state.json";
  for (const slug of ["same", "other", "new"]) {
    git(main, "worktree", "add", "-q", "--detach", path.join(home, slug));
  }
  write(path.join(home, "other"), state, "other");
  write(path.join(home, "other"), SCRIPTS_FILE, "older scripts");
  const target = path.join(home, "new");
  assert.match(copyTypecheckState(main, target), /none to copy/);
  write(path.join(home, "same"), state, "same");
  write(path.join(home, "same"), SCRIPTS_FILE, typecheckScripts(scripts));
  // What older scripts saved there goes.
  write(target, state, "older");
  write(target, "packages/protocol/.dev/typecheck/older.json", "older");
  const { pid } = spawnSync("true");
  write(path.join(home, "same"), ".dev/typecheck/lock", String(pid));
  assert.equal(copyTypecheckState(main, target), "from same");
  assert.equal(readFileSync(path.join(target, state), "utf8"), "same");
  assert.deepEqual(readdirSync(path.dirname(path.join(target, state))), ["state.json"]);
  assert.equal(readFileSync(path.join(target, SCRIPTS_FILE), "utf8"), typecheckScripts(scripts));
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
