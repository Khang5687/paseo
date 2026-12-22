#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// `npm run typecheck`: every workspace's typecheck, doing only the work a change needs.
//
//   node scripts/fork-typecheck.mjs          check what changed since the last passing check
//   node scripts/fork-typecheck.mjs --force  forget the saved state and check everything
//   node scripts/fork-typecheck.mjs --light  never start a big check: name the packages that need
//                                            one and fail, so GitHub's check has to answer for them
//
// On GitHub Actions it runs `npm run typecheck:full`, the plain per-workspace commands, so GitHub's
// answer never depends on the code below. (Agents' shells set CI too, so CI alone does not tell.)
//
// How it stays correct while skipping work:
// - A package is skipped only when the content of everything its last passing check read is
//   unchanged: its own files, files it reads elsewhere in the repo, generated files, the lockfile
//   and patches, and the declarations of the packages it depends on.
// - Otherwise tsgo runs with its incremental state. In the two big packages
//   fork-typecheck-affected.mjs picks the files a type change can reach.
// - A package others depend on also writes its declarations, and dependents read those instead of
//   dist/. A type change in packages/protocol therefore reaches packages/app without a build. A
//   change that leaves the declarations alone stops there.
//
// Memory: packages run one at a time. A check of a big package that starts from nothing waits its
// turn in `heavy` (the Omen's one-at-a-time queue for big jobs); one that turns out big is stopped
// and restarted there.
//
// State is in <package>/.dev/typecheck (git-ignored, no absolute paths, so scripts/fork-worktree.mjs
// can copy it to a new worktree). Deleting it is always safe.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { acquireLock, gitRoot } from "./fork-build-lib.mjs";
import { Program } from "./fork-typecheck-affected.mjs";
import { isMainModule } from "./is-main-module.mjs";

const STATE_DIR = ".dev/typecheck";
// Inputs of every package.
const SHARED_INPUTS = [
  "package-lock.json",
  "patches/",
  "scripts/fork-typecheck-affected.mjs",
  "scripts/fork-typecheck.mjs",
  "scripts/postinstall-patches.mjs",
  "tsconfig.base.json",
  "tsconfig.json",
];
// Two checkers beat the default four on a busy 12-core machine (36 s against 45 s for a cold app
// check) and use 1.2 GB less, because each checker holds its own copy of the types.
const CHECKERS = "2";
// Packages whose full check passes 2 GB.
const BIG = new Set(["packages/app", "packages/server"]);
// Loading the app and checking a few files takes 1.6 GB; checking all of it takes 5 GB.
const MAX_LIGHT_KB = 2.5 * 1024 * 1024;
// How many files a type change reached are checked per tsgo run, which keeps a run under that.
const BATCH_FILES = 250;

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
/** In one step: a stopped run must not leave half a file. */
function writeJson(file, value) {
  writeFileSync(`${file}.partial`, JSON.stringify(value));
  renameSync(`${file}.partial`, file);
}
const posix = (file) => file.split(path.sep).join("/");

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

/** Path to content id for every file git sees: tracked, edited or new, and not ignored. */
function visibleFiles(root) {
  const git = (...args) => {
    const result = spawnSync("git", args, { cwd: root, maxBuffer: 256 * 1024 * 1024 });
    if (result.status !== 0) throw new Error(`git ${args[0]} failed:\n${result.stderr}`);
    return result.stdout.toString("utf8").split("\0").filter(Boolean);
  };
  const files = new Map();
  for (const line of git("ls-files", "-s", "-z")) {
    const tab = line.indexOf("\t");
    files.set(line.slice(tab + 1), line.slice(7, tab));
  }
  for (const file of git("ls-files", "-z", "-m", "-o", "--exclude-standard")) {
    const id = contentId(path.join(root, file));
    if (id === null) files.delete(file);
    else files.set(file, id);
  }
  return files;
}

/** Git's own id for a file's content, so staging or committing a file does not change it. */
function contentId(file) {
  try {
    const content = readFileSync(file);
    return createHash("sha1").update(`blob ${content.length}\0`).update(content).digest("hex");
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "EISDIR") return null;
    throw error;
  }
}

function listFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort();
}

/** One id for a set of declarations. */
function typesId(dir) {
  const hash = createHash("sha1");
  for (const file of listFiles(dir)) {
    hash.update(`${posix(path.relative(dir, file))}\0`).update(readFileSync(file));
  }
  return hash.digest("hex");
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

/**
 * Resident memory of a process, or 0 where /proc is missing (the Mac, which has no `heavy`). The
 * tsgo command replaces itself with the real binary, so its process id is the one to watch.
 */
function residentKb(pid) {
  try {
    return Number(/^VmRSS:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1] ?? 0);
  } catch {
    return 0;
  }
}

