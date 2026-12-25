#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// `npm run typecheck`: every workspace's typecheck, doing only the work a change needs.
//
//   node scripts/fork-typecheck.mjs          check what changed since the last passing check
//   node scripts/fork-typecheck.mjs --force  forget the saved state and check everything
//   node scripts/fork-typecheck.mjs --light  never start a big check: name the packages that need
//                                            one and fail, so GitHub's check has to answer for them
//   node scripts/fork-typecheck.mjs --bail   stop soon after the first error (the commit hook)
//
// On GitHub Actions it runs `npm run typecheck:full`, the plain per-workspace commands, so GitHub's
// answer never depends on the code below. (Agents' shells set CI too, so CI alone does not tell.)
//
// How it stays correct while skipping work:
// - A package is skipped only when the content of everything its last passing check read is
//   unchanged: its own files, files it reads elsewhere in the repo, generated files, the lockfile
//   and patches, and the declarations of the packages it depends on.
// - Otherwise fork-typecheck-program.mjs checks the files the change can reach.
// - Dependents read a package's fresh declarations instead of dist/. A type change in
//   packages/protocol therefore reaches packages/app without a build. A change that leaves the
//   declarations alone stops there.
//
// Memory: packages run one at a time, and a big package's first check, the only big job left, waits
// its turn in `heavy` (the Omen's one-at-a-time queue for big jobs).
//
// State is in <package>/.dev/typecheck (git-ignored, no absolute paths, so scripts/fork-worktree.mjs
// can copy it to a new worktree). Deleting it is always safe.
import { execFile, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setImmediate } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { parseArgs, promisify } from "node:util";
import { stopAfterEdit } from "./fork-after-edit.mjs";
import { acquireLock, gitRoot, readStamp } from "./fork-build-lib.mjs";
import { installInputs } from "./fork-typecheck-installs.mjs";
import {
  contentId,
  readAhead,
  SCRIPTS_FILE,
  TypeProgram,
  typecheckScripts,
  writeJson,
} from "./fork-typecheck-program.mjs";
import { isMainModule } from "./is-main-module.mjs";

const STATE_DIR = ".dev/typecheck";
// Inputs of every package.
const SHARED_SETTINGS = ["scripts/postinstall-patches.mjs", "tsconfig.base.json", "tsconfig.json"];
const SHARED_INPUTS = ["package-lock.json", "patches/", ...SHARED_SETTINGS];
// Two checkers beat the default four on a busy 12-core machine (36 s against 45 s for a cold app
// check) and use 1.2 GB less, because each checker holds its own copy of the types.
const CHECKERS = "2";
// Go's memory cleanup is a third of a small run, which ends long before it needs the memory back.
const NO_CLEANUP = { GOGC: "off", GOMEMLIMIT: "2GiB" };
// Packages whose first check passes 2 GB.
const BIG = new Set(["packages/app", "packages/server"]);

// Code generators whose result depends only on what one file imports and on the package's scripts.
const GENERATOR_ENTRIES = {
  "node scripts/generate-validation-aot.mjs": "src/validation/ws-outbound-envelope.ts",
};
const GENERATOR_LOADER = path.join(import.meta.dirname, "fork-typecheck-generate.mjs");

/**
 * What decides whether an `npm install` in another folder has anything to do; undefined for other
 * commands. A command that is neither this nor a generator runs whenever its package is checked.
 */
function installFiles(pkg, command) {
  const folder = /^npm --prefix (\S+) install\b/.exec(command)?.[1];
  return ["package.json", "package-lock.json", "node_modules/.package-lock.json"]
    .filter(() => folder)
    .map((name) => path.posix.join(pkg.dir, folder, name));
}

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const programDir = (pkg, config) => `${pkg.dir}/${STATE_DIR}/${path.basename(config, ".json")}`;

/**
 * The typecheck of one package as steps: `{ config }` for a tsgo run, `{ command }` for anything
 * else (code generation, installing an example's packages). Read from the package's own scripts,
 * so a change there needs no change here.
 */
