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
import { createHash, randomUUID } from "node:crypto";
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
  Ask,
  importedBy,
  InstalledGlobals,
  packageAt,
  packageOf,
  packagesAddedTo,
} from "./fork-typecheck-globals.mjs";
import { changedPackages, keepLockfile } from "./fork-typecheck-installs.mjs";
import {
  ALL,
  AMBIENT,
  changedParts,
  Declaration,
  GLOBAL,
  markPrivates,
  shortened,
  PRIVATE,
  specifiersIn,
  usesChanged,
  usesPrivate,
  wordsIn,
} from "./fork-typecheck-names.mjs";

const DECLARATION = /\.d\.[cm]?ts$/;
const SOURCE = /\.[cm]?[jt]sx?$/;
// Files checked per run. More at once is faster in total and takes more memory.
const BATCH_FILES = 250;
const SMALL_BATCH = 20;
// With more changed entries than this, the whole state is written again.
const FEW_CHANGES = 200;
// With at most this many importers, they are checked along with the change, not in a second run
// after the first one showed which types changed.
const CHECK_WITH_CHANGE = 10;
// A file's time can be this many milliseconds behind the clock.
const CLOCK_STEP = 10;

const readJson = (file) => JSON.parse(readFileSync(file, "utf8"));

const states = new Map();
/** Reads a program's `program.json` before it is known whether the program is needed. */
export const readAhead = (stateFile) => states.set(stateFile, readJson(stateFile));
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

/** Holds, in a checkout, which scripts wrote the saved state there. */
export const SCRIPTS_FILE = ".dev/typecheck/scripts";

/** One id for the typecheck scripts in a folder. Other scripts cannot use what these saved. */
export function typecheckScripts(dir) {
  return ["", "-program", "-names", "-globals", "-installs"]
    .map((part) => contentId(path.join(dir, `fork-typecheck${part}.mjs`)))
    .join();
}

/** A module's path without what a specifier leaves out: extension, platform suffix, `/index`. */
function moduleName(file) {
  return file
    .replace(/(\.d)?\.[cm]?[jt]sx?$/, "")
    .replace(/\.(web|native|electron|ios|android)$/, "")
    .replace(/\/index$/, "");
}

const WITHOUT_ENDING = [
  "",
  ".ts",
  ".tsx",
  ".d.ts",
  ".mts",
  ".d.mts",
  ".js",
  ".jsx",
  ".mjs",
  "/index.ts",
  "/index.tsx",
  "/index.js",
];