class Checker {
  constructor(root, packages, { force, light }) {
    this.root = root;
    this.packages = packages;
    this.force = force;
    this.light = light;
    this.files = visibleFiles(root);
    this.tsgo = path.join(root, "node_modules/.bin/tsgo");
    this.hasHeavy = spawnSync("sh", ["-c", "command -v heavy"]).status === 0;
  }

  statePath(pkg, ...rest) {
    return path.join(this.root, pkg.dir, STATE_DIR, ...rest);
  }

  /** Everything the package's last check read, as one hash. */
  inputKey(pkg, { prefixes, files }) {
    const hash = createHash("sha256");
    const owned = [...SHARED_INPUTS, `${pkg.dir}/`, ...prefixes];
    for (const [file, id] of this.files) {
      if (owned.some((input) => (input.endsWith("/") ? file.startsWith(input) : file === input))) {
        hash.update(`${file}\0${id}\0`);
      }
    }
    for (const file of files) hash.update(`${file}\0${contentId(path.join(this.root, file))}\0`);
    for (const dep of pkg.deps) hash.update(`${dep.dir}\0${dep.typesId}\0`);
    return hash.digest("hex");
  }

  /**
   * Writes the config tsgo runs with: the package's own, plus incremental state and `paths` that
   * send imports of other workspaces to their fresh declarations instead of dist/.
   */
  writeConfig(pkg, config, emits) {
    const slug = path.basename(config, ".json");
    const dir = this.statePath(pkg);
    const relative = (file) => posix(path.relative(dir, file)).replace(/^(?!\.)/, "./");
    const packageDir = path.join(this.root, pkg.dir);
    const configPath = path.join(packageDir, config);
    const shown = spawnSync(this.tsgo, ["-p", configPath, "--showConfig"], {
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    });
    if (shown.status !== 0) throw new Error(`${pkg.dir}/${config}: ${shown.stdout}${shown.stderr}`);
    const { compilerOptions: options, include = [] } = JSON.parse(shown.stdout);
    // The app reads sources of other packages, so its files only share the repo as a root.
    const rootDir = pkg.isDependency
      ? path.resolve(packageDir, options.rootDir ?? "src")
      : this.root;

    const paths = {};
    for (const [specifier, targets] of Object.entries(options.paths ?? {})) {
      paths[specifier] = targets.map((target) => path.resolve(packageDir, target));
    }
    for (const dep of [...pkg.deps, ...(pkg.isDependency && !emits ? [pkg] : [])]) {
      for (const [specifier, file] of Object.entries(dep.typePaths)) {
        paths[specifier] = [path.join(this.root, file)];
      }
    }

    if (emits && pkg.isDependency) {
      const outDir = path.resolve(packageDir, options.outDir ?? "dist");
      // Where the file dist/<x>.d.ts of this package is written instead.
      const base = path.join(dir, "types", path.relative(rootDir, path.join(packageDir, "src")));
      pkg.typePaths = Object.fromEntries(
        Object.entries(exportedTypes(pkg.manifest)).map(([specifier, file]) => {
          const written = path.join(base, path.relative(outDir, path.resolve(packageDir, file)));
          return [specifier, posix(path.relative(this.root, written))];
        }),
      );
    }
    const content = {
      extends: relative(configPath),
      compilerOptions: {
        paths: Object.fromEntries(
          Object.entries(paths).map(([specifier, targets]) => [specifier, targets.map(relative)]),
        ),
        incremental: true,
        tsBuildInfoFile: `./${slug}.tsbuildinfo`,
        ...(emits
          ? {
              noEmit: false,
              declaration: true,
              emitDeclarationOnly: true,
              declarationMap: false,
              outDir: "./types",
              rootDir: relative(rootDir),
              assumeChangesOnlyAffectDirectDependencies: BIG.has(pkg.dir),
            }
          : { noEmit: true }),
      },
    };
    const file = path.join(dir, `${slug}.json`);
    writeFileSync(file, `${JSON.stringify(content, null, 2)}\n`);
    return {
      file,
      include,
      paths,
      rootDir,
      buildInfo: path.join(dir, `${slug}.tsbuildinfo`),
      reportsDeclarationErrors: options.declaration === true,
    };
  }