export function typecheckSteps(scripts, name = "typecheck") {
  const steps = [];
  for (const script of [`pre${name}`, name]) {
    for (const command of (scripts[script] ?? "").split("&&").map((part) => part.trim())) {
      if (command === "") continue;
      const nested = /^npm run (\S+)$/.exec(command);
      const [tool, ...args] = command.split(/\s+/);
      if (nested) {
        steps.push(...typecheckSteps(scripts, nested[1]));
      } else if (tool === "tsgo" && args.includes("--noEmit")) {
        const project = args.indexOf("-p");
        steps.push({ config: project === -1 ? "tsconfig.json" : args[project + 1] });
      } else {
        steps.push({ command });
      }
    }
  }
  return steps;
}

/** `{ specifier: declaration file }` for a package's exports, relative to the package. */
export function exportedTypes(manifest) {
  const entries = manifest.exports ?? { ".": { types: manifest.types } };
  const types = {};
  for (const [subpath, target] of Object.entries(entries)) {
    if (typeof target?.types === "string") {
      types[path.posix.join(manifest.name, subpath)] = target.types;
    }
  }
  return types;
}

/** The workspaces with a typecheck script, dependencies first. */
export function loadPackages(root) {
  const all = readJson(path.join(root, "package.json")).workspaces.map((dir) => {
    const manifest = readJson(path.join(root, dir, "package.json"));
    return { dir, manifest, steps: typecheckSteps(manifest.scripts ?? {}) };
  });
  const byName = new Map(
    all.filter((pkg) => pkg.steps.length > 0).map((pkg) => [pkg.manifest.name, pkg]),
  );
  const ordered = [];
  const visit = (pkg) => {
    if (pkg.deps) return;
    pkg.deps = new Set();
    const { dependencies, devDependencies, peerDependencies } = pkg.manifest;
    for (const name of Object.keys({ ...dependencies, ...devDependencies, ...peerDependencies })) {
      const dep = byName.get(name);
      if (!dep || dep === pkg) continue;
      visit(dep);
      dep.isDependency = true;
      for (const reached of [dep, ...dep.deps]) pkg.deps.add(reached);
    }
    ordered.push(pkg);
  };
  for (const pkg of byName.values()) visit(pkg);
  return ordered;
}

const execFileAsync = promisify(execFile);

/** Path to content id for every file git sees: tracked, edited or new, and not ignored. */
export async function visibleFiles(root) {
  const list = async (...args) => {
    const { stdout } = await execFileAsync("git", ["ls-files", "-z", ...args], {
      cwd: root,
      maxBuffer: 256 * 1024 * 1024,
    });
    return stdout.split("\0").filter(Boolean);
  };
  // Three at once: `-m -o` in one takes git longer than both alone.
  const [tracked, edited, untracked] = await Promise.all([
    list("-s"),
    list("-m"),
    list("-o", "--exclude-standard"),
  ]);
  const files = new Map();
  for (const line of tracked) {
    // `<mode> <id> <stage>\t<path>`: without the stage, `git add` does not change the id.
    const tab = line.indexOf("\t");
    files.set(line.slice(tab + 1), line.slice(7, tab - 2));
  }
  for (const file of [...edited, ...untracked]) {
    const id = contentId(path.join(root, file));
    if (id === null) files.delete(file);
    else files.set(file, id);
  }
  // In git's order, which a new file has once it is added.
  if (untracked.length > 0) return new Map([...files].sort(([a], [b]) => (a < b ? -1 : 1)));
  return files;
}

/** Reads the saved programs, the biggest first, for as long as git takes to list the files. */
async function readStatesUntil(listing, root, packages) {
  let isListed = false;
  const stop = () => (isListed = true);
  listing.then(stop, stop);
  const states = packages
    .flatMap((pkg) => pkg.steps.map(({ config }) => config && programDir(pkg, config)))
    .filter(Boolean)
    .map((dir) => path.join(root, dir, "program.json"))
    .map((file) => ({ file, size: statSync(file, { throwIfNoEntry: false })?.size ?? 0 }))
    .filter(({ size }) => size > 0)
    .sort((a, b) => b.size - a.size);
  for (const { file } of states) {
    await setImmediate();
    if (isListed) return;
    readAhead(file);
  }
}