/** The files an imported path can mean, in the compiler's order. */
function candidatesFor(target) {
  const script = /^(.*)\.([cm]?)(jsx?)$/.exec(target);
  if (!script) return WITHOUT_ENDING.map((end) => target + end);
  // The compiler takes a script's types, when it has some beside it, before the script. Those of
  // `x.mjs` are in `x.mts` or `x.d.mts`: an `x.ts` beside it is another file.
  const [, base, kind] = script;
  const types = kind ? [`.${kind}ts`, `.d.${kind}ts`] : [".ts", ".tsx", ".d.ts"];
  return [...types.map((end) => base + end), target];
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

/** Adds to `loads` all that its files' declarations mention, and to `needed` their `needs`. */
function followDeclarations(files, { needed, loads }) {
  for (const file of needed) loads.add(file);
  // Both sets grow while the loop runs.
  for (const file of loads) {
    const { sees = [], needs = [] } = files[file] ?? {};
    for (const next of sees) loads.add(next);
    for (const next of needs) {
      needed.add(next);
      loads.add(next);
    }
  }
}

function setAsk(entry, field, ask) {
  const text = `${ask}`;
  if (text) entry[field] = text;
  else delete entry[field];
}

/** A function that lists what a file of a run imports, once each. */
function referencesOf({ info, names }) {
  const lists = new Map((info.referencedMap ?? []).map(([id, list]) => [names[id - 1], list]));
  return (file) => [
    ...new Set((info.fileIdsList?.[lists.get(file) - 1] ?? []).map((id) => names[id - 1])),
  ];
}

/** The codes of what kept a file's declaration from being written, by file. */
function inexactIn({ info, names }) {
  return new Map(
    (info.emitDiagnosticsPerFile ?? []).map(([id, list]) => [
      names[id - 1],
      new Set(list.map(({ code }) => String(code))),
    ]),
  );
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
/** Stands for what `declare module "x"` blocks add to an installed package. */
const additionsTo = (specifier) => `module ${/^(?:@[^/]+\/)?[^/]+/.exec(specifier)?.[0]}`;

const otherDeclarations = new Map();
/**
 * Another package's declaration as `{ id, declaration }`. That package was checked before the ones
 * that use it, so the file stays as it is; the biggest one has 5 MB and seven readers.
 */
function otherDeclaration(at) {
  let known = otherDeclarations.get(at);
  if (!known) {
    const id = contentId(at);
    if (id === null) return { id };
    known = { id, declaration: new Declaration(readFileSync(at, "utf8")) };
    otherDeclarations.set(at, known);
  }
  return known;
}

/** Adds to what every file sees, imported or not. */
const addsAmbientTypes = (text) => /\bdeclare\s+(global\b|module\s+["'])/.test(text);

/** `ambient` and `words` of a file's entry. */
function globalsOf({ text, declared, isOwn, isGlobal }) {
  if (isGlobal && !isModule(text)) return { ambient: "file" };
  if (!addsAmbientTypes(text)) return {};
  const words = isOwn && declared?.globalWords;
  if (words) return { ambient: "block", words };
  const extended = packagesAddedTo(text);
  return extended ? { ambient: "block", extends: extended } : { ambient: "block" };
}

/**
 * The part of a source that says what it exports: first lines, whole types, the members of classes
 * and whole exported constants. Not function bodies, whose types can still leak out.
 */
export function surfaceOf(source) {
  const lines = [];
  let depth = 0;
  for (const line of source.split("\n")) {
    const indent = line.search(/\S/);
    if (indent === 0 && /^[\w@]/.test(line)) {
      if (/^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?class\b/.test(line)) {
        depth = 2;
      } else if (/^(?:export\s+)?(?:declare\s+)?(?:interface|type|enum|const enum)\b/.test(line)) {
        depth = Infinity;
      } else if (/^export\b/.test(line)) {
        depth = /\bfunction\b|=>\s*\{?$/.test(line) ? 0 : Infinity;
      } else {
        depth = line.startsWith("import") ? Infinity : -1;
      }
    }
    if (indent !== -1 && indent <= depth) lines.push(line);
  }
  return lines.join("\n");
}

const surfaceId = (source) => sha1(surfaceOf(source)).slice(0, 12);

const isModule = (text) => /^\s*(import|export)\b/m.test(text);

/** Whether a text imports, or refers to, something `isMeant` says yes to. */
function mentions(text, isMeant) {
  const references = [...text.matchAll(/\/\/\/\s*<reference types="([^"]+)"/g)].map((it) => it[1]);
  return [...specifiersIn(text), ...references].some(isMeant);
}

/** The specifiers that lead somewhere else, or nowhere, with other `paths`. */
function changedPaths(before, after) {
  return [...new Set([...Object.keys(before), ...Object.keys(after)])].filter(
    (specifier) => before[specifier]?.[0] !== after[specifier]?.[0],
  );
}

/**
 * What a file's change means for others. A changed global block counts as the words it had and
 * has, or as a change to everything when it holds more than words.
 */
function changedNames(before, after) {
  const names = changedParts(before?.parts, after.parts);
  if (!names.has(AMBIENT) && before?.ambient === after.ambient) return names;
  if ([before, after].some((entry) => entry?.ambient && !entry.words)) {
    return names.add(ALL).add(AMBIENT);
  }
  names.delete(AMBIENT);
  for (const word of [...(before?.words ?? []), ...(after.words ?? [])]) names.add(GLOBAL + word);
  return names;
}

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
 *   ambient  it adds global types: "block" in a `declare` block, "file" when the whole file is
 *            global. Every run loads it, unless it has `words` or `extends`
 *   words    all words its global blocks declare; only runs that have one of them load it
 *   extends  it only adds to these installed packages; only runs that load one of them load it
 *   needs    the files with `words` that it, or its declaration, mentions a word of
 *   asks     what its declaration asks for of the installed global files (see InstalledGlobals)
 *   brings   what the installed packages it imports ask for
 *   source   its declaration is not exact: other files' checks load its source instead
 *   hides    private members whose types its declaration drops
 *   exposed  another file reads one of those, so it counts as `source`
 *   broad    its declaration is only exact with the sources of everything it imports loaded
 *   surface  a hash of the part of its source that says what it exports
 *   errors   what the last check of it said
 * }
 */
export class TypeProgram {
  constructor(options) {
    const { root, packageDir, config, stateDir, otherPaths, configKey, idOf, runTsgo } = options;
    /** What decides what is installed (see fork-typecheck-installs.mjs). */
    this.installs = options.installs;
    /** Stop after the first run that finds errors. */
    this.bail = options.bail ?? false;
    Object.assign(this, {
      root,
      packageDir,
      config,
      stateDir,
      otherPaths,
      configKey,
      idOf: (file) =>
        isOtherPackageType(file) ? otherDeclaration(path.join(root, file)).id : idOf(file),
      runTsgo,
    });
    this.showTsgoConfig = options.showTsgoConfig;
    /** The folder with the compiler's own declarations. */
    this.libDir = options.libDir;
    // Any value that changes when the declarations of the packages this one imports do.
    this.otherTypesId = options.otherTypesId;
    this.dir = path.join(root, stateDir);
    this.types = `${stateDir}/types`;
    this.stateFile = path.join(this.dir, "program.json");
    this.changesFile = path.join(this.dir, "changes.json");
    /** Files whose entries differ from the ones in `stateFile`. */
    this.touched = new Set();
    /** The texts of files that are being written, from before that. */
    this.unfinished = new Map();
    /** When git listed the files, and the ids of what was read of files edited after that. */
    this.started = options.started;
    this.edited = new Map();
    this.state = existsSync(this.stateFile) ? this.load() : null;
    this.installed = this.state && new InstalledGlobals(this.state.globals);
  }

  /** The saved state, or null when it is from another config or another version of this script. */
  load() {
    const { names, files, ...state } = states.get(this.stateFile) ?? readJson(this.stateFile);
    states.delete(this.stateFile);
    if (state.configKey !== this.configKey) return null;
    const name = (index) => names[index];
    for (const entry of Object.values(files)) {
      entry.refs = entry.refs.map(name);
      entry.sees = entry.sees.map(name);
    }
    const later = existsSync(this.changesFile) ? readJson(this.changesFile) : null;
    if (later?.version !== state.version) return { ...state, files };
    for (const [file, entry] of Object.entries(later.files)) {
      this.touched.add(file);
      if (entry) files[file] = entry;
      else delete files[file];
    }
    return { ...state, ...later, files };
  }

  /** After a small change only the entries it touched are written. */
  save() {
    const { files, ...state } = this.state;
    if (state.version && this.touched.size <= FEW_CHANGES) {
      const entries = [...this.touched].map((file) => [file, files[file] ?? null]);
      // Only a check of the whole program changes these two.
      const { installed: _installed, globals: _globals, ...changing } = state;
      writeJson(this.changesFile, { ...changing, files: Object.fromEntries(entries) });
      return;
    }
    const indexes = new Map();
    const index = (name) => {
      if (!indexes.has(name)) indexes.set(name, indexes.size);
      return indexes.get(name);
    };
    const packed = Object.entries(files).map(([file, entry]) => [
      file,
      { ...entry, refs: entry.refs.map(index), sees: entry.sees.map(index) },
    ]);
    this.state.version = randomUUID();
    this.touched.clear();
    const version = this.state.version;
    writeJson(this.stateFile, {
      ...state,
      version,
      names: [...indexes.keys()],
      files: Object.fromEntries(packed),
    });
    rmSync(this.changesFile, { force: true });
  }

  /** `rootNames` is any value that changes when a file is added to or removed from the repo. */
  async check(rootNames) {
    this.cleanUp();
    const outside = this.state && this.outsideChanges();
    if (!outside) return this.checkWhole(rootNames);
    const { changed, reached } = this.findChanges(rootNames, outside);
    return this.checkFiles(changed, reached);
  }

  /**
   * Checks everything but `files`, which are being written meanwhile; the next `check` has the last
   * word. Returns a function that does it, so that the texts are read before the writing starts.
   */
  checkWithout(files) {
    this.unfinished = new Map(
      files.map((file) => [file, readFileSync(path.join(this.root, file), "utf8")]),
    );
    return async (rootNames) => {
      await this.check(rootNames);
      this.unfinished = new Map();
    };
  }

  /** A deleted file, which the program still lists while its users are looked up, is empty. */
  sourceOf(file) {
    const text = this.unfinished.get(file);
    if (text !== undefined) return text;
    return this.idOf(file) === null ? "" : readFileSync(path.join(this.root, file), "utf8");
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
    const result = await this.runTsgo(["-p", file], { isWhole: true });
    const { errors, rest: others } = parseErrors(result.output);
    // `heavy` says on the same output that it waits for a turn.
    const rest = others.filter((line) => !line.startsWith("heavy: "));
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
      globals: null,
      pending: [],
      installs: this.installs,
      otherPaths: this.otherPaths,
    };
    keepLockfile(this.root);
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
    this.readInstalled({ info, names, isLib });
    this.absorb({ info, names, errors, checked });
    this.expose(checked);
    rmSync(buildInfo);
    this.save();
    return this.report();
  }

  /**
   * The files that see another installed package, or another file behind another package's name:
   * `reached` import it, and `retold` pass it on in their declaration. Null when that is every file.
   */
  outsideChanges() {
    const { state } = this;
    const outside = { reached: new Set(), retold: new Set() };
    const packages = changedPackages(this.root, state.installs, this.installs);
    if (!packages) return null;
    const isGlobal = (file) => isInstalled(file) && packages.has(packageAt(file));
    if (packages.size > 0 && state.installed.some(isGlobal)) return null;
    const moved = changedPaths(state.otherPaths, this.otherPaths);
    if (JSON.stringify(state.installs) !== JSON.stringify(this.installs)) keepLockfile(this.root);
    state.installs = this.installs;
    state.otherPaths = this.otherPaths;
    if (packages.size + moved.length === 0) return outside;

    // The globals are only written with the whole state.
    delete state.version;
    this.installed.forget(packages);
    const { roots: _roots, ...config } = this.showConfig();
    state.config = config;
    const isMeant = (specifier) =>
      packages.has(packageAt(`node_modules/${packageOf(specifier)}`)) ||
      moved.some((name) =>
        name.includes("*") ? specifier.startsWith(name.split("*")[0]) : specifier === name,
      );
    for (const [file, entry] of Object.entries(state.files)) {
      const isOther = isOtherPackageType(file);
      if (this.idOf(file) === null || !(SOURCE.test(file) || isOther)) continue;
      // An import that was not found can be there now.
      if (entry.errors || (!isOther && mentions(this.sourceOf(file), isMeant))) {
        outside.reached.add(file);
      }
      const declaration = this.locate(file, { asSource: entry.source });
      if (!mentions(readFileSync(declaration, "utf8"), isMeant)) continue;
      outside.retold.add(file);
      if (isOther) entry.asks = "?";
    }
    return outside;
  }

  /**
   * Compares the repo with the state. `changed` files need a check; `reached` ones too, because a
   * file they can see changed without needing a check of its own, or is gone.
   */
  findChanges(rootNames, outside) {
    const { files } = this.state;
    const changed = new Set();
    const gone = [];
    const sameOtherTypes = this.state.otherTypesId === this.otherTypesId;
    this.state.otherTypesId = this.otherTypesId;
    for (const [file, entry] of Object.entries(files)) {
      if (sameOtherTypes && isOtherPackageType(file)) continue;
      if (this.unfinished.has(file)) continue;
      const id = this.idOf(file);
      if (id === null) gone.push(file);
      else if (id !== entry.id) changed.add(file);
    }
    const reshaped = this.updateDeclarations(changed);
    for (const file of [...outside.retold, ...gone]) reshaped.set(file, new Set([ALL]));
    const reached = new Set([...outside.reached, ...this.affectedBy(reshaped)]);
    for (const file of gone) {
      reached.delete(file);
      rmSync(this.locate(file), { force: true });
      rmSync(this.locate(file, { asSource: true }), { force: true });
      delete files[file];
      this.touched.add(file);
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
    const { id, declaration } = otherDeclaration(path.join(this.root, file));
    const { text, parts } = declaration;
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
      entry.id = id;
      entry.parts = parts;
      entry.sees = mentionedFiles({ text, file, references, paths });
      setAsk(entry, "asks", this.installed.ask(text, declaration).add(Ask.from(entry.asks)));
      this.touched.add(file);
    }
    return { isKnown, parts: changedParts(before, parts) };
  }

  /** Adds the repo files `file` imports that the program does not have yet, and theirs. */
  addImports(file, added) {
    if (!SOURCE.test(file) || isOtherPackageType(file)) return;
    const text = readFileSync(path.join(this.root, file), "utf8");
    for (const specifier of specifiersIn(text)) {
      const target = resolveSpecifier(specifier, file, this.state.config.paths);
      if (target === null || isInstalled(target) || isOtherPackageType(target)) continue;
      const found = candidatesFor(target).find((name) =>
        statSync(path.join(this.root, name), { throwIfNoEntry: false })?.isFile(),
      );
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
      for (const target of [...resolve(specifier), additionsTo(specifier)]) {
        for (const name of changes.get(target) ?? []) names.add(name);
      }
      return names;
    };
  }

  /** A function that reads a file's declaration, once. */
  declarationReader() {
    const { files } = this.state;
    const declarations = new Map();
    return (file) => {
      if (isOtherPackageType(file)) return otherDeclaration(path.join(this.root, file)).declaration;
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
  }

  /** The files that use one of the changed names. `changed` maps files to those names. */
  affectedBy(changed) {
    if (changed.size === 0) return [];
    const { files } = this.state;
    const isEverywhere = (file, names) =>
      files[file]?.ambient && (files[file].ambient === "file" || names.has(ALL));
    for (const [file, names] of changed) {
      if (isEverywhere(file, names) || names.has(AMBIENT)) return Object.keys(files);
    }
    const seenBy = reversed(files, "sees");
    const declarationOf = this.declarationReader();
    const affected = new Set();
    /** Words and modules of global blocks whose users are in `affected`. */
    const followed = new Set();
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
      // A whole file is also what a deleted one counts as, which has no declaration to read.
      const isPart = files[file] && names.size > 0 && !names.has(ALL);
      grow(file, isPart ? declarationOf(file).spread(names, { isDiff: true }) : names);
    }
    /** Adds the users of the changed parts of a file's global blocks to `reached`. */
    const followGlobals = (file, names, reached) => {
      const own = [...names].filter((name) => name.startsWith(GLOBAL));
      if (!names.has(AMBIENT) && own.length === 0) return;
      const globals = declarationOf(file).globalsUsing(names);
      for (const name of own) globals.words.add(name.slice(GLOBAL.length));
      const isNew = (name) => !followed.has(name);
      const words = new Set([...globals.words].filter(isNew));
      const modules = [...globals.modules].map(additionsTo).filter(isNew);
      for (const name of [...words, ...modules]) followed.add(name);
      for (const module of modules) grow(module, [ALL]);
      for (const user of this.usersOfGlobals(words, modules)) {
        affected.add(user);
        reached.add(user);
        const using = declarationOf(user).spread(words);
        if (using.size > words.size || using.has(ALL)) grow(user, using);
      }
    };
    for (let file = queue.shift(); file !== undefined; file = queue.shift()) {
      const names = changes.get(file);
      if (isEverywhere(file, names)) return Object.keys(files);
      const reached = new Set(seenBy.get(file));
      followGlobals(file, names, reached);
      for (const next of reached) {
        // Another package has deleted a file without one. It counts as changed already.
        const declaration = declarationOf(next);
        if (declaration) grow(next, declaration.receive(this.changesSeenBy(next, changes)));
      }
    }
    for (const user of this.usersOf(changes)) affected.add(user);
    return [...affected];
  }

  /** The sources that mention one of `words`, or import from a module with changed additions. */
  usersOfGlobals(words, modules) {
    if (words.size + modules.length === 0) return [];
    const either = [...words].map((word) => word.replaceAll("$", "\\$")).join("|");
    const mention = new RegExp(`(?<![\\w$])(?:${either})(?![\\w$])`);
    const added = (from) => new Set(modules.includes(additionsTo(from)) ? [ALL] : []);
    return Object.keys(this.state.files).filter((file) => {
      if (!SOURCE.test(file) || isOtherPackageType(file)) return false;
      const text = this.sourceOf(file);
      return (words.size > 0 && mention.test(text)) || usesChanged(text, added);
    });
  }

  /** The sources that use one of the changed names of a file they import. */
  usersOf(changes) {
    const importersOf = reversed(this.state.files, "refs");
    const affected = new Set();
    for (const file of changes.keys()) {
      for (const next of importersOf.get(file) ?? []) {
        if (affected.has(next) || !SOURCE.test(next) || isOtherPackageType(next)) continue;
        if (usesChanged(this.sourceOf(next), this.changesSeenBy(next, changes))) affected.add(next);
      }
    }
    return [...affected];
  }

  /** A guess from the text. When it is wrong, the importers are checked in a run of their own. */
  canHaveNewTypes(file) {
    if (!SOURCE.test(file) || isOtherPackageType(file) || this.unfinished.has(file)) return true;
    return surfaceId(this.sourceOf(file)) !== this.state.files[file]?.surface;
  }

  async checkFiles(changed, reached) {
    const { state } = this;
    // Also new files, which have no entry before their first check.
    const stillThere = state.pending.filter((file) => this.idOf(file) !== null);
    const pending = new Set([...changed, ...reached, ...stillThere]);
    const retyped = new Set([...changed].filter((file) => this.canHaveNewTypes(file)));
    const importers = Object.keys(state.files).filter((file) =>
      state.files[file].refs.some((ref) => retyped.has(ref)),
    );
    if (importers.length <= CHECK_WITH_CHANGE) for (const file of importers) pending.add(file);
    if (pending.size > 0) this.linkInstalls([...pending]);
    const isLeft = (file) => !this.unfinished.has(file);
    const hasErrors = (file) => state.files[file]?.errors;
    for (let left = [...pending].filter(isLeft); left.length > 0; ) {
      state.pending = [...pending];
      this.save();
      const batch = left.slice(0, BATCH_FILES);
      const { failure, reshaped } = await this.checkBatch(batch);
      if (failure) return failure;
      for (const file of batch) pending.delete(file);
      const batched = new Set(batch);
      // Files in the same run already saw each other's new types.
      for (const file of this.affectedBy(reshaped)) if (!batched.has(file)) pending.add(file);
      left = [...pending].filter(isLeft);
      if (this.bail && left.length > 0 && batch.some(hasErrors)) {
        state.pending = left;
        this.save();
        const { output } = this.report();
        return { ok: false, output: `${output}stopped here, ${left.length} files not checked\n` };
      }
    }
    state.pending = [...pending];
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

  /** Writes the config of a run that loads `batch` as source. */
  writePart(batch, { everything }) {
    const { config, files, installed, pending } = this.state;
    const broad = batch.filter((file) => files[file]?.broad);
    // A new file has no declaration before its own turn, and a file before it can import it.
    const added = pending.filter((file) => !files[file] && !this.unfinished.has(file));
    const sources = [...new Set([...batch, ...added, ...this.importsOf(broad)])];
    writeJson(path.join(this.dir, "sources.json"), sources);
    for (const file of sources) this.copyIn(file);
    const inTypes = (file) =>
      isInstalled(file) || isOtherPackageType(file) ? file : `${this.types}/${file}`;
    const needed = everything ? null : this.globalsFor(sources);
    const ambient = Object.keys(files).filter(
      (file) => files[file].ambient && !batch.includes(file) && (!needed || needed.has(file)),
    );
    return this.writeConfig("part", {
      paths: Object.fromEntries(
        Object.entries(config.paths).map(([name, targets]) => [name, targets.map(inTypes)]),
      ),
      // Global types first and in the order the whole program loads them. The order decides which
      // `setTimeout` wins, Node's or React Native's.
      files: [
        ...installed
          .filter((name) => !needed || needed.has(name))
          .map((name) => path.join(this.root, name)),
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
  }

  /** One run; `names` are the files it loaded and `back` gives a loaded file's name in the repo. */
  async runPart(batch, everything) {
    const { files } = this.state;
    const { file, buildInfo } = this.writePart(batch, { everything });
    rmSync(path.join(this.dir, "emit"), { recursive: true, force: true });
    const result = await this.runTsgo(["-p", file], { isSmall: batch.length <= SMALL_BATCH });
    const { errors, rest } = parseErrors(result.output);
    if (rest.length > 0 || (!result.ok && errors.length === 0) || !existsSync(buildInfo)) {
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
    const inexact = inexactIn({ info, names });
    // A source that stands in for its declaration cannot be written out in the whole program either.
    const tells = ({ file: at, code }) => {
      const name = back(path.resolve(this.root, this.packageDir, at));
      if (isOtherPackageType(name)) return false;
      return batch.includes(name) || !inexact.get(name)?.has(code);
    };
    if (!everything && (errors.some(tells) || this.lacksGlobals({ info, names, batch }))) {
      this.cleanUp();
      return this.runPart(batch, true);
    }
    return { info, names, errors, back };
  }

  async checkBatch(batch) {
    const { config, files } = this.state;
    const { failure, info, names, errors, back } = await this.runPart(
      batch,
      this.isBigOrFailing(batch),
    );
    if (failure) {
      this.cleanUp();
      return { failure };
    }
    if (config.reportsDeclarationErrors) {
      // A type can be too long to write out when it is made from other declarations, and not when it
      // is made from their sources. Only the second kind is an error.
      const inexact = (info.emitDiagnosticsPerFile ?? []).map(([id]) => names[id - 1]);
      const retry = inexact.filter(
        (name) => files[name] && !files[name].broad && batch.includes(name),
      );
      for (const name of retry) {
        files[name].broad = true;
        this.touched.add(name);
      }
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
    const failing = batch.filter((name) => files[name].errors?.some((it) => it.includes(PRIVATE)));
    if (this.expose(batch) + this.expose(failing, { loose: true }) === 0) return { reshaped };
    const again = await this.checkBatch(batch);
    for (const [name, parts] of again.reshaped ?? []) {
      reshaped.set(name, new Set([...parts, ...(reshaped.get(name) ?? [])]));
    }
    return { failure: again.failure, reshaped };
  }

  /** The files with `words` that a text has a word of. */
  globalsIn(text) {
    if (!this.globals) {
      this.globals = new Map();
      for (const [file, { words }] of Object.entries(this.state.files)) {
        for (const word of words ?? []) {
          this.globals.set(word, [...(this.globals.get(word) ?? []), file]);
        }
      }
    }
    return new Set(wordsIn(text, this.globals).flatMap((word) => this.globals.get(word)));
  }

  /** Runs that load all global types: many files need most, and an error means a second run. */
  isBigOrFailing(batch) {
    return batch.length > SMALL_BATCH || batch.some((file) => this.state.files[file]?.errors);
  }

  /**
   * The files with global types that a run of `sources` needs, installed ones and this program's.
   * `importsOf(source)` is what a source imports and what the packages among that ask for.
   */
  globalsFor(sources, importsOf = (source) => this.state.files[source]) {
    const { files } = this.state;
    const entries = Object.entries(files);
    const extending = entries.filter(([, entry]) => entry.extends);
    const needed = new Set(
      entries.filter(([, it]) => it.ambient && !it.words && !it.extends).map(([file]) => file),
    );
    const loads = new Set(needed);
    const asks = [];
    for (const source of sources) {
      if (!SOURCE.test(source) || isOtherPackageType(source)) continue;
      const text = readFileSync(path.join(this.root, source), "utf8");
      const { refs = [], brings } = importsOf(source) ?? {};
      asks.push(this.installed.ask(text), Ask.from(brings));
      for (const file of refs) loads.add(file);
      for (const file of this.globalsIn(text)) needed.add(file);
    }
    // A source loads what it imports, not what its declaration mentions.
    const others = Object.fromEntries(entries.filter(([file]) => !sources.includes(file)));
    let chosen;
    for (let before = -1; before !== needed.size; ) {
      before = needed.size;
      followDeclarations(others, { needed, loads });
      for (const file of loads) asks.push(Ask.from(others[file]?.asks));
      chosen = this.installed.choose(asks);
      const isLoaded = (name) => this.installed.hasPackage(chosen.total, name);
      for (const [file, entry] of extending) if (entry.extends.some(isLoaded)) needed.add(file);
    }
    if (chosen.total.isUnknown) for (const file of this.state.installed) needed.add(file);
    for (const file of chosen.files) needed.add(file);
    return needed;
  }

  /** Whether the files a run turned out to load use global types it did not have. */
  lacksGlobals({ info, names, batch }) {
    const { files } = this.state;
    const loaded = new Set(names);
    const refsOf = referencesOf({ info, names });
    const needed = this.globalsFor(batch, (source) => {
      const refs = refsOf(source);
      const text = readFileSync(path.join(this.root, source), "utf8");
      return {
        refs: refs.filter((name) => !isInstalled(name)),
        brings: `${this.installed.askOfImports(importedBy(text, refs.filter(isInstalled)))}`,
      };
    });
    return [...needed].some((file) => !loaded.has(file) && (isInstalled(file) || files[file]));
  }

  /** Learns what the installed files with global types declare, and who asks for them. */
  readInstalled({ info, names, isLib }) {
    const { state } = this;
    const texts = new Map();
    const read = (name) => {
      let text = texts.get(name);
      if (text === undefined) {
        text = readFileSync(path.join(this.root, name), "utf8");
        texts.set(name, text);
      }
      return text;
    };
    const refsOf = referencesOf({ info, names });
    state.installed = names.filter(
      (name, index) =>
        !isLib(index) &&
        isInstalled(name) &&
        (info.fileInfos[index].affectsGlobalScope || addsAmbientTypes(read(name))),
    );
    const own = names.filter((name, index) => !isLib(index) && !isInstalled(name));
    this.installed = InstalledGlobals.build({
      roots: state.installed,
      read,
      references: (name) => refsOf(name).filter(isInstalled),
      direct: [...new Set(own.flatMap(refsOf).filter(isInstalled))],
      libs: names
        .filter((name, index) => isLib(index))
        .map((name) => path.join(this.libDir, path.basename(name)))
        .filter(existsSync)
        .map((file) => readFileSync(file, "utf8")),
      targets: own.flatMap((name) =>
        SOURCE.test(name) ? (packagesAddedTo(read(name)) ?? []) : [],
      ),
    });
    state.globals = this.installed.saved;
  }

  /** Fills in `needs`: for `checked`, or for all files when `words` changed. */
  updateNeeds(checked) {
    const { files } = this.state;
    for (const file of checked) {
      const entry = files[file];
      // Another package was checked without this one's globals.
      if (!SOURCE.test(file) || isOtherPackageType(file)) continue;
      const text = readFileSync(this.locate(file, { asSource: entry.source }), "utf8");
      const needs = [...this.globalsIn(text)].filter((name) => name !== file);
      if (needs.join("\n") === (entry.needs ?? []).join("\n")) continue;
      if (needs.length > 0) entry.needs = needs;
      else delete entry.needs;
      this.touched.add(file);
    }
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
        const described = this.describe(file, {
          refs: entry.refs,
          brings: entry.brings,
          isExact: true,
          exposed: true,
        });
        files[file] = { ...entry, ...described };
        this.touched.add(file);
        this.updateNeeds([file]);
        exposed += 1;
      }
    }
    return exposed;
  }

  errorsByFile(errors, inexact) {
    const errorsOf = new Map();
    for (const { file, at, code, text } of errors) {
      const name = path.posix.join(this.packageDir, file);
      // Another package's source, here because its declaration is not exact, was checked with that
      // package's settings. This one's can be stricter, and its plain check reads no source of it.
      if (isOtherPackageType(name)) continue;
      // The package's own check writes no declarations, so it does not report these.
      if (!this.state.config.reportsDeclarationErrors && inexact.get(name)?.has(code)) continue;
      errorsOf.set(name, [
        ...(errorsOf.get(name) ?? []),
        `${file}(${at}): error TS${code}: ${text}`,
      ]);
    }
    return errorsOf;
  }

  /** Records what a run said about `checked`; returns the names that changed, per file. */
  absorb({ info, names, errors, checked }) {
    const { files } = this.state;
    const index = new Map(names.map((name, position) => [name, position]));
    const refsOf = referencesOf({ info, names });
    const inexact = inexactIn({ info, names });
    const errorsOf = this.errorsByFile(errors, inexact);
    const reshaped = new Map();
    const wordsOf = () => JSON.stringify(checked.map((file) => files[file]?.words));
    const wordsBefore = wordsOf();
    for (const file of checked) {
      const previous = files[file];
      const refs = refsOf(file);
      const entry = this.describe(file, {
        refs: refs.filter((name) => !isInstalled(name)),
        packages: refs.filter(isInstalled),
        isExact: !inexact.has(file),
        isGlobal: info.fileInfos[index.get(file)]?.affectsGlobalScope === true,
        exposed: previous?.exposed,
      });
      if (errorsOf.has(file)) entry.errors = errorsOf.get(file);
      files[file] = entry;
      this.touched.add(file);
      if (previous?.broad) entry.broad = true;
      const changed = changedNames(previous, entry);
      if (changed.size > 0) reshaped.set(file, changed);
    }
    const isSame = wordsOf() === wordsBefore;
    if (!isSame) this.globals = null;
    this.updateNeeds(isSame ? checked : Object.keys(files));
    return reshaped;
  }

  /**
   * A file's entry in the state, from the declaration a run just wrote. `packages` are the installed
   * files it refers to; without them, `brings` is what those ask for.
   */
  describe(file, { refs, packages, brings, isExact, isGlobal, exposed }) {
    const declaration = this.locate(file);
    const usesSource = exposed || !isExact || (SOURCE.test(file) && !existsSync(declaration));
    let text = readFileSync(usesSource ? path.join(this.root, file) : declaration, "utf8");
    const { paths } = this.state.config;
    const isText = !usesSource && SOURCE.test(file);
    const isOwn = isText && !DECLARATION.test(file);
    const marked = isOwn ? markPrivates(text) : { text, hides: [] };
    let declared = isText ? this.declarationIn(file, marked.text) : null;
    const short = isOwn ? shortened(declared) : text;
    if (short !== marked.text) declared = new Declaration(short);
    if (short !== text) {
      text = short;
      writeFileSync(declaration, text);
    }
    const entry = {
      id: this.checkedId(file),
      parts: declared?.parts ?? { [ALL]: sha1(text) },
      refs,
      sees: usesSource ? refs : mentionedFiles({ text, file, references: refs, paths }),
      ...globalsOf({ text, declared, isOwn, isGlobal }),
    };
    if (isOwn) entry.surface = surfaceId(this.sourceOf(file));
    if (marked.hides.length > 0) entry.hides = marked.hides;
    if (SOURCE.test(file)) this.describeAsks(entry, file, { text, declared, packages, brings });
    if (exposed) entry.exposed = true;
    if (usesSource) {
      entry.source = true;
      this.copyIn(file);
      rmSync(declaration, { force: true });
    }
    return entry;
  }

  /** Fills in `asks` and `brings`; `text` is what other files' checks load of it. */
  describeAsks(entry, file, { text, declared, packages, brings }) {
    const { installed } = this;
    const asks = installed.ask(text, declared ?? {});
    if (packages) {
      const source = readFileSync(path.join(this.root, file), "utf8");
      setAsk(entry, "brings", installed.askOfImports(importedBy(source, packages)));
      asks.add(installed.askOfImports(importedBy(text, packages)));
    } else {
      setAsk(entry, "brings", Ask.from(brings));
      asks.add(Ask.from(brings));
    }
    setAsk(entry, "asks", asks);
  }

  declarationIn(file, text) {
    if (isOtherPackageType(file)) return otherDeclaration(this.locate(file)).declaration;
    return new Declaration(text);
  }

  copyIn(file) {
    if (isOtherPackageType(file)) return;
    const target = this.locate(file, { asSource: true });
    mkdirSync(path.dirname(target), { recursive: true });
    copyFileSync(path.join(this.root, file), target);
    if (this.isBeingEdited(file)) this.edited.set(file, contentId(target));
  }

  /** Git listed the files before this check started, so an edit after that is not in their ids. */
  isBeingEdited(file) {
    const { mtimeMs } = statSync(path.join(this.root, file), { throwIfNoEntry: false }) ?? {};
    return !(mtimeMs < this.started - CLOCK_STEP);
  }

  /** The id of what this check read, also when the file was edited, or edited back, meanwhile. */
  checkedId(file) {
    if (isOtherPackageType(file) || this.unfinished.has(file) || !this.isBeingEdited(file)) {
      return this.idOf(file);
    }
    const id = this.edited.get(file) ?? contentId(path.join(this.root, file));
    this.edited.set(file, id);
    return id;
  }

  /** Whether something that was checked is not what git listed. */
  get hasEdits() {
    return [...this.edited].some(([file, id]) => id !== this.idOf(file));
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

  report() {
    const errors = Object.values(this.state.files).flatMap((entry) => entry.errors ?? []);
    return { ok: errors.length === 0, output: errors.map((error) => `${error}\n`).join("") };
  }
}
