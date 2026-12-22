// Fork-only (Khang5687/paseo); never upstreamed.
// One tsconfig, checked by looking only at the files a change can reach. Used by fork-typecheck.mjs.
//
// Checking one app file with tsgo means loading 7,800 files first: 3 s and 1.6 GB before the first
// line is checked, and when an exported type changes tsgo re-checks everything that imports the file
// through any chain (1,890 files for the median app file, 5 GB). Both are avoidable, because what
// other files see of a file is its declaration:
//
// - The first run checks the whole program once and keeps the declaration of every file.
// - After that, only changed files are loaded as source, next to everybody else's declarations.
//   That is 0.4 s and 250 MB.
// - When a declaration changed, the files that use one of the changed names are checked the same way,
//   and those that use a type made from one (fork-typecheck-names.mjs follows the names). If `b.ts`
//   uses `a.ts` only inside its functions, `b.d.ts` does not mention `a`, and nothing that imports
//   `b` can see the change.
//
// What it cannot see: a type that a declaration does not carry over exactly, such as an inference
// cycle across files. GitHub runs the plain full check on every PR and build.
import { createHash } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import {
  ALL,
  AMBIENT,
  changedParts,
  Declaration,
  markPrivates,
  specifiersIn,
  usesChanged,
  usesPrivate,
} from "./fork-typecheck-names.mjs";

const DECLARATION = /\.d\.[cm]?ts$/;
const SOURCE = /\.[cm]?[jt]sx?$/;
// Files checked per run. More at once is faster in total and takes more memory.
const BATCH_FILES = 250;
// With at most this many importers, they are checked along with the change, not in a second run
// after the first one showed which types changed.
const CHECK_WITH_CHANGE = 10;

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));
const posix = (file) => file.split(path.sep).join("/");
const sha1 = (content) => createHash("sha1").update(content).digest("hex");

/** In one step: a stopped run must not leave half a file. */
export function writeJson(file, value) {
  writeFileSync(`${file}.partial`, JSON.stringify(value));
  renameSync(`${file}.partial`, file);
}

/** Git's own id for a file's content, so staging or committing a file does not change it. */
export function contentId(file) {
  try {
    const content = readFileSync(file);
    return createHash("sha1").update(`blob ${content.length}\0`).update(content).digest("hex");
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "EISDIR") return null;
    throw error;
  }
}

/** A module's path without what a specifier leaves out: extension, platform suffix, `/index`. */
function moduleName(file) {
  return file
    .replace(/(\.d)?\.[cm]?[jt]sx?$/, "")
    .replace(/\.(web|native|electron|ios|android)$/, "")
    .replace(/\/index$/, "");
}

/** The path a specifier names in this repo, or null for an installed package. */
function resolveSpecifier(specifier, fromFile, paths) {
  if (specifier.startsWith(".")) return path.posix.join(path.posix.dirname(fromFile), specifier);
  for (const [pattern, [target]] of Object.entries(paths)) {
    const [prefix, suffix] = pattern.split("*");
    if (suffix === undefined) {
      if (specifier === pattern) return target;
    } else if (specifier.startsWith(prefix) && specifier.endsWith(suffix)) {
      const matched = specifier.slice(prefix.length, specifier.length - suffix.length);
      return target.replace("*", () => matched);
    }
  }
  return null;
}

/**
 * Finds the files a specifier in `file` can mean, among the ones tsgo says it imports. An installed
 * package gives none. A specifier that names a file of this repo tsgo did not list means we read it
 * wrong: then all of them count.
 */
export function createResolver({ file, references, paths }) {
  const byName = new Map();
  for (const reference of references) {
    const name = moduleName(reference);
    byName.set(name, [...(byName.get(name) ?? []), reference]);
  }
  return (specifier) => {
    const resolved = resolveSpecifier(specifier, file, paths);
    if (resolved === null) return [];
    return byName.get(moduleName(resolved)) ?? references;
  };
}

/** The files among `references` that a declaration mentions. */
export function mentionedFiles({ text, file, references, paths }) {
  if (text.includes("/// <reference path")) return references;
  const resolve = createResolver({ file, references, paths });
  return [...new Set(specifiersIn(text).flatMap(resolve))];
}