/**
 * What decides whether a check must run again besides the package's own files: `prefixes`, the
 * folders it read or globs elsewhere in the repo (a new file there can join the program), and
 * `files`, the generated files git does not list. node_modules is covered by the lockfile,
 * declarations of other packages by their own id.
 */
export function outsideInputs({ programFiles, includes, packageDir, isVisible }) {
  const prefixes = new Set();
  const files = new Set();
  for (const glob of includes) {
    const folder = path.posix.join(packageDir, glob.replace(/[^/]*[*?].*$/, ""));
    if (!`${folder}/`.startsWith(`${packageDir}/`)) prefixes.add(folder);
  }
  for (const file of programFiles) {
    if (
      file.startsWith("../") ||
      file.includes("node_modules/") ||
      file.includes(`${STATE_DIR}/`)
    ) {
      continue;
    }
    if (!isVisible(file)) files.add(file);
    else if (!file.startsWith(`${packageDir}/`)) prefixes.add(`${path.posix.dirname(file)}/`);
  }
  return { prefixes: [...prefixes].sort(), files: [...files].sort() };
}

class Checker {
  constructor(root, files, packages, { force, light, bail, started }) {
    this.root = root;
    this.started = started;
    this.packages = packages;
    this.force = force;
    this.light = light;
    this.bail = bail;
    this.files = files;
    this.installs = installInputs(files);
    /** The same files by folder: `packages/app/`, `docs/`, or the name of a file in the root. */
    this.folders = new Map();
    for (const [file, id] of files) {
      const depth = file.startsWith("packages/") ? "packages/".length : 0;
      const folder = file.slice(0, file.indexOf("/", depth) + 1) || file;
      const list = this.folders.get(folder);
      if (list) list.push([file, id]);
      else this.folders.set(folder, [[file, id]]);
    }
    this.folderIds = new Map();
    this.fileNames = createHash("sha1")
      .update([...this.files.keys()].join("\0"))
      .digest("hex");
    this.bin = path.join(root, "node_modules/.bin");
    // The compiler itself: the script in .bin only finds it, and takes a Node start to do so.
    // A branch cut from upstream may still have the preview.
    const platform = `${process.platform}-${process.arch}`;
    this.tsgo = [
      path.join(root, `node_modules/@typescript/typescript-${platform}/lib/tsc`),
      path.join(root, `node_modules/@typescript/native-preview-${platform}/lib/tsgo`),
      path.join(this.bin, "tsgo"),
    ].find(existsSync);
    // A worktree of a branch without this script is checked with another checkout's.
    this.scriptId = typecheckScripts(import.meta.dirname);
  }

  statePath(pkg, ...rest) {
    return path.join(this.root, pkg.dir, STATE_DIR, ...rest);
  }

  /** One id for a file, or for everything in a folder, whose name ends with a slash. */
  idOf(input) {
    if (!input.endsWith("/")) return this.files.get(input);
    let id = this.folderIds.get(input);
    if (id === undefined) {
      const inside = [...this.folders]
        .filter(([folder]) => folder.startsWith(input) || input.startsWith(folder))
        .flatMap(([, files]) => files.filter(([file]) => file.startsWith(input)));
      id = createHash("sha1").update(inside.flat().join("\0")).digest("hex");
      this.folderIds.set(input, id);
    }
    return id;
  }

  /** Everything the package's last check read, as one hash. */
  inputKey(pkg, { prefixes, files }) {
    const hash = createHash("sha256").update(this.scriptId);
    for (const input of [...SHARED_INPUTS, `${pkg.dir}/`, ...prefixes]) {
      hash.update(`${input}\0${this.idOf(input)}\0`);
    }
    for (const file of files) hash.update(`${file}\0${contentId(path.join(this.root, file))}\0`);
    for (const dep of pkg.deps) {
      hash.update(`${dep.dir}\0${dep.typesId}\0${JSON.stringify(dep.typePaths)}\0`);
    }
    return hash.digest("hex");
  }

