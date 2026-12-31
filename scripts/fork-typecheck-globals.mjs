// Fork-only (Khang5687/paseo); never upstreamed.
// Which installed declaration files a small run can do without. Used by fork-typecheck-program.mjs.
//
// A package can add types to every file, or to another package, without being imported. The whole
// program loads all such files, about 200 with what they import in turn, which is most of what a
// small run would read. Such a file is left out while nothing the run loads mentions a name it
// declares. What that gets wrong shows as an error about something that does not exist, and a run
// with an error is repeated with all of them.
import { allWordsIn, specifiersIn, withoutComments } from "./fork-typecheck-names.mjs";

/** Node's own types. They are one block of files, and nearly every run needs them. */
const NODE_TYPES = /(^|\/)node_modules\/@types\/node\//;
const LIB_NAMES =
  /^(?:declare\s+)?(?:interface|type|class|enum|namespace|var|let|const|function)\s+([\w$]+)/gm;
const TOKENS = /"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`|[\w$]+|[^\s\w$]/g;
const DECLARES = new Set(
  "interface type class enum namespace module function const let var".split(" "),
);
const OPEN = new Set(["{", "(", "["]);
const CLOSE = new Set(["}", ")", "]"]);
const isQuoted = (token = "") => /^["'`]/.test(token);

/**
 * What a declaration file declares for others, or null when it has a layout this does not know.
 * `modules` are the ones a script declares, for files that import them. Each of `additions` has the
 * `names` it declares, or adds to, for every file or, with `to`, for users of one module. Names in
 * `empty` get an interface without members, which adds nothing to one that exists.
 */
export function globalParts(text) {
  const tokens = withoutComments(text).match(TOKENS) ?? [];
  const isModule = hasTopLevelImport(tokens);
  const everywhere = { names: [], empty: new Set() };
  const parts = { additions: [everywhere], modules: [] };
  /** What a `{` after the tokens before `at` opens: the names in it, or null when they are its own. */
  const opened = (at) => {
    if (tokens[at - 1] === "global") return everywhere;
    if (tokens[at - 2] !== "module" || !isQuoted(tokens[at - 1])) return null;
    const to = tokens[at - 1].slice(1, -1);
    if (isModule) {
      const added = { to, names: [], empty: new Set() };
      parts.additions.push(added);
      return added;
    }
    parts.modules.push(to);
    return null;
  };
  const around = [isModule ? null : everywhere];
  for (const [at, token] of tokens.entries()) {
    if (OPEN.has(token)) around.push(token === "{" ? opened(at) : null);
    else if (CLOSE.has(token)) around.pop();
    else if (DECLARES.has(token) && /^[\w$]/.test(tokens[at + 1] ?? "")) {
      const name = tokens[at + 1];
      const isForAll = token === "namespace" && tokens[at - 1] === "as";
      const adds = isForAll ? everywhere : around.at(-1);
      adds?.names.push(name);
      if (token === "interface" && tokens[at + 2] + tokens[at + 3] === "{}") adds?.empty.add(name);
    }
    if (around.length === 0) return null;
  }
  return around.length === 1 ? parts : null;
}

function hasTopLevelImport(tokens) {
  let depth = 0;
  for (const token of tokens) {
    if (OPEN.has(token)) depth += 1;
    else if (CLOSE.has(token)) depth -= 1;
    else if (depth === 0 && (token === "import" || token === "export")) return true;
  }
  return false;
}

export const packageOf = (specifier) => /^(?:@[^/]+\/)?[^/]+/.exec(specifier)?.[0];
/** The package a file belongs to; `@types/a__b` has the types of `@a/b`. */
export const packageAt = (file) =>
  packageOf(file.slice(file.lastIndexOf("node_modules/") + 13))
    .replace(/^@types\/(.+)__/, "@$1/")
    .replace(/^@types\//, "");

/** The packages a file adds to, or null when that is not all its global parts do. */
export function packagesAddedTo(text) {
  if (!text.includes("declare module")) return null;
  const parts = globalParts(text);
  if (!parts || parts.modules.length > 0 || parts.additions[0].names.length > 0) return null;
  const packages = parts.additions.slice(1).map(({ to }) => to);
  if (packages.length === 0 || packages.some((to) => to.startsWith("."))) return null;
  return [...new Set(packages.map(packageOf))];
}

/**
 * Those of the installed files a text imports. For the compiler every file also refers to all files
 * that declare the same module twice, which says nothing about the text.
 */
export function importedBy(text, files) {
  if (files.length === 0) return files;
  const packages = new Set(specifiersIn(text).map(packageOf));
  return files.filter((file) => packages.has(packageAt(file)));
}

/** Null for a file that every run loads. */
function addsOf(root, parts, known) {
  if (NODE_TYPES.test(root) || !parts) return null;
  return parts.additions
    .map(({ to, names, empty }) => {
      const isKnown = (name) => to === undefined && known.has(name);
      const unique = [...new Set(names)];
      return {
        root,
        to: to?.startsWith(".") ? packageAt(root) : to && packageOf(to),
        // A name that also exists without the file: an installed file means that one, and only the
        // repo's own files are checked, so only they can care about more members or overloads.
        anywhere: unique.filter((name) => !isKnown(name)),
        inRepo: unique.filter((name) => isKnown(name) && !empty.has(name)),
        modules: to === undefined ? parts.modules : [],
      };
    })
    .filter(({ anywhere, inRepo, modules }) => anywhere.length + inRepo.length + modules.length);
}

/**
 * What a file contributes to the choice: the `adds` it has a word of, and the packages it brings
 * along. It is kept as a short string.
 */
export class Ask {
  adds = new Set();
  packages = new Set();
  /** It imports something that was not there when the whole program was checked. */
  isUnknown = false;

  static from(text) {
    const ask = new Ask();
    ask.isUnknown = text === "?";
    const [adds = "", packages = ""] = ask.isUnknown || !text ? [] : text.split("|");
    for (const index of adds.split(" ")) if (index) ask.adds.add(Number(index));
    for (const index of packages.split(" ")) if (index) ask.packages.add(Number(index));
    return ask;
  }

  add(other) {
    for (const index of other.adds) this.adds.add(index);
    for (const index of other.packages) this.packages.add(index);
    this.isUnknown ||= other.isUnknown;
    return this;
  }

  toString() {
    if (this.isUnknown) return "?";
    if (this.adds.size + this.packages.size === 0) return "";
    return `${[...this.adds].join(" ")}|${[...this.packages].join(" ")}`;
  }
}

/** `saved` is what the state keeps: `always` and `adds`, and an ask per installed file. */
export class InstalledGlobals {
  constructor(saved) {
    this.saved = saved;
    this.byWord = new Map();
    this.byModule = new Map();
    const push = (map, key, index) => {
      const list = map.get(key);
      if (list) list.push(index);
      else map.set(key, [index]);
    };
    for (const [index, { anywhere, inRepo, modules }] of saved.adds.entries()) {
      for (const word of anywhere) push(this.byWord, word, index);
      for (const word of inRepo) push(this.byWord, word, index);
      for (const module of modules) push(this.byModule, module, index);
    }
  }

  /**
   * `roots` are the files with global parts, `read(file)` is a file's text, `references(file)` are
   * the installed files an installed one refers to, `direct` are the ones the repo's own files refer
   * to, and `libs` are the texts of the compiler's own declarations. `targets` are more packages to
   * keep track of.
   */
  static build({ roots, read, references, direct, libs, targets }) {
    const known = new Set(libs.flatMap((text) => [...text.matchAll(LIB_NAMES)].map((it) => it[1])));
    const partsOf = new Map(roots.map((root) => [root, globalParts(read(root))]));
    for (const [root, parts] of partsOf) {
      if (!NODE_TYPES.test(root)) continue;
      for (const name of parts?.additions[0].names ?? []) known.add(name);
    }
    const saved = { always: [], adds: [], packages: [], asks: {}, base: "" };
    for (const [root, parts] of partsOf) {
      const adds = addsOf(root, parts, known);
      if (adds) saved.adds.push(...adds);
      else saved.always.push(root);
    }
    saved.packages = [...new Set([...saved.adds.flatMap(({ to }) => to ?? []), ...targets])];
    const globals = new InstalledGlobals(saved);
    globals.followImports([...new Set([...roots, ...direct])], { read, references, partsOf });
    return globals;
  }

  /** Fills in what each of `files` asks for together with everything it imports. */
  followImports(files, { read, references, partsOf }) {
    const { saved } = this;
    const own = new Map();
    const readOnce = (file) => {
      let known = own.get(file);
      if (!known) {
        const text = read(file);
        const declared = new Set(partsOf.get(file)?.additions.flatMap(({ names }) => names));
        const ask = this.ask(text, { isInstalled: true, declared });
        const name = packageAt(file);
        const at = saved.packages.indexOf(name);
        if (at !== -1) ask.packages.add(at);
        const others = references(file);
        const imports = new Set([
          ...others.filter((other) => packageAt(other) === name),
          ...importedBy(text, others),
        ]);
        known = { ask, imports };
        own.set(file, known);
      }
      return known;
    };
    const follow = (starts) => {
      const reached = new Set(starts);
      const total = new Ask();
      for (const file of reached) {
        const { ask, imports } = readOnce(file);
        total.add(ask);
        for (const next of imports) reached.add(next);
      }
      return `${total}`;
    };
    for (const file of files) saved.asks[file] = follow([file]);
    saved.base = follow(saved.always);
  }

  /** What a text asks for by itself; `declared` are names it has a declaration of. */
  ask(text, { allWords = allWordsIn(text), isInstalled = false, declared } = {}) {
    const ask = new Ask();
    for (const word of allWords) {
      if (declared?.has(word)) continue;
      for (const index of this.byWord.get(word) ?? []) {
        if (!isInstalled || this.saved.adds[index].anywhere.includes(word)) ask.adds.add(index);
      }
    }
    for (const specifier of specifiersIn(text)) {
      for (const index of this.byModule.get(specifier) ?? []) ask.adds.add(index);
    }
    return ask;
  }

  /** What importing the installed `files` asks for. */
  askOfImports(files) {
    const total = new Ask();
    for (const file of files) total.add(Ask.from(this.saved.asks[file] ?? "?"));
    return total;
  }

  /** Files that import one of these packages load all global types until the next full check. */
  forget(packages) {
    for (const file of Object.keys(this.saved.asks)) {
      if (packages.has(packageAt(file))) this.saved.asks[file] = "?";
    }
  }

  hasPackage(ask, specifier) {
    const at = this.saved.packages.indexOf(packageOf(specifier));
    return at === -1 || ask.packages.has(at);
  }

  /** The files a run needs when its own files ask for `asks`, and everything they ask for. */
  choose(asks) {
    const { saved } = this;
    const total = Ask.from(saved.base);
    for (const ask of asks) total.add(ask);
    const files = new Set(saved.always);
    for (let before = -1; before !== files.size; ) {
      before = files.size;
      for (const index of total.adds) {
        const { root, to } = saved.adds[index];
        if (files.has(root) || (to && !this.hasPackage(total, to))) continue;
        files.add(root);
        total.add(Ask.from(saved.asks[root]));
      }
    }
    return { files, total };
  }
}