/** `file(line,col): error TS1:` with its indented lines, per file; `rest` is everything else. */
export function parseErrors(output) {
  const errors = [];
  const rest = [];
  let current = null;
  for (const line of output.split("\n")) {
    const match = /^(.+?)\((\d+,\d+)\): error TS(\d+): (.*)$/.exec(line);
    if (match) {
      current = { file: match[1], at: match[2], code: match[3], text: match[4] };
      errors.push(current);
    } else if (current && line.startsWith(" ")) {
      current.text += `\n${line}`;
    } else if (line.trim() !== "") {
      current = null;
      rest.push(line);
    }
  }
  return { errors, rest };
}

const declarationName = (file) =>
  DECLARATION.test(file) ? file : file.replace(/\.([cm]?)[jt]sx?$/, ".d.$1ts");
const isInstalled = (file) => file.startsWith("../") || /(^|\/)node_modules\//.test(file);
/** Another package's declarations. They stay where they are. */
const isOtherPackageType = (file) => /\/\.dev\/typecheck\/[^/]+\/types\//.test(file);
/** Adds to what every file sees, imported or not. */
const addsAmbientTypes = (text) => /\bdeclare\s+(global\b|module\s+["'])/.test(text);
const isModule = (text) => /^\s*(import|export)\b/m.test(text);

function reversed(files, edges) {
  const result = new Map();
  for (const file of Object.keys(files)) {
    for (const target of files[file][edges]) {
      const sources = result.get(target);
      if (sources) sources.push(file);
      else result.set(target, [file]);
    }
  }
  return result;
}

/**
 * All paths in the state are relative to the repo, so a copy of it works in another worktree.
 *
 * state.files[file] = {
 *   id       content of the file as last checked
 *   parts    a hash of each name its declaration declares
 *   refs     the files of this repo it imports
 *   sees     those of them its declaration mentions
 *   ambient  it adds global types, so every run loads it: "block" in a `declare` block, "file" when
 *            the whole file is global
 *   source   its declaration is not exact: other files' checks load its source instead
 *   hides    private members whose types its declaration drops
 *   exposed  another file reads one of those, so it counts as `source`
 *   broad    its declaration is only exact with the sources of everything it imports loaded
 *   errors   what the last check of it said
 * }
 */
export class TypeProgram {
  constructor(options) {
    const { root, packageDir, config, stateDir, otherPaths, configKey, idOf, runTsgo } = options;
    Object.assign(this, {
      root,
      packageDir,
      config,
      stateDir,
      otherPaths,
      configKey,
      idOf,
      runTsgo,
    });
    this.showTsgoConfig = options.showTsgoConfig;
    // Any value that changes when the declarations of the packages this one imports do.
    this.otherTypesId = options.otherTypesId;
    this.dir = path.join(root, stateDir);
    this.types = `${stateDir}/types`;
    this.stateFile = path.join(this.dir, "program.json");
    const saved = existsSync(this.stateFile) ? readJson(this.stateFile) : null;
    this.state = saved?.configKey === configKey ? saved : null;
  }

  /** `rootNames` is any value that changes when a file is added to or removed from the repo. */
  async check(rootNames) {
    this.cleanUp();
    if (!this.state) return this.checkWhole(rootNames);
    const { changed, reached } = this.findChanges(rootNames);
    return this.checkFiles(changed, reached);
  }

  get programFiles() {
    return this.state ? Object.keys(this.state.files) : [];
  }

  /** One id for all declarations of this repo's own files. */
  get typesId() {
    const hash = createHash("sha1");
    for (const file of this.programFiles.filter((name) => !isOtherPackageType(name)).sort()) {
      hash.update(`${file}\0${JSON.stringify(this.state.files[file].parts)}\0`);
    }
    return hash.digest("hex");
  }

  /** Where runs find a file's declaration, or its source while `asSource`. */
  locate(file, { asSource = false } = {}) {
    if (isOtherPackageType(file)) return path.join(this.root, file);
    return path.join(this.root, this.types, asSource ? file : declarationName(file));
  }

  /** The config as tsgo understands it, with the files its globs match. */
  showConfig() {
    const shown = this.showTsgoConfig(path.join(this.root, this.packageDir, this.config));
    const { compilerOptions = {}, include = [], files = [] } = JSON.parse(shown);
    const inRepo = (file) =>
      posix(path.relative(this.root, path.resolve(this.root, this.packageDir, file)));
    const paths = Object.fromEntries(
      Object.entries(compilerOptions.paths ?? {}).map(([name, targets]) => [
        name,
        targets.map(inRepo),
      ]),
    );
    return {
      include,
      roots: files.map(inRepo),
      paths: { ...paths, ...this.otherPaths },
      outDir: inRepo(compilerOptions.outDir ?? "dist"),
      reportsDeclarationErrors: compilerOptions.declaration === true,
    };
  }

  writeConfig(name, { paths, options, ...rest }) {
    const file = path.join(this.dir, `${name}.json`);
    const relative = (target) =>
      posix(path.relative(this.dir, path.join(this.root, target))).replace(/^(?!\.)/, "./");
    writeJson(file, {
      extends: relative(`${this.packageDir}/${this.config}`),
      ...rest,
      compilerOptions: {
        paths: Object.fromEntries(
          Object.entries(paths).map(([key, targets]) => [key, targets.map(relative)]),
        ),
        incremental: true,
        tsBuildInfoFile: `./${name}.tsbuildinfo`,
        noEmit: false,
        declaration: true,
        emitDeclarationOnly: true,
        declarationMap: false,
        ...options,
      },
    });
    const buildInfo = path.join(this.dir, `${name}.tsbuildinfo`);
    rmSync(buildInfo, { force: true });
    return { file, buildInfo };
  }

  async checkWhole(rootNames) {
    rmSync(this.dir, { recursive: true, force: true });
    mkdirSync(this.dir, { recursive: true });
    const { roots: _roots, ...config } = this.showConfig();
    const { file, buildInfo } = this.writeConfig("whole", {
      paths: config.paths,
      options: { outDir: "./types", rootDir: posix(path.relative(this.dir, this.root)) },
    });
    const result = await this.runTsgo(["-p", file], { whole: true });
    const { errors, rest } = parseErrors(result.output);
    // It crashed, or it is about the config: nothing to build on.
    if (rest.length > 0 || (!result.ok && errors.length === 0) || !existsSync(buildInfo))
      return result;

    this.state = {
      configKey: this.configKey,
      config,
      rootNames,
      otherTypesId: this.otherTypesId,
      files: {},
      installed: [],
      pending: [],
    };
    const info = readJson(buildInfo);
    const names = info.fileNames.map((name) =>
      posix(path.relative(this.root, path.resolve(this.dir, name))),
    );
    // tsgo names its own lib files without a folder.
    const isLib = (index) => !info.fileNames[index].includes("/");
    for (const [index, name] of names.entries()) {
      if (isLib(index) || isInstalled(name)) continue;
      if (isOtherPackageType(name) || SOURCE.test(name) === false || DECLARATION.test(name)) {
        this.copyIn(name);
      }
    }
    this.linkInstalls(names);
    const checked = names.filter((name, index) => !isLib(index) && !isInstalled(name));
    this.absorb({ info, names, errors, checked });
    this.expose(checked);
    this.state.installed = names.filter((name, index) => {
      if (isLib(index) || !isInstalled(name)) return false;
      const text = readFileSync(path.join(this.root, name), "utf8");
      return info.fileInfos[index].affectsGlobalScope || addsAmbientTypes(text);
    });
    rmSync(buildInfo);
    this.save();
    return this.report();
  }

  /**
   * Compares the repo with the state. `changed` files need a check; `reached` ones too, because a
   * file they can see changed without needing a check of its own, or is gone.
   */
  findChanges(rootNames) {
    const { files } = this.state;
    const changed = new Set();
    const gone = [];
    const sameOtherTypes = this.state.otherTypesId === this.otherTypesId;
    this.state.otherTypesId = this.otherTypesId;
    for (const [file, entry] of Object.entries(files)) {
      if (sameOtherTypes && isOtherPackageType(file)) continue;
      const id = this.idOf(file);
      if (id === null) gone.push(file);
      else if (id !== entry.id) changed.add(file);
    }
    const reshaped = this.updateDeclarations(changed);
    for (const file of gone) reshaped.set(file, new Set([ALL]));
    const reached = new Set(this.affectedBy(reshaped));
    for (const file of gone) {
      reached.delete(file);
      rmSync(this.locate(file), { force: true });
      rmSync(this.locate(file, { asSource: true }), { force: true });
      delete files[file];
    }

    const added = new Set();
    if (this.state.rootNames !== rootNames) {
      const { roots, include } = this.showConfig();
      this.state.config.include = include;
      this.state.rootNames = rootNames;
      for (const file of roots) if (!files[file] && !isInstalled(file)) added.add(file);
    }
    // A changed file can import one that was not part of the program.
    for (const file of [...changed, ...added]) this.addImports(file, added);
    if (added.size > 0) {
      // A new file can take the place of another one, or be the one an import was missing.
      const names = new Set([...added].map(moduleName));
      for (const [file, entry] of Object.entries(files)) {
        if (entry.errors || entry.refs.some((ref) => names.has(moduleName(ref)))) reached.add(file);
      }
    }
    for (const file of added) changed.add(file);
    return { changed, reached };
  }

  /** Returns what changed in other packages' declarations; leaves in `changed` what needs a run. */
  updateDeclarations(changed) {
    const reshaped = new Map();
    for (const file of changed) {
      if (!isOtherPackageType(file)) continue;
      const { parts, isKnown } = this.updateDeclaration(file);
      if (parts.size > 0) reshaped.set(file, parts);
      if (isKnown) changed.delete(file);
    }
    return reshaped;
  }

  /**
   * Takes over another package's new declaration. That package checked it, so this one only has to
   * check who uses what changed in it; `isKnown` is false when it also imports something new, which
   * takes a run to resolve.
   */
  updateDeclaration(file) {
    const entry = this.state.files[file];
    const text = readFileSync(path.join(this.root, file), "utf8");
    const before = entry.parts;
    const { paths } = this.state.config;
    const references = entry.refs;
    const names = new Set(references.map(moduleName));
    const isKnown =
      !entry.ambient &&
      !addsAmbientTypes(text) &&
      specifiersIn(text).every((specifier) => {
        const target = resolveSpecifier(specifier, file, paths);
        return target === null || names.has(moduleName(target));
      });
    if (isKnown) {
      entry.id = this.idOf(file);
      entry.parts = new Declaration(text).parts;
      entry.sees = mentionedFiles({ text, file, references, paths });
      return { isKnown, parts: changedParts(before, entry.parts) };
    }
    return { isKnown, parts: changedParts(before, new Declaration(text).parts) };
  }

  /** Adds the repo files `file` imports that the program does not have yet, and theirs. */
  addImports(file, added) {
    if (!SOURCE.test(file) || isOtherPackageType(file)) return;
    const text = readFileSync(path.join(this.root, file), "utf8");
    for (const specifier of specifiersIn(text)) {
      const target = resolveSpecifier(specifier, file, this.state.config.paths);
      if (target === null || isInstalled(target) || isOtherPackageType(target)) continue;
      const base = target.replace(/\.([cm]?)jsx?$/, "");
      const found = [
        target,
        ...[
          ".ts",
          ".tsx",
          ".d.ts",
          ".mts",
          ".js",
          ".jsx",
          ".mjs",
          "/index.ts",
          "/index.tsx",
          "/index.js",
        ].map((end) => base + end),
      ].find((name) => statSync(path.join(this.root, name), { throwIfNoEntry: false })?.isFile());
      if (!found || this.state.files[found] || added.has(found)) continue;
      if (!SOURCE.test(found) && !found.endsWith(".json")) continue;
      added.add(found);
      this.addImports(found, added);
    }
  }

  /** What the changes of other files mean for `file`: a function from its specifiers to names. */
  changesSeenBy(file, changes) {
    const { files, config } = this.state;
    const resolve = createResolver({ file, references: files[file].refs, paths: config.paths });
    return (specifier) => {
      const names = new Set();
      for (const target of resolve(specifier)) {
        for (const name of changes.get(target) ?? []) names.add(name);
      }
      return names;
    };
  }

  /** The files that use one of the changed names. `changed` maps files to those names. */
  affectedBy(changed) {
    if (changed.size === 0) return [];
    const { files } = this.state;
    const seenBy = reversed(files, "sees");
    const importedBy = reversed(files, "refs");
    const declarations = new Map();
    const declarationOf = (file) => {
      let declaration = declarations.get(file);
      if (!declaration) {
        const at = this.locate(file, { asSource: files[file].source });
        // A source that stands in for its declaration has no parts to tell apart.
        declaration = new Declaration(readFileSync(at, "utf8"));
        if (files[file].source || !SOURCE.test(file)) declaration.statements = null;
        declarations.set(file, declaration);
      }
      return declaration;
    };

    const changes = new Map();
    const queue = [];
    const grow = (file, names) => {
      const known = changes.get(file) ?? new Set();
      const before = known.size;
      for (const name of names) known.add(name);
      if (known.size === before) return;
      changes.set(file, known);
      queue.push(file);
    };
    for (const [file, names] of changed) {
      grow(file, files[file] && names.size > 0 ? declarationOf(file).spread(names) : names);
    }
    for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
      const { ambient } = files[file] ?? {};
      const names = changes.get(file);
      if (ambient === "file" || (ambient && (names.has(AMBIENT) || names.has(ALL)))) {
        return Object.keys(files);
      }
      for (const next of seenBy.get(file) ?? []) {
        grow(next, declarationOf(next).receive(this.changesSeenBy(next, changes)));
      }
    }

    const affected = new Set();
    for (const file of changes.keys()) {
      for (const next of importedBy.get(file) ?? []) {
        if (affected.has(next) || !SOURCE.test(next) || isOtherPackageType(next)) continue;
        const text = readFileSync(path.join(this.root, next), "utf8");
        if (usesChanged(text, this.changesSeenBy(next, changes))) affected.add(next);
      }
    }
    return [...affected];
  }

  async checkFiles(changed, reached) {
    const { state } = this;
    const stillThere = state.pending.filter((file) => state.files[file]);
    const pending = new Set([...changed, ...reached, ...stillThere]);
    const importers = Object.keys(state.files).filter((file) =>
      state.files[file].refs.some((ref) => changed.has(ref)),
    );
    if (importers.length <= CHECK_WITH_CHANGE) for (const file of importers) pending.add(file);
    if (pending.size > 0) this.linkInstalls([...pending]);
    while (pending.size > 0) {
      state.pending = [...pending];
      this.save();
      const batch = state.pending.slice(0, BATCH_FILES);
      const { failure, reshaped } = await this.checkBatch(batch);
      if (failure) return failure;
      for (const file of batch) pending.delete(file);
      const batched = new Set(batch);
      // Files in the same run already saw each other's new types.
      for (const file of this.affectedBy(reshaped)) if (!batched.has(file)) pending.add(file);
    }
    state.pending = [];
    this.save();
    return this.report();
  }

  /** Everything `batch` imports, directly or not, that is a source of this program. */
  importsOf(batch) {
    const { files } = this.state;
    const reached = new Set(batch);
    for (const file of reached) for (const next of files[file]?.refs ?? []) reached.add(next);
    return [...reached].filter((file) => !isOtherPackageType(file) && files[file]);
  }

  async checkBatch(batch) {
    const { config, files, installed } = this.state;
    const broad = batch.filter((file) => files[file]?.broad);
    const sources = broad.length > 0 ? [...new Set([...batch, ...this.importsOf(broad)])] : batch;
    writeJson(path.join(this.dir, "sources.json"), sources);
    for (const file of sources) this.copyIn(file);
    const inTypes = (file) =>
      isInstalled(file) || isOtherPackageType(file) ? file : `${this.types}/${file}`;
    const ambient = Object.keys(files).filter(
      (file) => files[file].ambient && !batch.includes(file),
    );
    const { file, buildInfo } = this.writeConfig("part", {
      paths: Object.fromEntries(
        Object.entries(config.paths).map(([name, targets]) => [name, targets.map(inTypes)]),
      ),
      // Global types first and in the order the whole program loads them. The order decides which
      // `setTimeout` wins, Node's or React Native's.
      files: [
        ...installed.map((name) => path.join(this.root, name)),
        ...ambient.map((name) => this.locate(name, { asSource: files[name].source })),
        ...batch
          .filter((name) => SOURCE.test(name))
          .map((name) => this.locate(name, { asSource: true })),
      ].map((name) => posix(path.relative(this.dir, name)).replace(/^(?!\.)/, "./")),
      include: [],
      options: {
        outDir: "./emit",
        rootDir: posix(path.relative(this.dir, this.root)),
        skipLibCheck: true,
        // `installed` has what this would find, in the right order.
        types: [],
      },
    });
    rmSync(path.join(this.dir, "emit"), { recursive: true, force: true });
    const result = await this.runTsgo(["-p", file], { whole: false });
    const { errors, rest } = parseErrors(result.output);
    if (rest.length > 0 || (!result.ok && errors.length === 0) || !existsSync(buildInfo)) {
      this.cleanUp();
      return { failure: { ok: false, output: result.output } };
    }
    const sourceOf = new Map(Object.keys(files).map((name) => [declarationName(name), name]));
    for (const name of batch) sourceOf.set(declarationName(name), name);
    const back = (absolute) => {
      const name = posix(path.relative(this.root, absolute));
      if (!name.startsWith(`${this.types}/`)) return name;
      const inside = name.slice(this.types.length + 1);
      return sourceOf.get(declarationName(inside)) ?? inside;
    };
    const info = readJson(buildInfo);
    const names = info.fileNames.map((name) => back(path.resolve(this.dir, name)));
    if (config.reportsDeclarationErrors) {
      // A type can be too long to write out when it is made from other declarations, and not when it
      // is made from their sources. Only the second kind is an error.
      const inexact = (info.emitDiagnosticsPerFile ?? []).map(([id]) => names[id - 1]);
      const retry = inexact.filter(
        (name) => files[name] && !files[name].broad && batch.includes(name),
      );
      for (const name of retry) files[name].broad = true;
      if (retry.length > 0) {
        this.cleanUp();
        return this.checkBatch(batch);
      }
    }
    for (const error of errors) {
      const absolute = path.resolve(this.root, this.packageDir, error.file);
      error.file = posix(
        path.relative(path.join(this.root, this.packageDir), path.join(this.root, back(absolute))),
      );
      error.text = error.text.replaceAll(`${path.join(this.root, this.types)}/`, `${this.root}/`);
    }
    for (const name of batch) {
      const emitted = path.join(this.dir, "emit", this.types, declarationName(name));
      if (existsSync(emitted)) renameSync(emitted, this.locate(name));
    }
    // Another package's declaration can bring in a new one.
    const found = names.filter((name) => isOtherPackageType(name) && !files[name]);
    const checked = [...new Set([...batch, ...found])];
    const reshaped = this.absorb({ info, names, errors, checked });
    this.cleanUp();
    const failing = batch.filter((name) => files[name].errors);
    if (this.expose(batch) + this.expose(failing, { loose: true }) === 0) return { reshaped };
    const again = await this.checkBatch(batch);
    for (const [name, parts] of again.reshaped ?? []) {
      reshaped.set(name, new Set([...parts, ...(reshaped.get(name) ?? [])]));
    }
    return { failure: again.failure, reshaped };
  }

  /** Loads the classes whose private members `users` read from source from now on. */
  expose(users, options) {
    const { files } = this.state;
    let exposed = 0;
    const allHidden = new Set(Object.values(files).flatMap((entry) => entry.hides ?? []));
    for (const user of users) {
      if (!SOURCE.test(user) || isOtherPackageType(user)) continue;
      const text = readFileSync(path.join(this.root, user), "utf8");
      const used = usesPrivate(text, allHidden, options);
      if (used.size === 0) continue;
      for (const file of this.importsOf([user])) {
        const { hides, ...entry } = files[file];
        if (!hides?.some((hidden) => used.has(hidden))) continue;
        const described = this.describe(file, { refs: entry.refs, isExact: true, exposed: true });
        files[file] = { ...entry, ...described };
        exposed += 1;
      }
    }
    return exposed;
  }

  /** Records what a run said about `checked`; returns the names that changed, per file. */
  absorb({ info, names, errors, checked }) {
    const { files, config } = this.state;
    const index = new Map(names.map((name, position) => [name, position]));
    const refsOf = new Map((info.referencedMap ?? []).map(([id, list]) => [names[id - 1], list]));
    const inexact = new Map(
      (info.emitDiagnosticsPerFile ?? []).map(([id, list]) => [
        names[id - 1],
        new Set(list.map(({ code }) => String(code))),
      ]),
    );
    const errorsOf = new Map();
    for (const { file, at, code, text } of errors) {
      const name = path.posix.join(this.packageDir, file);
      // The package's own check writes no declarations, so it does not report these.
      if (!config.reportsDeclarationErrors && inexact.get(name)?.has(code)) continue;
      errorsOf.set(name, [
        ...(errorsOf.get(name) ?? []),
        `${file}(${at}): error TS${code}: ${text}`,
      ]);
    }
    const reshaped = new Map();
    for (const file of checked) {
      const previous = files[file];
      const refs = (info.fileIdsList?.[refsOf.get(file) - 1] ?? [])
        .map((id) => names[id - 1])
        .filter((name) => !isInstalled(name));
      const entry = this.describe(file, {
        refs: [...new Set(refs)],
        isExact: !inexact.has(file),
        isGlobal: info.fileInfos[index.get(file)]?.affectsGlobalScope === true,
        exposed: previous?.exposed,
      });
      if (errorsOf.has(file)) entry.errors = errorsOf.get(file);
      files[file] = entry;
      if (previous?.broad) entry.broad = true;
      const parts = changedParts(previous?.parts, entry.parts);
      if (previous?.ambient !== entry.ambient) parts.add(ALL).add(AMBIENT);
      if (parts.size > 0) reshaped.set(file, parts);
    }
    return reshaped;
  }

  /** A file's entry in the state, from the declaration a run just wrote. */
  describe(file, { refs, isExact, isGlobal, exposed }) {
    const declaration = this.locate(file);
    const usesSource = exposed || !isExact || (SOURCE.test(file) && !existsSync(declaration));
    let text = readFileSync(usesSource ? path.join(this.root, file) : declaration, "utf8");
    const { paths } = this.state.config;
    const isText = !usesSource && SOURCE.test(file);
    const isOwn = isText && !DECLARATION.test(file);
    const marked = isOwn ? markPrivates(text) : { hides: [] };
    if (marked.hides.length > 0) {
      text = marked.text;
      writeFileSync(declaration, text);
    }
    const entry = {
      id: this.idOf(file),
      parts: isText ? new Declaration(text).parts : { [ALL]: sha1(text) },
      refs,
      sees: usesSource ? refs : mentionedFiles({ text, file, references: refs, paths }),
    };
    if (isGlobal && !isModule(text)) entry.ambient = "file";
    else if (addsAmbientTypes(text)) entry.ambient = "block";
    if (marked.hides.length > 0) entry.hides = marked.hides;
    if (exposed) entry.exposed = true;
    if (usesSource) {
      entry.source = true;
      this.copyIn(file);
      rmSync(declaration, { force: true });
    }
    return entry;
  }

  copyIn(file) {
    if (isOtherPackageType(file)) return;
    const target = this.locate(file, { asSource: true });
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(path.join(this.root, file), target);
  }

  /** Files of another package must find that package's own node_modules. */
  linkInstalls(names) {
    const packages = new Set(names.map((name) => /^packages\/[^/]+(?=\/)/.exec(name)?.[0]));
    for (const name of packages) {
      if (
        !name ||
        name === this.packageDir ||
        !existsSync(path.join(this.root, name, "node_modules"))
      )
        continue;
      const link = path.join(this.root, this.types, name, "node_modules");
      if (existsSync(link)) continue;
      mkdirSync(path.dirname(link), { recursive: true });
      symlinkSync(
        path.relative(path.dirname(link), path.join(this.root, name, "node_modules")),
        link,
      );
    }
  }

  /** Removes the sources a run put beside the declarations, also after one that was stopped. */
  cleanUp() {
    const list = path.join(this.dir, "sources.json");
    if (!existsSync(list)) return;
    for (const file of readJson(list)) {
      if (isOtherPackageType(file) || !SOURCE.test(file) || DECLARATION.test(file)) continue;
      if (this.state?.files[file]?.source) continue;
      rmSync(this.locate(file, { asSource: true }), { force: true });
    }
    rmSync(list);
  }

  save() {
    writeJson(this.stateFile, this.state);
  }

  report() {
    const errors = Object.values(this.state.files).flatMap((entry) => entry.errors ?? []);
    return { ok: errors.length === 0, output: errors.map((error) => `${error}\n`).join("") };
  }
}