  /** What a command read and wrote, as one hash. */
  commandKey(pkg, files) {
    const hash = createHash("sha256");
    for (const input of [...SHARED_INPUTS, `${pkg.dir}/scripts/`, `${pkg.dir}/package.json`]) {
      hash.update(`${input}\0${this.idOf(input)}\0`);
    }
    for (const file of files) {
      hash.update(`${file}\0${this.files.get(file) ?? contentId(path.join(this.root, file))}\0`);
    }
    return hash.digest("hex");
  }

  /** One config of a package. Imports of other workspaces go to their fresh declarations. */
  typeProgram(pkg, config) {
    const otherPaths = {};
    // A second config of a package reads the declarations its first one wrote.
    for (const dep of [...pkg.deps, ...(pkg.typePaths ? [pkg] : [])]) {
      for (const [specifier, file] of Object.entries(dep.typePaths)) otherPaths[specifier] = [file];
    }
    const settings = createHash("sha1").update(this.scriptId);
    for (const input of SHARED_SETTINGS) settings.update(`${input}\0${this.idOf(input)}\0`);
    for (const [file, id] of this.folders.get(`${pkg.dir}/`) ?? this.files) {
      if (path.posix.dirname(file) !== pkg.dir) continue;
      if (/^tsconfig.*\.json$/.test(path.basename(file))) settings.update(`${file}\0${id}\0`);
    }
    // What decides how imports are found. Dependencies are in the lockfile.
    const deciding = ["name", "type", "main", "types", "exports", "imports"];
    settings.update(JSON.stringify(deciding.map((field) => pkg.manifest[field])));
    return new TypeProgram({
      root: this.root,
      packageDir: pkg.dir,
      config,
      stateDir: programDir(pkg, config),
      otherPaths,
      installs: this.installs,
      started: this.started,
      bail: this.bail,
      otherTypesId: [...pkg.deps].map((dep) => dep.typesId).join(),
      configKey: settings.digest("hex"),
      idOf: (file) => this.files.get(file) ?? contentId(path.join(this.root, file)),
      runTsgo: (args, options) => this.runTsgo(pkg, args, options),
      libDir: path.dirname(this.tsgo),
      showTsgoConfig: (file) => {
        const shown = spawnSync(this.tsgo, ["-p", file, "--showConfig"], {
          encoding: "utf8",
          maxBuffer: 64 * 1024 * 1024,
        });
        if (shown.status !== 0) throw new Error(`${file}: ${shown.stdout}${shown.stderr}`);
        return shown.stdout;
      },
    });
  }

  /** Runs a command in the package. */
  run(pkg, command, args, { shell = false, env = {} } = {}) {
    return new Promise((resolve, reject) => {
      const child = spawn(command, args, {
        cwd: path.join(this.root, pkg.dir),
        env: {
          ...process.env,
          PATH: `${this.bin}${path.delimiter}${process.env.PATH}`,
          ...env,
        },
        stdio: ["ignore", "pipe", "pipe"],
        shell,
      });
      let output = "";
      const collect = (chunk) => (output += chunk);
      child.stdout.on("data", collect);
      child.stderr.on("data", collect);
      child.on("error", reject);
      child.on("close", (code) => resolve({ ok: code === 0, output }));
    });
  }

  /** One tsgo run. A big package's first check goes through `heavy`, where that exists. */
  runTsgo(pkg, args, { isWhole = false, isSmall = false }) {
    const command = [this.tsgo, ...args, "--checkers", CHECKERS];
    if (!isWhole || !BIG.has(pkg.dir)) {
      return this.run(pkg, command[0], command.slice(1), { env: isSmall ? NO_CLEANUP : {} });
    }
    if (this.light) {
      return {
        ok: false,
        output: "NOT CHECKED: too big for --light; GitHub's check has to answer.",
      };
    }
    const hasHeavy = spawnSync("sh", ["-c", "command -v heavy"]).status === 0;
    if (!hasHeavy || process.env.HEAVY_HELD === "1") {
      return this.run(pkg, command[0], command.slice(1));
    }
    console.log(`${pkg.dir}: first check, up to 5 GB; waiting for a turn in \`heavy\``);
    return this.run(pkg, "heavy", command);
  }

