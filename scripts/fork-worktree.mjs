#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// A ready-to-use worktree in seconds, and its removal.
//
//   node scripts/fork-worktree.mjs add <slug> <branch> [<base>]  ../paseo-<slug> on <branch>; a new
//                                                                branch starts at <base>
//                                                                (default: the newest upstream
//                                                                commit fork main has)
//                                                                --no-refill: do not make the next
//                                                                spare afterwards
//   node scripts/fork-worktree.mjs remove <slug>                 refuses with work left in it
//   node scripts/fork-worktree.mjs spare                         make or refresh the spares
//                                                                --lockfile: only those a new
//                                                                worktree would have to install
//   node scripts/fork-worktree.mjs install                       does that whenever a base moves
//                                                                (a user systemd unit)
//   node scripts/fork-worktree.mjs uninstall                     removes the unit
//   node scripts/fork-worktree.mjs fill [--store]                `add` and `spare` call it: install
//                                                                and build this checkout in the
//                                                                `heavy` line; --store keeps the
//                                                                result for other worktrees;
//                                                                --install-only: no builds
//   node scripts/fork-worktree.mjs build                         `add` leaves it running: `fill`,
//                                                                and no older build after a failure
//
// `add` takes a spare: a finished worktree of the same base, made ahead of time at the lowest
// priority, renamed and switched to the branch. Then it starts the next spare in the background.
// A new branch always starts at the base. When nothing built its packages yet, that happens in the
// background, and the worktree has an older build until then. Only a lockfile that nothing installed
// yet makes `add` wait for an install.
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
// running fork-prepare in the new worktree. That is the slow path, once per key. An install starts
// from the one that is there, or the last one of the store, and only fetches what differs. It waits
// in the `heavy` line, up to an hour, so nothing holds the store's lock meanwhile.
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
  openSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  acquireLock,
  createTimer,
  gitRoot,
  INSTALL_INPUTS,
  isAlive,
  PACKAGE_INPUTS,
  readStamp,
  removeBuildsBefore,
} from "./fork-build-lib.mjs";
import { heavy, waitForTurn } from "./fork-heavy.mjs";
import { SCRIPTS_FILE, typecheckScripts } from "./fork-typecheck-program.mjs";
import { isMainModule } from "./is-main-module.mjs";

const INSTALL_STAMP = "node_modules/.fork-install-stamp";
const PACKAGES_STAMP = "node_modules/.fork-packages-stamp";
// What fork-prepare.mjs needs to go on from an install.
const INSTALLED_WITH = "node_modules/.fork-install-patches.json";
// Tools write these in place, so a worktree starts without them.
const TOOL_CACHES = [".cache", ".vite", ".vite-temp", ".vitest"];
const KEEP = { modules: 2, outputs: 6 };
const TYPECHECK_STATE = ".dev/typecheck";
const STORE = path.join(os.homedir(), ".paseo-fork-build", "worktree-store");
// The newest upstream commit fork main has. Not upstream/main: until the next sync that one can be
// hundreds of commits ahead, and merging a branch cut from it would bring them all into main.
const SYNCED = "synced upstream";
// Agents start at most two worktrees at once, and nearly always from upstream.
const SPARES = [
  { base: SYNCED, name: "upstream-main" },
  { base: SYNCED, name: "upstream-main-2" },
  { base: "origin/main", name: "origin-main" },
];
// Git's own limit is 6,700. Above it, the first commit in each worktree starts a clean-up of the
// whole repository, waits seconds for its first part, and the rest then runs beside the agent.
const MAX_LOOSE_OBJECTS = 3000;
// Marks a spare whose install and build outputs are complete.
const SPARE_READY = ".dev/spare-ready";
const UNIT = path.join(os.homedir(), ".config/systemd/user/paseo-fork-spares");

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

/** The commit a base stands for now. */
const commitOf = (root, base) =>
  base === SYNCED
    ? git(root, "merge-base", "origin/main", "upstream/main")
    : git(root, "rev-parse", `${base}^{commit}`);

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