  /** Runs a command in the package; stops it past `maxKb` of memory and says so with `tooBig`. */
  run(pkg, command, args, { shell = false, maxKb = Infinity } = {}) {
    return new Promise((resolve, reject) => {
      const child = spawn(command, args, {
        cwd: path.join(this.root, pkg.dir),
        env: {
          ...process.env,
          PATH: `${path.dirname(this.tsgo)}${path.delimiter}${process.env.PATH}`,
        },
        stdio: ["ignore", "pipe", "pipe"],
        shell,
      });
      let output = "";
      let tooBig = false;
      const watch =
        maxKb < Infinity
          ? setInterval(() => {
              if (residentKb(child.pid) <= maxKb) return;
              tooBig = true;
              child.kill("SIGKILL");
            }, 50)
          : undefined;
      const collect = (chunk) => (output += chunk);
      child.stdout.on("data", collect);
      child.stderr.on("data", collect);
      child.on("error", reject);
      child.on("close", (code) => {
        clearInterval(watch);
        resolve({ ok: code === 0, output, tooBig });
      });
    });
  }

  /** One tsgo run. A big package's full check goes through `heavy`, where that exists. */
  async runTsgo(pkg, config) {
    const args = ["-p", config.file, "--checkers", CHECKERS];
    const queue = this.hasHeavy && process.env.HEAVY_HELD !== "1";
    if (!BIG.has(pkg.dir) || !(queue || this.light)) return this.run(pkg, this.tsgo, args);
    if (existsSync(config.buildInfo)) {
      // tsgo saves its state when it ends, so a stopped run leaves the old state to start from.
      const result = await this.run(pkg, this.tsgo, args, { maxKb: MAX_LIGHT_KB });
      if (!result.tooBig) return result;
    }
    if (this.light) {
      return {
        ok: false,
        output: "NOT CHECKED: too big for --light; GitHub's check has to answer.",
      };
    }
    console.log(`${pkg.dir}: big check, up to 5 GB; waiting for a turn in \`heavy\``);
    return this.run(pkg, "heavy", [this.tsgo, ...args]);
  }

  /** The program tsgo saved last. */
  program(pkg, config) {
    const types = this.statePath(pkg, "types");
    return new Program({
      buildInfo: config.buildInfo,
      paths: config.paths,
      declarationOf: (file) => {
        const inside = path.relative(config.rootDir, file);
        if (inside.startsWith("..") || !/(?<!\.d)\.[cm]?[jt]sx?$/.test(file)) return null;
        return path.join(types, inside.replace(/\.([cm]?)[jt]sx?$/, ".d.$1ts"));
      },
    });
  }

  /**
   * Checks a big package's changed files, then the files their changed types reach, a batch at a
   * time, until nothing new changes. `affected.json` holds the declarations as last seen and the
   * files still to check because of them. It is written after tsgo saved its state and before a
   * batch starts, so a stopped run goes on where it was and never forgets a file.
   */
  async checkAffected(pkg, config) {
    const progressFile = this.statePath(pkg, "affected.json");
    if (!existsSync(progressFile)) rmSync(config.buildInfo, { force: true });
    const relative = (shapes) =>
      Object.fromEntries(
        Object.entries(shapes).map(([file, id]) => [posix(path.relative(this.root, file)), id]),
      );
    const progress = existsSync(progressFile) ? readJson(progressFile) : null;
    let seen = progress?.shapes ?? null;
    const pending = new Set(progress?.pending);
    let batch = [];
    for (;;) {
      const result = await this.runTsgo(pkg, config);
      // Killed, crashed or not started: it checked nothing, so nothing is done.
      if (!result.ok && !/error TS\d+/.test(result.output)) return result;
      if (!existsSync(config.buildInfo)) return result;
      const program = this.program(pkg, config);
      const shapes = relative(program.shapes());
      for (const file of batch) pending.delete(file);
      const changed = Object.keys(shapes).filter(
        (file) => seen !== null && seen[file] !== shapes[file],
      );
      if (changed.length > 0) {
        const affected = program.affectedBy(changed.map((file) => path.join(this.root, file)));
        for (const file of affected) pending.add(posix(path.relative(this.root, file)));
      }
      seen = shapes;
      writeJson(progressFile, { shapes, pending: [...pending] });
      // A pending file can be gone since the run that listed it.
      const known = [...pending].filter((file) => program.ids.has(path.join(this.root, file)));
      if (known.length === 0) {
        return config.reportsDeclarationErrors
          ? result
          : this.withoutDeclarationErrors(pkg, result, program);
      }
      batch = known.slice(0, BATCH_FILES);
      const unchecked = program.withUnchecked(batch.map((file) => path.join(this.root, file)));
      writeJson(config.buildInfo, unchecked);
    }
  }