  /** Where each export of the package has its fresh declaration. */
  typePaths(pkg, { stateDir, state }) {
    if (!state) return {};
    return Object.fromEntries(
      Object.entries(exportedTypes(pkg.manifest)).map(([specifier, file]) => {
        const inside = path.posix.relative(state.config.outDir, path.posix.join(pkg.dir, file));
        return [specifier, path.posix.join(stateDir, "types", pkg.dir, "src", inside)];
      }),
    );
  }

  async check(pkg) {
    const started = Date.now();
    const stateFile = this.statePath(pkg, "state.json");
    if (this.force) rmSync(this.statePath(pkg), { recursive: true, force: true });
    const saved = existsSync(stateFile) ? readJson(stateFile) : null;
    if (saved?.key && saved.key === this.inputKey(pkg, saved)) {
      pkg.typesId = saved.typesId;
      pkg.typePaths = saved.typePaths;
      return { pkg, ok: true, skipped: true };
    }

    // No key until this check passes: a run that dies halfway must not look like a passed one.
    mkdirSync(this.statePath(pkg), { recursive: true });
    writeJson(stateFile, { ...saved, key: null });

    const { ok, output, state, hasEdits } = await this.runSteps(pkg, saved);
    if (ok && !hasEdits) state.key = this.inputKey(pkg, state);
    writeJson(stateFile, state);
    return { pkg, ok, output, seconds: (Date.now() - started) / 1000 };
  }

  /**
   * A step that is not tsgo; `files` in the result are what decides whether it runs next time.
   * While a generator runs, `next`, the config after it, already checks the files it does not write.
   */
  async runCommand(pkg, { command, next, saved }) {
    const last = saved?.commands?.[command];
    if (last && last.key === this.commandKey(pkg, last.files)) {
      return { ok: true, output: "", files: last.files };
    }
    const isGenerator = Object.hasOwn(GENERATOR_ENTRIES, command);
    const program = isGenerator && last && next ? this.typeProgram(pkg, next) : null;
    const isKnown = (file) => existsSync(path.join(this.root, file));
    const checkRest =
      program?.state && saved.files.every(isKnown) ? program.checkWithout(saved.files) : null;
    const [result] = await Promise.all([
      isGenerator ? this.generate(pkg, command) : this.run(pkg, command, [], { shell: true }),
      checkRest?.(this.fileNames),
    ]);
    if (!result.ok) return result;
    // It worked: its chatter is not an error report.
    return { ok: true, output: "", files: installFiles(pkg, command) };
  }

  /** Runs a generator in half the time, or as it is written when that fails. */
  async generate(pkg, command) {
    const [, ...args] = command.split(" ");
    const loader = ["--no-warnings", "--import", pathToFileURL(GENERATOR_LOADER).href];
    const result = await this.run(pkg, process.execPath, [...loader, ...args]);
    return result.ok ? result : this.run(pkg, command, [], { shell: true });
  }