/** Links node_modules folders into another place. Top-level dotfiles are rewritten in place: copies. */
export function linkModules(from, to, dirs) {
  copyTree(from, to, dirs, { link: true });
  for (const dir of dirs) {
    for (const entry of readdirSync(path.join(from, dir), { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.startsWith(".")) continue;
      const target = path.join(to, dir, entry.name);
      rmSync(target);
      run("cp", ["--preserve=timestamps", path.join(from, dir, entry.name), target]);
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
    // Everything here becomes read-only, and a linked file with it in `source`.
    if (link) linkModules(source, partial, dirs);
    else copyTree(source, partial, dirs);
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

function withLock(lock, work) {
  const release = acquireLock(lock, log);
  try {
    return work();
  } finally {
    release();
  }
}

/** Only for copies, never for something that waits: every `add` needs this lock. */
const withStore = (work) => withLock(path.join(STORE, "lock"), work);

/** Runs `work` while no fork-prepare can change `checkout`. */
function whilePrepareWaits(checkout, work) {
  const gitDir = path.resolve(checkout, git(checkout, "rev-parse", "--git-dir"));
  return withLock(path.join(gitDir, "fork-prepare.lock"), work);
}

/**
 * Copies the typecheck state of the checkout whose commit is closest, so the first typecheck only
 * looks at what differs. fork-typecheck compares contents, so an old state costs time, not errors.
 * A state that other versions of the scripts wrote would be thrown away.
 */
export function copyTypecheckState(root, worktree) {
  const stateDirs = (checkout) =>
    git(checkout, "ls-files", "--others", "--ignored", "--exclude-standard", "--directory")
      .split("\n")
      .filter((dir) => dir.endsWith("/.dev/"))
      .map((dir) => path.join(dir, "typecheck"))
      .filter((dir) => existsSync(path.join(checkout, dir, "state.json")));
  // The lock of a check that was killed stays behind.
  const busy = (checkout) => {
    const holder = Number(readStamp(path.join(checkout, TYPECHECK_STATE, "lock")));
    return holder > 0 && isAlive(holder);
  };
  const ownScripts = path.join(worktree, "scripts");
  const hasOwn = existsSync(path.join(ownScripts, "fork-typecheck.mjs"));
  const wanted = typecheckScripts(hasOwn ? ownScripts : import.meta.dirname);
  const fits = (checkout) => readStamp(path.join(checkout, SCRIPTS_FILE)) === wanted;
  const closest = checkouts(root)
    .filter((checkout) => checkout !== worktree && existsSync(checkout))
    .filter((checkout) => fits(checkout) && !busy(checkout))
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
  for (const dir of closest.dirs)
    rmSync(path.join(worktree, dir), { recursive: true, force: true });
  copyTree(closest.checkout, worktree, closest.dirs);
  if (busy(closest.checkout)) {
    // A check started there while we copied.
    for (const dir of closest.dirs) rmSync(path.join(worktree, dir), { recursive: true });
    return `${closest.checkout} was busy: the first typecheck is a full one`;
  }
  mkdirSync(path.join(worktree, TYPECHECK_STATE), { recursive: true });
  writeFileSync(path.join(worktree, SCRIPTS_FILE), wanted);
  return `from ${path.basename(closest.checkout)}`;
}

const sparesOf = (main) =>
  SPARES.map(({ base, name }) => ({
    base,
    dir: path.join(path.dirname(main), `.paseo-spare-${name}`),
  }));
// A worktree cut from upstream lacks the fork's scripts: always use this checkout's.
const PREPARE = path.join(import.meta.dirname, "fork-prepare.mjs");
const TYPECHECK = path.join(import.meta.dirname, "fork-typecheck.mjs");
const keysOf = (worktree) =>
  parseKeys(run(process.execPath, [PREPARE, "--keys"], { cwd: worktree }));
const isInstalled = (worktree, keys) =>
  readStamp(path.join(worktree, INSTALL_STAMP)) === keys.install;
const isPrepared = (worktree, keys) =>
  isInstalled(worktree, keys) && readStamp(path.join(worktree, PACKAGES_STAMP)) === keys.packages;

/** Runs one of the fork's scripts in a checkout at the lowest priority, without waiting for it. */
function runLater(script, args, cwd, output = "ignore") {
  const command = ["-n", "19", process.execPath, script, ...args];
  // It outlives this script: it is its own owner, and a `heavy` turn of this one is not its turn.
  const { FORK_OWNER_PID: _owner, HEAVY_HELD: _turn, ...env } = process.env;
  spawn("nice", command, { cwd, env, detached: true, stdio: ["ignore", output, output] }).unref();
}

/** The spare with the least to do for `base`, taken so that a second `add` cannot take it too. */
function takeSpare(root, main, base) {
  const isBehind = ({ dir }) => git(dir, "rev-parse", "HEAD") !== commitOf(root, base);
  const cost = (spare) => (spare.base === base ? 0 : 2) + (isBehind(spare) ? 1 : 0);
  const ready = sparesOf(main).filter(({ dir }) => existsSync(path.join(dir, SPARE_READY)));
  for (const spare of ready.toSorted((a, b) => cost(a) - cost(b))) {
    try {
      unlinkSync(path.join(spare.dir, SPARE_READY));
      return spare.dir;
    } catch {
      // Another `add` was faster.
    }
  }
  return null;
}

/** Whether an install or a build can be needed after a finished checkout moved on from `commit`. */
function changedInputs(worktree, commit) {
  const inputs = [...INSTALL_INPUTS, ...PACKAGE_INPUTS];
  return git(worktree, "diff", "--name-only", commit, "HEAD", "--", ...inputs) !== "";
}

function add(root, { slug, branch, base = SYNCED, refill }) {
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
  const start = isNew ? commitOf(root, base) : null;

  const spare = takeSpare(root, main, base);
  let isChanged = true;
  if (spare) {
    timer.run("take the spare", () => {
      const commit = git(spare, "rev-parse", "HEAD");
      git(root, "worktree", "move", spare, worktree);
      git(worktree, "switch", "-q", ...(isNew ? ["--no-track", "-c", branch, start] : [branch]));
      isChanged = changedInputs(worktree, commit);
    });
  } else {
    timer.run("git worktree add", () => {
      const target = isNew ? ["--no-track", "-b", branch, worktree, start] : [worktree, branch];
      git(root, "worktree", "add", "-q", ...target);
    });
  }
  if (isChanged) prepareCheckout(root, worktree, timer, { canBuildLater: true });
  installQuickHook(worktree);
  process.stderr.write(`${timer.table()}\n`);
  console.log(worktree);
  if (refill) runLater(import.meta.filename, ["spare"], main);
}

/**
 * Makes the spares that are missing and brings the others up to their base. With `lockfile` only
 * those that lack its install: `add` gets everything else ready in no time or in the background.
 */
function makeSpares(root, { lockfile }) {
  const spares = sparesOf(checkouts(root)[0]);
  mkdirSync(STORE, { recursive: true });
  const release = acquireLock(path.join(STORE, "spares.lock"), log);
  const isBehind = ({ base, dir }) =>
    lockfile
      ? git(dir, "diff", "--name-only", "HEAD", commitOf(root, base), "--", ...INSTALL_INPUTS) !==
        ""
      : git(dir, "rev-parse", "HEAD") !== commitOf(root, base);
  const isOld = (spare) => !existsSync(path.join(spare.dir, SPARE_READY)) || isBehind(spare);
  // The first check in a worktree could not use what other versions of the scripts saved.
  const scripts = typecheckScripts(import.meta.dirname);
  for (const { dir } of spares) {
    if (readStamp(path.join(dir, SCRIPTS_FILE)) !== scripts) {
      rmSync(path.join(dir, SPARE_READY), { force: true });
    }
  }
  // A base can move, and an `add` can take a spare, while this runs.
  for (let next = spares.find(isOld); next; next = spares.find(isOld)) refresh(root, next);
  cleanUpObjects(root);
  release();
}

/** Packs what commits and test merges left behind, by git's own rules, while no agent waits. */
function cleanUpObjects(root) {
  const loose = Number.parseInt(git(root, "count-objects"), 10);
  if (loose <= MAX_LOOSE_OBJECTS) return;
  const { status } = spawnSync("git", ["-C", root, "gc", "--quiet"], { stdio: ["ignore", 2, 2] });
  log(`git gc of ${loose} loose objects ${status === 0 ? "done" : `failed (${status})`}`);
}

function refresh(root, { base, dir }) {
  const timer = createTimer(log);
  const commit = commitOf(root, base);
  if (!existsSync(dir)) git(root, "worktree", "add", "-q", "--detach", dir, commit);
  rmSync(path.join(dir, SPARE_READY), { force: true });
  git(dir, "switch", "-q", "--detach", commit);
  prepareCheckout(root, dir, timer, { canBuildLater: false });
  // The first check in the new worktree then only looks at what its own change touches.
  // A base with type errors still makes a good spare: the state holds them.
  const typecheck = (command, ...args) =>
    spawnSync(command, args, { cwd: dir, stdio: ["ignore", 2, 2] }).status === 0;
  timer.run("typecheck", () => {
    if (typecheck(process.execPath, TYPECHECK, "--light")) return;
    const [command, args] = heavy(process.execPath, [TYPECHECK]);
    typecheck(command, ...args);
  });
  // Git hashes every file of a fresh checkout once; let it write down the result now.
  git(dir, "status", "--porcelain");
  writeFileSync(path.join(dir, SPARE_READY), "");
  process.stderr.write(`${timer.table()}\n`);
}

const systemctl = (...args) => run("systemctl", ["--user", ...args]);

function installUnit(root) {
  const main = checkouts(root)[0];
  const header = `# Written by scripts/fork-worktree.mjs ("uninstall" removes it).`;
  // The synced commit moves only when fork main does.
  const refs = [...new Set(SPARES.map(({ base }) => (base === SYNCED ? "origin/main" : base)))];
  mkdirSync(path.dirname(UNIT), { recursive: true });
  // No time limit: an install can wait in the `heavy` line for long.
  writeFileSync(
    `${UNIT}.service`,
    `${header}
[Unit]
Description=Paseo fork: install a new lockfile in the spare worktrees

[Service]
Type=oneshot
TimeoutStartSec=infinity
Nice=19
Environment=SHELL=/bin/bash
WorkingDirectory=${main}
ExecStart=/bin/bash -lc 'exec mise exec -- node scripts/fork-worktree.mjs spare --lockfile'
StandardOutput=append:%h/.paseo-fork-build/spares.log
StandardError=append:%h/.paseo-fork-build/spares.log
`,
  );
  writeFileSync(
    `${UNIT}.path`,
    `${header}
[Unit]
Description=Paseo fork: a base of the spare worktrees moved

[Path]
${refs.map((ref) => `PathChanged=${path.join(main, ".git/refs/remotes", ref)}`).join("\n")}

[Install]
WantedBy=default.target
`,
  );
  systemctl("daemon-reload");
  systemctl("enable", "--now", `${path.basename(UNIT)}.path`);
  log(`installed for ${main}; log: ~/.paseo-fork-build/spares.log`);
}

function uninstallUnit() {
  systemctl("disable", "--now", `${path.basename(UNIT)}.path`);
  for (const kind of ["service", "path"]) rmSync(`${UNIT}.${kind}`, { force: true });
  systemctl("daemon-reload");
  log("removed");
}

const storeEntries = (keys) => ({
  modules: path.join(STORE, "modules", keys.install),
  outputs: path.join(STORE, "outputs", keys.packages),
});

/** Stores what `source` has of `keys` and the store lacks. */
function addMissing(source, keys, { link }) {
  const { modules, outputs } = storeEntries(keys);
  const has = (stamp, key) => readStamp(path.join(source, stamp)) === key;
  if (!existsSync(modules) && has(INSTALL_STAMP, keys.install)) {
    storeModules(modules, source, { link });
  }
  if (!existsSync(outputs) && has(PACKAGES_STAMP, keys.packages)) storeOutputs(outputs, source);
}

/** Gives a checkout what the store, or else the main checkout, has of its install and builds. */
function takeFromStore(root, worktree, keys, timer) {
  const main = checkouts(root)[0];
  const { modules, outputs } = storeEntries(keys);
  mkdirSync(STORE, { recursive: true });
  const mainHasMore =
    (!existsSync(modules) && readStamp(path.join(main, INSTALL_STAMP)) === keys.install) ||
    (!existsSync(outputs) && readStamp(path.join(main, PACKAGES_STAMP)) === keys.packages);
  if (mainHasMore) {
    // The main checkout's lock first: a fork-prepare there can hold it for minutes.
    timer.run("store what the main checkout has (once per lockfile or build)", () =>
      whilePrepareWaits(main, () => withStore(() => addMissing(main, keys, { link: false }))),
    );
  }
  withStore(() => {
    const isMissing = !existsSync(path.join(worktree, "node_modules"));
    // Another lockfile's install, for fork-prepare to go on from. Its stamp says so.
    const install = existsSync(modules) ? modules : isMissing && newestIn(path.dirname(modules));
    if (install && readStamp(path.join(worktree, INSTALL_STAMP)) !== keys.install) {
      timer.run("link node_modules", () => placeModules(install, worktree));
    }
    const built = readStamp(path.join(worktree, PACKAGES_STAMP));
    // An older build, until this one's is there. Its stamp says so.
    const from = existsSync(outputs) ? outputs : built === "" && newestIn(path.dirname(outputs));
    if (from && built !== keys.packages && existsSync(path.join(worktree, "node_modules"))) {
      timer.run("copy built packages", () => {
        // The stamp last: a copy that is stopped halfway does not count as built.
        rmSync(path.join(worktree, PACKAGES_STAMP), { force: true });
        run("cp", ["-af", "--reflink=auto", path.join(from, "packages"), worktree]);
        copyTree(from, worktree, [PACKAGES_STAMP]);
      });
    }
    if (existsSync(modules)) touchAndPrune(modules, KEEP.modules);
    if (existsSync(outputs)) touchAndPrune(outputs, KEEP.outputs);
  });
}

/**
 * Gives a checkout the install of a store entry. The links are made beside it and moved in with the
 * root folder last: that one has the stamp, and `cp` can write a stamp before most packages.
 */
function placeModules(entry, worktree) {
  const partial = path.join(worktree, ".dev/node_modules-partial");
  rmSync(partial, { recursive: true, force: true });
  const dirs = moduleDirsOf(entry);
  linkModules(entry, partial, dirs);
  for (const stamp of [INSTALL_STAMP, INSTALLED_WITH]) {
    rmSync(path.join(worktree, stamp), { force: true });
  }
  for (const dir of moduleDirs(worktree)) {
    rmSync(path.join(worktree, dir), { recursive: true, force: true });
  }
  for (const dir of dirs.toSorted((a, b) => b.length - a.length)) {
    // The last install can be of a base with another set of packages.
    mkdirSync(path.dirname(path.join(worktree, dir)), { recursive: true });
    renameSync(path.join(partial, dir), path.join(worktree, dir));
  }
  rmSync(partial, { recursive: true });
}

/** The entry of a store folder that was used last. */
function newestIn(folder) {
  if (!existsSync(folder)) return null;
  const entries = readdirSync(folder)
    .filter((name) => !name.includes(".partial-"))
    .map((name) => path.join(folder, name));
  return entries.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0] ?? null;
}

/**
 * Installs and builds the checkout in the `heavy` line. While it waited there, another worktree may
 * have stored the same. Only a checkout nobody edits yet may store its result.
 */
function installAndBuild(root, { store, "install-only": installOnly }) {
  process.env.FORK_OWNER_PID ??= String(process.pid);
  waitForTurn();
  const timer = createTimer(log);
  const keys = keysOf(root);
  takeFromStore(root, root, keys, timer);
  if (installOnly ? isInstalled(root, keys) : isPrepared(root, keys)) return;
  const args = [PREPARE, "--update", ...(installOnly ? ["--install-only"] : [])];
  run(process.execPath, args, { cwd: root, stdio: ["ignore", 2, 2] });
  if (store) withStore(() => addMissing(root, keys, { link: true }));
}

/**
 * What `add` leaves running. Until the build is done, tests read the older one. When it fails that
 * older one goes, so that no test passes on it for good.
 */
function buildInBackground(root) {
  const stamp = path.join(root, PACKAGES_STAMP);
  const before = readStamp(stamp);
  const { status, signal } = spawnSync(process.execPath, [import.meta.filename, "fill"], {
    cwd: root,
    stdio: "inherit",
  });
  if (status === 0) return log("the packages are built");
  whilePrepareWaits(root, () => {
    const now = readStamp(stamp);
    // An empty stamp has the time the build started. Any other new one is a build that somebody
    // else finished since.
    if (now === "" && existsSync(stamp)) removeBuildsBefore(root, statSync(stamp).mtimeMs);
    else if (now === before) removeBuildsBefore(root, Infinity);
  });
  throw new Error(
    `the build failed (${signal ?? `exit ${status}`}), and the older one is removed. ` +
      `To build again: node ${PREPARE}`,
  );
}

/** Gives a checkout its install, built packages and typecheck state. */
function prepareCheckout(root, worktree, timer, { canBuildLater }) {
  const keys = timer.run("hash install and package inputs", () => keysOf(worktree));
  if (!isPrepared(worktree, keys)) takeFromStore(root, worktree, keys, timer);
  const fill = (name, args) =>
    timer.run(`${name} (nothing in the store matches)`, () =>
      run(process.execPath, [import.meta.filename, "fill", "--store", ...args], {
        cwd: worktree,
        env: { ...process.env, FORK_OWNER_PID: String(process.pid) },
        stdio: ["ignore", 2, 2],
      }),
    );
  if (canBuildLater && !isInstalled(worktree, keys)) fill("install", ["--install-only"]);
  if (!isPrepared(worktree, keys)) {
    if (canBuildLater) {
      // Type checks, lint and commits read the sources. Tests of a package that uses another one
      // read its build: the old one until then, so only a test of what is new there has to wait.
      const output = path.join(worktree, ".dev/package-build.log");
      mkdirSync(path.dirname(output), { recursive: true });
      runLater(import.meta.filename, ["build"], worktree, openSync(output, "w"));
      log(`building the packages in the background, log: ${output}`);
      log(`to wait for it: node ${PREPARE}`);
    } else {
      fill("install and build", []);
    }
  }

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
  writeFileSync(
    path.join(worktree, "lefthook-local.yml"),
    jobs.replace(/scripts\/(fork-[\w-]+\.mjs)/g, (_, name) =>
      JSON.stringify(path.join(import.meta.dirname, name)),
    ),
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
    options: {
      "no-refill": { type: "boolean", default: false },
      store: { type: "boolean", default: false },
      lockfile: { type: "boolean", default: false },
      "install-only": { type: "boolean", default: false },
    },
  });
  const [action, slug, branch, base] = positionals;
  const root = gitRoot();
  try {
    if (action === "add" && slug && branch) {
      add(root, { slug, branch, base, refill: !values["no-refill"] });
    } else if (action === "remove" && slug) remove(root, slug);
    else if (action === "spare") makeSpares(root, values);
    else if (action === "install") installUnit(root);
    else if (action === "uninstall") uninstallUnit();
    else if (action === "fill") installAndBuild(root, values);
    else if (action === "build") buildInBackground(root);
    else {
      throw new Error(
        "Usage: fork-worktree.mjs add <slug> <branch> [<base>] | remove <slug> | " +
          "spare [--lockfile] | install | uninstall",
      );
    }
  } catch (error) {
    log(error.message);
    process.exit(1);
  }
}
