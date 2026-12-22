#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// A ready-to-use worktree in seconds, and its removal.
//
//   node scripts/fork-worktree.mjs add <slug> <branch> [<base>]  ../paseo-<slug> on <branch>; a new
//                                                                branch starts at <base>
//                                                                (default upstream/main)
//                                                                --no-refill: do not make the next
//                                                                spare afterwards
//   node scripts/fork-worktree.mjs remove <slug>                 refuses with work left in it
//   node scripts/fork-worktree.mjs spare                         make or refresh the spares
//
// `add` takes a spare: a finished worktree of the same base, made ahead of time at the lowest
// priority, renamed and switched to the branch. Then it starts the next spare in the background.
// The nightly upstream sync refreshes them too. A new branch starts at the spare's commit, which can
// be up to a day behind the base, because moving it forward means building the packages again.
// Without a spare that fits, `add` does the same work while you wait.
//
// The slow parts of a new worktree are `npm ci` and the package builds. Both are kept in a store,
// ~/.paseo-fork-build/worktree-store, under the hash fork-prepare.mjs gives their inputs, so a
// worktree only ever gets an install made from its own lockfile, patches and Node, and builds made
// from its own sources:
//
//   modules/<install key>   node_modules, hardlinked into each worktree (5 GB once, not per worktree)
//   outputs/<packages key>  built packages, copied, because builds rewrite them in place
//
// A key the store lacks is filled from the main checkout when its last fork-prepare matches, else by
// running fork-prepare in the new worktree. That is the slow path, once per key.
//
// Hardlinked files are one file on disk: an edit in place would change every worktree. The store's
// files are therefore read-only. npm replaces files instead of editing them, so `npm ci` and
// `npm install` still work and only change their own worktree. To try an edit in a dependency,
// replace the file with a copy first: `cp f f.own && mv -f f.own f && chmod u+w f`.
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { acquireLock, createTimer, gitRoot, readStamp } from "./fork-build-lib.mjs";
import { isMainModule } from "./is-main-module.mjs";

const INSTALL_STAMP = "node_modules/.fork-install-stamp";
const PACKAGES_STAMP = "node_modules/.fork-packages-stamp";
// Tools write these in place, so a worktree starts without them.
const TOOL_CACHES = [".cache", ".vite", ".vite-temp", ".vitest"];
const KEEP = { modules: 2, outputs: 6 };
const TYPECHECK_STATE = ".dev/typecheck";
const STORE = path.join(os.homedir(), ".paseo-fork-build", "worktree-store");
const SPARE_BASES = ["upstream/main", "origin/main"];
// Marks a spare whose install and build outputs are complete.
const SPARE_READY = ".dev/spare-ready";