  /** Runs what a package's typecheck script says; `state` is what the next check wants to know. */
  async runSteps(pkg, saved) {
    let ok = true;
    let output = "";
    let hasEdits = false;
    const programFiles = new Set();
    const includes = [];
    const commandFiles = new Map();
    for (const [index, step] of pkg.steps.entries()) {
      let result;
      if (step.command) {
        const next = pkg.steps[index + 1]?.config;
        result = await this.runCommand(pkg, { command: step.command, next, saved });
        if (result.ok) commandFiles.set(step.command, result.files);
      } else {
        const program = this.typeProgram(pkg, step.config);
        result = await program.check(this.fileNames);
        hasEdits ||= program.hasEdits;
        includes.push(...(program.state?.config.include ?? []));
        for (const file of program.programFiles) programFiles.add(file);
        for (const command of commandFiles.keys()) {
          if (!Object.hasOwn(GENERATOR_ENTRIES, command)) continue;
          const entry = path.posix.join(pkg.dir, GENERATOR_ENTRIES[command]);
          if (program.state?.files[entry]) commandFiles.set(command, program.importsOf([entry]));
        }
        if (!pkg.typePaths) {
          pkg.typePaths = this.typePaths(pkg, program);
          if (pkg.isDependency) pkg.typesId = program.typesId;
        }
      }
      ok &&= result.ok;
      output += result.output;
    }

    const outside = outsideInputs({
      programFiles,
      includes,
      packageDir: pkg.dir,
      isVisible: (file) => this.files.has(file),
    });
    const commands = {};
    for (const [command, known] of commandFiles) {
      if (!known?.length) continue;
      const files = [...new Set([...known, ...outside.files])];
      commands[command] = { files, key: this.commandKey(pkg, files) };
    }
    const { typesId, typePaths } = pkg;
    return { ok, output, hasEdits, state: { key: null, ...outside, commands, typesId, typePaths } };
  }

  async checkAll() {
    const results = [];
    for (const pkg of this.packages) {
      const result = await this.check(pkg);
      results.push(result);
      if (result.skipped) continue;
      console.log(`${pkg.dir}: ${result.ok ? "ok" : "FAILED"} (${result.seconds.toFixed(1)}s)`);
      if (!result.ok) console.log(result.output.trimEnd() || "no output: it crashed or was killed");
      if (!result.ok && this.bail && pkg !== this.packages.at(-1)) {
        console.log("stopped here: the packages after it were not checked");
        break;
      }
    }
    return results;
  }
}

async function main() {
  const { values: options } = parseArgs({
    options: {
      force: { type: "boolean", default: false },
      light: { type: "boolean", default: false },
      bail: { type: "boolean", default: false },
    },
  });
  const root = gitRoot();
  if (process.env.GITHUB_ACTIONS) {
    process.exit(
      spawnSync("npm", ["run", "typecheck:full"], { cwd: root, stdio: "inherit" }).status ?? 1,
    );
  }
  const started = Date.now();
  mkdirSync(path.join(root, STATE_DIR), { recursive: true });
  // The check after an edit has the lowest priority. This one goes on where it is.
  if (!process.env.PASEO_AFTER_EDIT) stopAfterEdit(root);
  const release = acquireLock(path.join(root, STATE_DIR, "lock"), console.log, { everyMs: 50 });
  const listed = Date.now();
  const listing = visibleFiles(root);
  const packages = loadPackages(root);
  if (!options.force) {
    if (readStamp(path.join(root, SCRIPTS_FILE)) !== typecheckScripts(import.meta.dirname)) {
      const { copyTypecheckState } = await import("./fork-worktree.mjs");
      console.log(`first check here, saved state: ${copyTypecheckState(root, root)}`);
    }
    await readStatesUntil(listing, root, packages);
  }
  const files = await listing;
  const checker = new Checker(root, files, packages, { ...options, started: listed });
  writeFileSync(path.join(root, SCRIPTS_FILE), checker.scriptId);
  const results = await checker.checkAll();
  release();
  const failed = results.filter((result) => !result.ok).map((result) => result.pkg.dir);
  const skipped = results.filter((result) => result.skipped).length;
  console.log(
    `typecheck ${failed.length > 0 ? `FAILED in ${failed.join(", ")}` : "passed"}: ` +
      `${results.length - skipped} checked, ${skipped} unchanged, ` +
      `${((Date.now() - started) / 1000).toFixed(1)}s`,
  );
  // `process.exit` would cut off a long list of errors that goes into a pipe.
  process.exitCode = failed.length > 0 ? 1 : 0;
}

if (isMainModule(import.meta.url)) await main();