  /** Drops errors the package's own check does not report, because it writes no declarations. */
  withoutDeclarationErrors(pkg, { ok, output }, program) {
    const kept = [];
    let dropping = false;
    for (const line of output.split("\n")) {
      const error = /^(.+)\(\d+,\d+\): error TS(\d+):/.exec(line);
      if (error) {
        const file = path.resolve(this.root, pkg.dir, error[1]);
        dropping = program.isDeclarationError(file, error[2]);
      } else if (!line.startsWith(" ")) {
        dropping = false;
      }
      if (!dropping && line.trim() !== "") kept.push(line);
    }
    return { ok: ok || kept.length === 0, output: kept.join("\n") };
  }

  /** Deletes declarations whose source file is gone, so an import of it fails. */
  pruneTypes(pkg, rootDir) {
    const types = this.statePath(pkg, "types");
    for (const file of listFiles(types)) {
      const source = path.join(rootDir, path.relative(types, file)).replace(/\.d\.[cm]?ts$/, "");
      if (
        ![".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"].some((ext) =>
          existsSync(source + ext),
        )
      ) {
        unlinkSync(file);
      }
    }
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

    const emits = pkg.isDependency || BIG.has(pkg.dir);
    const emittingStep = emits ? pkg.steps.find((step) => step.config) : null;
    let ok = true;
    let output = "";
    const programFiles = new Set();
    const includes = [];
    for (const step of pkg.steps) {
      let result;
      if (step.command) {
        result = await this.run(pkg, step.command, [], { shell: true });
        // It worked: its chatter is not an error report.
        if (result.ok) result.output = "";
      } else {
        const config = this.writeConfig(pkg, step.config, step === emittingStep);
        includes.push(...config.include);
        const affected = step === emittingStep && BIG.has(pkg.dir);
        if (step === emittingStep) this.pruneTypes(pkg, config.rootDir);
        result = await (affected ? this.checkAffected(pkg, config) : this.runTsgo(pkg, config));
        if (existsSync(config.buildInfo)) {
          // A config that matches no files leaves a state without any.
          for (const name of readJson(config.buildInfo).fileNames ?? []) {
            const file = path.resolve(path.dirname(config.buildInfo), name);
            programFiles.add(posix(path.relative(this.root, file)));
          }
        }
      }
      ok &&= result.ok;
      output += result.output;
    }

    const state = {
      key: null,
      ...outsideInputs({
        programFiles,
        includes,
        packageDir: pkg.dir,
        isVisible: (file) => this.files.has(file),
      }),
    };
    if (pkg.isDependency) {
      pkg.typesId = typesId(this.statePath(pkg, "types"));
      Object.assign(state, { typesId: pkg.typesId, typePaths: pkg.typePaths });
    }
    if (ok) state.key = this.inputKey(pkg, state);
    writeJson(stateFile, state);
    return { pkg, ok, output, seconds: (Date.now() - started) / 1000 };
  }

  async checkAll() {
    const results = [];
    for (const pkg of this.packages) {
      const result = await this.check(pkg);
      results.push(result);
      if (result.skipped) continue;
      console.log(`${pkg.dir}: ${result.ok ? "ok" : "FAILED"} (${result.seconds.toFixed(1)}s)`);
      if (!result.ok) console.log(result.output.trimEnd() || "no output: it crashed or was killed");
    }
    return results;
  }
}

async function main() {
  const { values: options } = parseArgs({
    options: {
      force: { type: "boolean", default: false },
      light: { type: "boolean", default: false },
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
  const release = acquireLock(path.join(root, STATE_DIR, "lock"), console.log);
  const results = await new Checker(root, loadPackages(root), options).checkAll();
  release();
  const failed = results.filter((result) => !result.ok).map((result) => result.pkg.dir);
  const skipped = results.filter((result) => result.skipped).length;
  console.log(
    `typecheck ${failed.length > 0 ? `FAILED in ${failed.join(", ")}` : "passed"}: ` +
      `${results.length - skipped} checked, ${skipped} unchanged, ` +
      `${((Date.now() - started) / 1000).toFixed(1)}s`,
  );
  process.exit(failed.length > 0 ? 1 : 0);
}

if (isMainModule(import.meta.url)) await main();