const log = (message) => process.stderr.write(`[fork-worktree] ${message}\n`);

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed (${result.status}): ${result.stderr ?? ""}`,
    );
  }
  return (result.stdout ?? "").trim();
}

const git = (cwd, ...args) => run("git", ["-C", cwd, ...args]);

export function parseKeys(output) {
  const keys = Object.fromEntries(
    output
      .split("\n")
      .filter(Boolean)
      .map((line) => line.split("=")),
  );
  if (!keys.install || !keys.packages) throw new Error(`fork-prepare --keys printed: ${output}`);
  return keys;
}

/** The checkouts of this repository, main checkout first. */
function checkouts(root) {
  return git(root, "worktree", "list", "--porcelain")
    .split("\n")
    .filter((line) => line.startsWith("worktree "))
    .map((line) => line.slice("worktree ".length));
}

/** node_modules folders of a checkout, one per workspace that has its own. */
function moduleDirs(root) {
  const { workspaces } = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
  return ["", ...workspaces]
    .map((dir) => path.join(dir, "node_modules"))
    .filter((dir) => existsSync(path.join(root, dir)));
}

/** What the package builds and generators wrote: git-ignored files that are not a tool's state. */
function buildOutputs(root) {
  return git(root, "ls-files", "--others", "--ignored", "--exclude-standard", "--directory")
    .split("\n")
    .map((entry) => entry.replace(/\/$/, ""))
    .filter((entry) =>
      /^packages\/[^/]+\/(dist|build|src\/generated|codegen\/generated|cpp\/.+|ios\/vendor|expo-env\.d\.ts)(\/|$)/.test(
        entry,
      ),
    )
    .filter((entry) => !/^packages\/(app|desktop|website)\/(dist|build)$/.test(entry));
}

/** Copies `entries` from one folder to another; `link` shares the files instead. */
export function copyTree(from, to, entries, { link = false } = {}) {
  for (const entry of entries) {
    const target = path.join(to, entry);
    mkdirSync(path.dirname(target), { recursive: true });
    run("cp", ["-a", link ? "-l" : "--reflink=auto", path.join(from, entry), target]);
  }
}

/** Links a store's node_modules into a checkout. Top-level dotfiles are rewritten in place: copies. */
export function linkModules(store, checkout, dirs) {
  copyTree(store, checkout, dirs, { link: true });
  for (const dir of dirs) {
    for (const entry of readdirSync(path.join(store, dir), { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.startsWith(".")) continue;
      const target = path.join(checkout, dir, entry.name);
      rmSync(target);
      run("cp", ["--preserve=timestamps", path.join(store, dir, entry.name), target]);
      run("chmod", ["u+w", target]);
    }
  }
}

/** Fills a store entry in one step, so a run that dies leaves nothing half-done behind. */
export function addToStore(entry, fill) {
  mkdirSync(path.dirname(entry), { recursive: true });
  const partial = mkdtempSync(`${entry}.partial-`);
  try {
    fill(partial);
    renameSync(partial, entry);
  } catch (error) {
    rmSync(partial, { recursive: true, force: true });
    throw error;
  }
}

/** Marks an entry used and drops the ones used longest ago. Worktrees keep their hardlinks. */
export function touchAndPrune(entry, keep) {
  const now = new Date();
  utimesSync(entry, now, now);
  const folder = path.dirname(entry);
  const entries = readdirSync(folder)
    .map((name) => path.join(folder, name))
    .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs);
  for (const old of entries.slice(keep)) rmSync(old, { recursive: true, force: true });
}

function storeModules(entry, source, { link }) {
  const dirs = moduleDirs(source);
  addToStore(entry, (partial) => {
    copyTree(source, partial, dirs, { link });
    for (const dir of dirs) {
      for (const cache of TOOL_CACHES) {
        rmSync(path.join(partial, dir, cache), { recursive: true, force: true });
      }
      run("find", [path.join(partial, dir), "-type", "f", "-exec", "chmod", "a-w", "{}", "+"]);
    }
    // The packages stamp belongs to the outputs, not to the install.
    rmSync(path.join(partial, PACKAGES_STAMP), { force: true });
  });
}

function storeOutputs(entry, source) {
  addToStore(entry, (partial) =>
    copyTree(source, partial, [...buildOutputs(source), PACKAGES_STAMP]),
  );
}

/** Runs `work` while no fork-prepare can change `checkout`. */
function whilePrepareWaits(checkout, work) {
  const gitDir = path.resolve(checkout, git(checkout, "rev-parse", "--git-dir"));
  const release = acquireLock(path.join(gitDir, "fork-prepare.lock"), log);
  try {
    return work();
  } finally {
    release();
  }
}

/**
 * Copies the typecheck state of the checkout whose commit is closest, so the first typecheck only
 * looks at what differs. fork-typecheck compares contents, so an old state costs time, not errors.
 */
function copyTypecheckState(root, worktree) {
  const stateDirs = (checkout) =>
    git(checkout, "ls-files", "--others", "--ignored", "--exclude-standard", "--directory")
      .split("\n")
      .filter((dir) => dir.endsWith("/.dev/"))
      .map((dir) => path.join(dir, "typecheck"))
      .filter((dir) => existsSync(path.join(checkout, dir, "state.json")));
  const busy = (checkout) => existsSync(path.join(checkout, TYPECHECK_STATE, "lock"));
  const closest = checkouts(root)
    .filter((checkout) => checkout !== worktree && existsSync(checkout) && !busy(checkout))
    .map((checkout) => ({ checkout, dirs: stateDirs(checkout) }))
    .filter(({ dirs }) => dirs.length > 0)
    .map(({ checkout, dirs }) => ({
      checkout,
      dirs,
      distance: git(
        root,
        "diff",
        "--name-only",
        git(checkout, "rev-parse", "HEAD"),
        git(worktree, "rev-parse", "HEAD"),
      ).split("\n").length,
    }))
    .sort((a, b) => b.dirs.length - a.dirs.length || a.distance - b.distance)[0];
  if (!closest) return "none to copy: the first typecheck is a full one";
  copyTree(closest.checkout, worktree, closest.dirs);
  if (busy(closest.checkout)) {
    // A check started there while we copied.
    for (const dir of closest.dirs) rmSync(path.join(worktree, dir), { recursive: true });
    return `${closest.checkout} was busy: the first typecheck is a full one`;
  }
  return `from ${path.basename(closest.checkout)}`;
}

const sparePath = (main, base) =>
  path.join(path.dirname(main), `.paseo-spare-${base.replaceAll("/", "-")}`);
// A worktree cut from upstream lacks the fork's scripts: always use this checkout's.
const PREPARE = path.join(import.meta.dirname, "fork-prepare.mjs");
const keysOf = (worktree) =>
  parseKeys(run(process.execPath, [PREPARE, "--keys"], { cwd: worktree }));
const isPrepared = (worktree, keys) =>
  readStamp(path.join(worktree, INSTALL_STAMP)) === keys.install &&
  readStamp(path.join(worktree, PACKAGES_STAMP)) === keys.packages;

const isAncestor = (root, commit, of) =>
  spawnSync("git", ["-C", root, "merge-base", "--is-ancestor", commit, of]).status === 0;

function add(root, { slug, branch, base = "upstream/main", refill }) {
  const timer = createTimer(log);
  const main = checkouts(root)[0];
  const worktree = path.join(path.dirname(main), `paseo-${slug}`);
  if (existsSync(worktree)) throw new Error(`${worktree} already exists.`);
  const known = spawnSync("git", [
    "-C",
    root,
    "rev-parse",
    "-q",
    "--verify",
    `refs/heads/${branch}`,
  ]);
  const isNew = known.status !== 0;

  const spare = [base, ...SPARE_BASES]
    .map((spareBase) => sparePath(main, spareBase))
    .find((candidate) => existsSync(path.join(candidate, SPARE_READY)));
  let isReady = false;
  if (spare) {
    timer.run("take the spare", () => {
      // First, so a second `add` cannot take the same one.
      rmSync(path.join(spare, SPARE_READY));
      const commit = git(spare, "rev-parse", "HEAD");
      isReady = isNew && spare === sparePath(main, base) && isAncestor(root, commit, base);
      git(root, "worktree", "move", spare, worktree);
      const start = isReady ? commit : base;
      git(worktree, "switch", "-q", ...(isNew ? ["--no-track", "-c", branch, start] : [branch]));
      const behind = isReady ? git(root, "rev-list", "--count", `${commit}..${base}`) : "0";
      if (behind !== "0") log(`${branch} starts ${behind} commit(s) behind ${base}`);
    });
  } else {
    timer.run("git worktree add", () => {
      const target = isNew ? ["--no-track", "-b", branch, worktree, base] : [worktree, branch];
      git(root, "worktree", "add", "-q", ...target);
    });
  }
  if (!isReady) {
    const keys = timer.run("hash install and package inputs", () => keysOf(worktree));
    if (!isPrepared(worktree, keys)) prepareCheckout(root, worktree, keys, timer);
  }
  installQuickHook(worktree);
  process.stderr.write(`${timer.table()}\n`);
  console.log(worktree);
  if (!refill) return;
  spawn("nice", ["-n", "19", process.execPath, import.meta.filename, "spare"], {
    cwd: main,
    detached: true,
    stdio: "ignore",
  }).unref();
}

/** Makes one spare per base, or brings an old one up to its base. */
function makeSpares(root) {
  const main = checkouts(root)[0];
  mkdirSync(STORE, { recursive: true });
  const release = acquireLock(path.join(STORE, "spares.lock"), log);
  for (const base of SPARE_BASES) {
    const timer = createTimer(log);
    const spare = sparePath(main, base);
    const ready = path.join(spare, SPARE_READY);
    if (!existsSync(spare)) git(root, "worktree", "add", "-q", "--detach", spare, base);
    const isCurrent = git(spare, "rev-parse", "HEAD") === git(root, "rev-parse", base);
    if (existsSync(ready) && isCurrent) continue;
    rmSync(ready, { force: true });
    git(spare, "switch", "-q", "--detach", base);
    const keys = keysOf(spare);
    if (!isPrepared(spare, keys)) prepareCheckout(root, spare, keys, timer);
    // The first check in the new worktree then only looks at what its own change touches.
    // A base with type errors still makes a good spare: the state holds them.
    timer.run("typecheck", () =>
      spawnSync(process.execPath, [path.join(import.meta.dirname, "fork-typecheck.mjs")], {
        cwd: spare,
        stdio: ["ignore", 2, 2],
      }),
    );
    // Git hashes every file of a fresh checkout once; let it write down the result now.
    git(spare, "status", "--porcelain");
    writeFileSync(ready, "");
    process.stderr.write(`${timer.table()}\n`);
  }
  release();
}

/** Gives a checkout its install, built packages and typecheck state. */
function prepareCheckout(root, worktree, keys, timer) {
  const main = checkouts(root)[0];
  const modules = path.join(STORE, "modules", keys.install);
  const outputs = path.join(STORE, "outputs", keys.packages);
  mkdirSync(STORE, { recursive: true });
  const release = acquireLock(path.join(STORE, "lock"), log);
  const mainHas = (stamp, key) => readStamp(path.join(main, stamp)) === key;

  if (!existsSync(modules) || !existsSync(outputs)) {
    whilePrepareWaits(main, () => {
      if (!existsSync(modules) && mainHas(INSTALL_STAMP, keys.install)) {
        timer.run("store node_modules (once per lockfile)", () =>
          storeModules(modules, main, { link: false }),
        );
      }
      if (!existsSync(outputs) && mainHas(PACKAGES_STAMP, keys.packages)) {
        timer.run("store built packages", () => storeOutputs(outputs, main));
      }
    });
  }
  const prepared = existsSync(modules) && existsSync(outputs);
  if (existsSync(modules) && readStamp(path.join(worktree, INSTALL_STAMP)) !== keys.install) {
    timer.run("link node_modules", () => {
      for (const dir of moduleDirs(worktree)) {
        rmSync(path.join(worktree, dir), { recursive: true, force: true });
      }
      linkModules(modules, worktree, moduleDirsOf(modules));
    });
  }
  if (existsSync(outputs)) {
    timer.run("copy built packages", () =>
      run("cp", ["-a", "--reflink=auto", `${outputs}/.`, worktree]),
    );
  }
  if (!prepared) {
    const heavy = spawnSync("sh", ["-c", "command -v heavy"]).status === 0 ? ["heavy"] : [];
    const [command, ...args] = [...heavy, process.execPath, PREPARE];
    timer.run("fork-prepare (nothing in the store matches)", () =>
      run(command, args, { cwd: worktree, stdio: ["ignore", 2, 2] }),
    );
    if (!existsSync(modules)) storeModules(modules, worktree, { link: true });
    if (!existsSync(outputs)) storeOutputs(outputs, worktree);
  }
  touchAndPrune(modules, KEEP.modules);
  touchAndPrune(outputs, KEEP.outputs);
  release();

  if (existsSync(path.join(worktree, "packages/app", TYPECHECK_STATE))) return;
  const started = Date.now();
  const note = copyTypecheckState(root, worktree);
  timer.record("copy typecheck state", (Date.now() - started) / 1000, note);
}

/** node_modules folders of a store entry, which has no package.json to read workspaces from. */
function moduleDirsOf(entry) {
  return run("find", [entry, "-name", "node_modules", "-prune", "-printf", "%P\\n"]).split("\n");
}

/**
 * A branch cut from upstream has upstream's commit hook, which checks every package from nothing.
 * This file, which lefthook reads on top of it, makes the hook run the fork's jobs instead.
 */
function installQuickHook(worktree) {
  if (existsSync(path.join(worktree, "scripts/fork-typecheck.mjs"))) return;
  const exclude = path.resolve(worktree, git(worktree, "rev-parse", "--git-path", "info/exclude"));
  const excluded = existsSync(exclude) ? readFileSync(exclude, "utf8") : "";
  if (!excluded.split("\n").includes("lefthook-local.yml")) {
    mkdirSync(path.dirname(exclude), { recursive: true });
    writeFileSync(exclude, `${excluded.replace(/(?<!\n)$/, "\n")}lefthook-local.yml\n`);
  }
  const jobs = readFileSync(path.join(import.meta.dirname, "../lefthook.yml"), "utf8");
  const script = path.join(import.meta.dirname, "fork-typecheck.mjs");
  writeFileSync(
    path.join(worktree, "lefthook-local.yml"),
    jobs.replace("scripts/fork-typecheck.mjs", () => JSON.stringify(script)),
  );
}

/** Processes whose working folder is in `dir`. */
function processesIn(dir) {
  if (!existsSync("/proc")) return [];
  return readdirSync("/proc")
    .filter((name) => /^\d+$/.test(name))
    .filter((pid) => {
      try {
        const cwd = readlinkSync(`/proc/${pid}/cwd`);
        return cwd === dir || cwd.startsWith(`${dir}/`);
      } catch {
        // Gone, or another user's.
        return false;
      }
    });
}

function remove(root, slug) {
  const main = checkouts(root)[0];
  const worktree = path.join(path.dirname(main), `paseo-${slug}`);
  if (worktree === main || !checkouts(root).includes(worktree)) {
    throw new Error(`${worktree} is not a worktree of ${main}.`);
  }
  const problems = [];
  if (git(worktree, "status", "--porcelain")) problems.push("uncommitted changes");
  const unpushed = git(worktree, "rev-list", "--count", "HEAD", "--not", "--remotes");
  if (unpushed !== "0") problems.push(`${unpushed} commit(s) on no remote`);
  const pids = processesIn(worktree);
  if (pids.length > 0) problems.push(`processes working in it (pid ${pids.join(", ")})`);
  if (problems.length > 0) throw new Error(`${worktree} stays: ${problems.join("; ")}.`);
  git(root, "worktree", "remove", worktree);
  console.log(`removed ${worktree}; its branch stays`);
}

if (isMainModule(import.meta.url)) {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { "no-refill": { type: "boolean", default: false } },
  });
  const [action, slug, branch, base] = positionals;
  const root = gitRoot();
  try {
    if (action === "add" && slug && branch) {
      add(root, { slug, branch, base, refill: !values["no-refill"] });
    } else if (action === "remove" && slug) remove(root, slug);
    else if (action === "spare") makeSpares(root);
    else
      throw new Error(
        "Usage: fork-worktree.mjs add <slug> <branch> [<base>] | remove <slug> | spare",
      );
  } catch (error) {
    log(error.message);
    process.exit(1);
  }
}
