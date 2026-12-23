// Fork-only (Khang5687/paseo); never upstreamed.
// Which names of a file a change reaches, read from declaration files. Used by
// fork-typecheck-program.mjs.
//
// A set of changed names is a Set of the names a file declares or exports, or `ALL`: something
// changed that cannot be pinned to a name. Everything here errs on the side of too many names: a
// word in a statement counts as a use of the name it spells, and text this file does not understand
// makes the whole file one name.
import { createHash } from "node:crypto";

export const ALL = "*";
/** The name of `declare global` and `declare module "x"` blocks. */
export const AMBIENT = "*ambient";
/** In front of a word whose `declare global` block changed. */
export const GLOBAL = "*global ";

const STATEMENT =
  /^(?:export|declare|import|type|interface|abstract|class|function|const|let|var|enum|namespace|module)\b/;
/** Comments on lines of their own; they are never part of a type. */
const COMMENT_LINES = /^[ \t]*(?:\/\*(?:(?!\*\/)[\s\S])*\*\/[ \t]*|\/\/[^\n]*)(?:\n|$)/gm;
const NAMED =
  /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:const\s+enum|async\s+function|type|interface|class|function|enum|namespace|module)\s+([\w$]+)/;
const VARIABLE = /^(?:export\s+)?(?:declare\s+)?(?:const|let|var)\s+/;
const WORDS = /[\w$]+/g;
const COMMENT_OR_STRING =
  /("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`)|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g;
/** A variable's name, at the place the search starts. */
const NAME_AT = /\s*([\w$]+)\s*[:=]/y;
const GLOBAL_NAME =
  /^ {4}(?:abstract\s+)?(?:interface|type|class|enum|namespace|function|const|let|var)\s+([\w$]+)/;
const GLOBAL_MEMBER = /^ {8}(?:readonly\s+)?["']?([\w$]+)["']?\??\s*[:(<]/;
const INLINE_IMPORT = /\bimport\(\s*["']([^"']+)["']\s*(?:,[^)]*)?\)(?:\s*\.\s*([\w$]+))?/g;
/** Every way a file names a module. */
const SPECIFIERS = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)["']([^"'\n]+)["']/g;

export const specifiersIn = (text) => [...text.matchAll(SPECIFIERS)].map((match) => match[2]);

export const withoutComments = (text) =>
  text.replace(COMMENT_OR_STRING, (match, quoted) => quoted ?? " ");

export const allWordsIn = (text) => new Set(withoutComments(text).match(WORDS));

const CONSTANT = /^(?:export )?declare const ([\w$]+): /;
/** How a shortened declaration names a type; `parts` already cover what is behind the name. */
const NAMED_TYPE = "typeof/**/";
const NAMED_TYPES = /typeof\/\*\*\/[\w$]+/g;
/** Starts the last line of a shortened declaration, which holds the `parts` of the whole one. */
const PARTS_LINE = "\n// parts ";
const isArrow = (text, at) => text[at] === ">" && text[at - 1] === "=";

/** Where the bracket at `at` starts, with the name in front of it: `z.ZodObject<`. */
function startOfType(text, at, first) {
  let start = at;
  while (text[at] === "<" && start > first && /[\w$.]/.test(text[start - 1])) start -= 1;
  return start;
}

/** A constant's type, with every part that is the whole type of another constant as `typeof` it. */
function shortenConstant({ text, name, at: first, known, lengths }) {
  const starts = [];
  const edits = [];
  for (let at = first; at < text.length; at += 1) {
    const code = text.charCodeAt(at);
    const meaning = code > 127 ? 0 : MEANING[code];
    if (meaning === TEXT) at = endOfText(text, at);
    else if (meaning === OPEN) starts.push(startOfType(text, at, first));
    else if (meaning === CLOSE && !isArrow(text, at)) {
      const start = starts.pop();
      if (start === undefined) return text;
      const other = lengths.has(at + 1 - start) && known.get(text.slice(start, at + 1));
      if (!other || other === name) continue;
      while (edits.length > 0 && edits.at(-1)[0] >= start) edits.pop();
      edits.push([start, at + 1, NAMED_TYPE + other]);
    }
  }
  let result = "";
  let from = 0;
  for (const [start, end, replacement] of edits) {
    result += text.slice(from, start) + replacement;
    from = end;
  }
  return result + text.slice(from);
}

/**
 * The same declaration with fewer words. tsgo writes the type of a schema out in full, and again in
 * every schema that holds it: messages.d.ts is 5.3 MB, and 0.6 MB when it names them instead.
 * Reading it is the longest step of most small runs. Its `parts` stay those of the full text, since
 * which types have a name to use can change without any type changing.
 */
export function shortened(declaration) {
  const { text, statements } = declaration;
  if (text.length < 50_000 || !statements || text.includes("/// <reference")) return text;
  const known = new Map();
  const lengths = new Set();
  const constants = new Map();
  for (const statement of statements) {
    const match = CONSTANT.exec(statement.text);
    if (!match || statement.names.length > 1 || statement.text.includes("`")) continue;
    // The indentation differs with the depth. One space tells `type: x` from a new statement.
    const lines = statement.text.replace(/\n */g, "\n ");
    constants.set(statement, { text: lines, name: match[1], at: match[0].length });
    const type = lines.slice(match[0].length).replace(/;$/, "");
    if (type.length < 80 || known.has(type)) continue;
    known.set(type, match[1]);
    lengths.add(type.length);
  }
  const short = statements.map((statement) => {
    const constant = constants.get(statement);
    return constant ? shortenConstant({ ...constant, known, lengths }) : statement.text;
  });
  const result = `${short.join("\n")}${PARTS_LINE}${JSON.stringify(declaration.parts)}\n`;
  return result.length < text.length * 0.8 ? result : text;
}

/** Cuts a declaration file at the lines a statement starts on; null for any other layout. */
function splitStatements(text) {
  const blocks = [];
  for (const line of text.replace(COMMENT_LINES, "").split("\n")) {
    if (STATEMENT.test(line)) blocks.push([line]);
    else if (blocks.length > 0) blocks.at(-1).push(line);
    else if (line.trim() !== "") return null;
  }
  return blocks.map((lines) => lines.join("\n").trimEnd());
}

/** `import("package/part")` as [the start, the package]. */
const PACKAGE_PART = /(\bimport\(["'])((?:@[^/"']+\/)?[^./"'@][^/"']*)\/[^"']+/g;

const OPEN = 1;
const CLOSE = 2;
const END = 3;
const PREFIX = 4;
const BAR = 5;
const QUESTION = 6;
const TEXT = 7;
/** What a character means in a type, by its code. */
const MEANING = new Uint8Array(128);
for (const [characters, meaning] of [
  ["([{<", OPEN],
  [")]}>", CLOSE],
  [";,", END],
  [":=", PREFIX],
  ["|", BAR],
  ["?", QUESTION],
  ["\"'`/", TEXT],
]) {
  for (const character of characters) MEANING[character.charCodeAt(0)] = meaning;
}

/** The last character of the quoted text or comment that starts at `at`. */
function endOfText(text, at) {
  if (text[at] === "/") {
    if (text[at + 1] !== "*") return at;
    const end = text.indexOf("*/", at + 2);
    return end === -1 ? text.length : end + 1;
  }
  let end = at + 1;
  while (end < text.length && text[end] !== text[at]) end += text[end] === "\\" ? 2 : 1;
  return end;
}

/** Puts the members of every union in one fixed order, in one pass over the text. */
class UnionSorter {
  /** `[start, end, new text]` of the unions that moved; none is inside another. */
  edits = [];
  stack = [];

  constructor(text) {
    this.text = text;
    this.open(0);
  }

  open(start) {
    this.part = { start, bars: null, isPlain: true, firstEdit: this.edits.length };
    this.stack.push(this.part);
  }

  /** `:`, `=` and `=>` come before a union; a later one means this is no plain union. */
  startAfter(at) {
    if (this.part.bars) {
      this.part.isPlain = false;
      return;
    }
    this.part.start = at + 1;
    this.part.firstEdit = this.edits.length;
  }

  member(start, end) {
    let result = "";
    let at = start;
    for (let index = this.part.firstEdit; index < this.edits.length; index += 1) {
      const [from, to, text] = this.edits[index];
      if (from < start || to > end) continue;
      result += this.text.slice(at, from) + text;
      at = to;
    }
    return (result + this.text.slice(at, end)).trim();
  }

  /** At the `;`, `,` or bracket after a type. */
  finish(end) {
    const { start, bars, isPlain, firstEdit } = this.part;
    if (bars && isPlain) {
      const members = [...bars, end].map((bar, index) =>
        this.member(index === 0 ? start : bars[index - 1] + 1, bar),
      );
      const sorted = members.toSorted();
      if (sorted.some((member, index) => member !== members[index])) {
        this.edits.length = firstEdit;
        this.edits.push([start, end, ` ${sorted.join(" | ")}`]);
      }
    }
    this.part.start = end + 1;
    this.part.bars = null;
    this.part.isPlain = true;
    this.part.firstEdit = this.edits.length;
  }

  close(at) {
    this.finish(at);
    this.stack.pop();
    this.part = this.stack.at(-1);
  }

  /** Takes the character at `at`; returns the last one it covers. */
  take(at) {
    const { text } = this;
    switch (MEANING[text.charCodeAt(at)]) {
      case OPEN:
        this.open(at + 1);
        break;
      case CLOSE:
        this.close(at);
        break;
      case END:
        this.finish(at);
        break;
      case PREFIX:
        if (text[at + 1] === ">") at += 1;
        this.startAfter(at);
        break;
      case BAR:
        if (this.part.bars) this.part.bars.push(at);
        else this.part.bars = [at];
        break;
      case QUESTION:
        // `A ? B : C`, not `a?: X`.
        if (/\s/.test(text[at - 1])) this.part.isPlain = false;
        break;
      default:
        return endOfText(text, at);
    }
    return at;
  }
}

/**
 * The same text for the same type. tsgo writes a union in the order it met the members in, and an
 * inferred import through whichever part of a package the program had loaded, so both depend on
 * which files it was given.
 */
export function normalForm(statement) {
  const text = statement.replace(PACKAGE_PART, "$1$2");
  if (!text.includes("|")) return text;
  const sorter = new UnionSorter(text);
  for (let at = 0; at < text.length; at += 1) {
    const code = text.charCodeAt(at);
    if (code > 127 || MEANING[code] === 0) continue;
    at = sorter.take(at);
    if (!sorter.part) return text;
  }
  if (sorter.stack.length > 1) return text;
  sorter.finish(text.length);
  let result = "";
  let from = 0;
  for (const [start, end, sorted] of sorter.edits) {
    result += text.slice(from, start) + sorted;
    from = end;
  }
  return result + text.slice(from);
}

/** `{ a, b as c }`, `d`, `* as e` as [exported name, local name] pairs; null when unclear. */
function parseClause(clause) {
  const pairs = [];
  const text = clause.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "").trim();
  const braces = /\{([^{}]*)\}/.exec(text);
  for (const item of braces ? braces[1].split(",") : []) {
    if (item.trim() === "") continue;
    const match = /^\s*(?:type\s+)?([\w$]+)(?:\s+as\s+([\w$]+))?\s*$/.exec(item);
    if (!match) return null;
    pairs.push([match[1], match[2] ?? match[1]]);
  }
  for (const item of text.replace(/\{[^{}]*\}/, "").split(",")) {
    if (item.trim() === "") continue;
    const namespace = /^\s*\*\s*as\s+([\w$]+)\s*$/.exec(item);
    const single = /^\s*([\w$]+)\s*$/.exec(item);
    if (namespace) pairs.push([ALL, namespace[1]]);
    else if (single) pairs.push(["default", single[1]]);
    else return null;
  }
  return pairs;
}

/** The names of `const a: X, b: Y;`; none when one of them is something else, like `{ a }: X`. */
function variableNames(statement) {
  const names = [];
  let depth = 0;
  const addName = (at) => {
    NAME_AT.lastIndex = at;
    names.push(NAME_AT.exec(statement)?.[1]);
  };
  const start = VARIABLE.exec(statement)[0].length;
  addName(start);
  for (let at = start; at < statement.length; at += 1) {
    const code = statement.charCodeAt(at);
    const meaning = code > 127 ? 0 : MEANING[code];
    if (meaning === OPEN) depth += 1;
    else if (meaning === CLOSE && statement[at - 1] !== "=") depth -= 1;
    else if (meaning === TEXT) at = endOfText(statement, at);
    else if (depth === 0 && statement[at] === ",") addName(at + 1);
  }
  return names.includes(undefined) ? [] : names;
}

function parseStatement(text) {
  if (/^import\b/.test(text)) {
    const match = /^import\s+(?:type\s+(?!from\b))?([^"']*?)\s*\bfrom\s*["']([^"']+)["']/.exec(
      text,
    );
    if (!match) return /^import\s*["']/.test(text) ? { names: [] } : null;
    const pairs = parseClause(match[1]);
    return pairs && { names: [], from: match[2], imports: pairs };
  }
  if (/^export\s+(?:type\s+)?\*/.test(text)) {
    const match = /^export\s+(?:type\s+)?\*\s*(?:as\s+([\w$]+)\s*)?from\s*["']([^"']+)["']/.exec(
      text,
    );
    if (!match) return null;
    return match[1]
      ? { names: [match[1]], from: match[2], exports: [[ALL, match[1]]] }
      : { names: [], from: match[2], star: true };
  }
  const list = /^export\s+(?:type\s+)?(\{[^{}]*\})\s*(?:from\s*["']([^"']+)["'])?/.exec(text);
  if (list) {
    const pairs = parseClause(list[1]);
    if (!pairs) return null;
    const names = pairs.map(([, name]) => name);
    return list[2] ? { names, from: list[2], exports: pairs } : { names };
  }
  if (/^declare\s+(?:global\b|module\s+["'])/.test(text)) return { names: [AMBIENT] };
  if (VARIABLE.test(text) && !/^(?:export\s+)?(?:declare\s+)?const\s+enum\b/.test(text)) {
    const names = variableNames(text);
    return names.length > 0 ? { names } : null;
  }
  const named = NAMED.exec(text);
  const names = named ? [named[1]] : [];
  if (/^export\s+default\b/.test(text)) names.push("default");
  return names.length > 0 ? { names } : null;
}

/**
 * What a `declare global` block declares, and the members of its interfaces. Nothing in it can be
 * reached without one of those, except through `Window`, which is in too many places to tell a
 * thing. Null when a line is something else. tsgo indents each level by four spaces.
 */
function declaredWords(text) {
  const words = [];
  for (const line of text.split("\n").slice(1)) {
    if (!/^(?: {4}){1,2}[^\s}]/.test(line)) continue;
    const word = line[4] === " " ? GLOBAL_MEMBER.exec(line)?.[1] : GLOBAL_NAME.exec(line)?.[1];
    if (word === undefined) return null;
    if (word !== "Window") words.push(word);
  }
  return words;
}

/** Which keys of `words` the text has. In a long text it is faster to look for each word. */
export function wordsIn(text, words) {
  if (text.length < 1000 * words.size) {
    return [...new Set(text.match(WORDS))].filter((word) => words.has(word));
  }
  return [...words.keys()].filter((word) =>
    new RegExp(`(?<![\\w$])${word.replaceAll("$", "\\$")}(?![\\w$])`).test(text),
  );
}

const hits = (changed, name) =>
  changed.size > 0 && (name === ALL || changed.has(ALL) || changed.has(name));

/** A declaration file, as statements that declare names and mention other names. */
export class Declaration {
  constructor(text) {
    this.text = text;
    const at = text.lastIndexOf(PARTS_LINE);
    if (at !== -1) this.partIds = JSON.parse(text.slice(at + PARTS_LINE.length));
    const statements = splitStatements(text)?.map((statement) => {
      const parsed = parseStatement(statement);
      return parsed && Object.assign(parsed, { text: statement });
    });
    /** Null when it has something this file cannot read. */
    this.statements = statements?.every(Boolean) ? statements : null;
  }

  get allWords() {
    this.wordSet ??= allWordsIn(this.text);
    return this.wordSet;
  }

  /** `{ name: hash }`, to tell later which names changed. */
  get parts() {
    this.partIds ??= this.hashParts();
    return this.partIds;
  }

  hashParts() {
    const hash = (text) => createHash("sha1").update(text).digest("base64url").slice(0, 12);
    if (!this.statements) return { [ALL]: hash(this.text) };
    const texts = new Map();
    for (const { names, text, star, from } of this.statements) {
      // What a file re-exports whole is part of its surface, under a name nothing else can have.
      for (const name of star ? [`${ALL}${from}`] : names) {
        texts.set(name, `${texts.get(name) ?? ""}\0${text}`);
      }
    }
    // Where an imported name comes from is part of every statement that uses it.
    const imports = new Map();
    for (const { imports: pairs, from } of this.statements) {
      for (const [name, local] of pairs ?? []) imports.set(local, `${from}#${name}`);
    }
    return Object.fromEntries(
      [...texts].map(([name, text]) => {
        const origins = wordsIn(text, imports).map((word) => imports.get(word));
        const all = [...text.split("\0").map(normalForm), ...[...new Set(origins)].sort()];
        return [name, hash(all.join("\0"))];
      }),
    );
  }

  /**
   * The names that change along with `seeds`, which are names of this file, imported ones too.
   * `isDiff` says that they are what `changedParts` found, so a shortened type that names one of
   * them is a seed itself, or did not change.
   */
  spread(seeds, { isDiff = false } = {}) {
    if (!this.statements) return new Set(seeds.size > 0 ? [ALL] : []);
    if (seeds.has(ALL)) return new Set([ALL]);
    if (!this.users) {
      this.users = new Map();
      for (const statement of this.statements) {
        if (statement.imports) continue;
        this.addUser(statement, statement.text.replace(NAMED_TYPES, "").match(WORDS));
        const named = statement.text.match(NAMED_TYPES);
        if (named) this.addUser(statement, named);
      }
    }
    const reached = new Set(seeds);
    for (const name of reached) {
      const named = isDiff && seeds.has(name) ? [] : (this.users.get(NAMED_TYPE + name) ?? []);
      for (const user of [...(this.users.get(name) ?? []), ...named])
        for (const next of user.names) reached.add(next);
    }
    return reached;
  }

  addUser(statement, words) {
    for (const word of new Set(words)) {
      const users = this.users.get(word);
      if (users) users.push(statement);
      else this.users.set(word, [statement]);
    }
  }

  /**
   * Every word its `declare global` blocks declare. A file with none of them cannot tell whether
   * the blocks are there. Null when that is not so: they add to a module or accept any name.
   */
  get globalWords() {
    if (!this.statements) return null;
    const blocks = this.statements.filter(({ names }) => names[0] === AMBIENT);
    const words = blocks.map(({ text }) =>
      /^declare\s+global\b/.test(text) ? declaredWords(text) : null,
    );
    return words.includes(null) ? null : [...new Set(words.flat())];
  }

  /**
   * What the `declare global` and `declare module "x"` blocks that use a changed name declare: the
   * words that lead to it, and the modules it is part of.
   */
  globalsUsing(changed) {
    const words = new Set();
    const modules = new Set();
    for (const { names, text } of this.statements ?? []) {
      if (names[0] !== AMBIENT || !text.match(WORDS).some((word) => changed.has(word))) continue;
      const module = /^declare\s+module\s+["']([^"']+)["']/.exec(text);
      if (module) modules.add(module[1]);
      else for (const word of declaredWords(text) ?? text.match(WORDS)) words.add(word);
    }
    return { words, modules };
  }

  /** The names that change when other files do; `changesOf(specifier)` is what changed there. */
  receive(changesOf) {
    if (!this.statements) return new Set(usesChanged(this.text, changesOf) ? [ALL] : []);
    const seeds = new Set();
    for (const { imports, exports, star, from, text, names } of this.statements) {
      if (from !== undefined) {
        const changed = changesOf(from);
        for (const [name, local] of imports ?? exports ?? [])
          if (hits(changed, name)) seeds.add(local);
        for (const name of star ? changed : []) {
          if (name !== "default" && name !== AMBIENT) seeds.add(name);
        }
        continue;
      }
      if (!text.includes("import(")) continue;
      for (const [, specifier, name = ALL] of text.matchAll(INLINE_IMPORT)) {
        if (hits(changesOf(specifier), name)) for (const own of names) seeds.add(own);
      }
    }
    return seeds.size > 0 ? this.spread(seeds) : seeds;
  }
}

/** The names whose hashes differ between two `parts`. */
export function changedParts(before = {}, after = {}) {
  const changed = new Set();
  for (const name of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (before[name] === after[name]) continue;
    // Another whole-file re-export: any name can be new or gone.
    changed.add(name.startsWith(ALL) && name !== AMBIENT ? ALL : name);
  }
  return changed;
}

export const PRIVATE = "private, unknown to the quick check";

/**
 * A declaration drops the type of a private member, which makes `Class["member"]` an `any` that
 * hides errors. This gives those members a type nothing accepts, so that such a use is an error
 * instead. `hides` lists them as `Class.member`.
 */
export function markPrivates(text) {
  if (!text.includes("private ")) return { text, hides: [] };
  const hides = [];
  let className = "";
  const lines = text.split("\n").map((line) => {
    className = /^\S.*\bclass\s+([\w$]+)/.exec(line)?.[1] ?? className;
    const member =
      /^\s+private\s+(?:(?:static|readonly|get)\s+)*(?!constructor\b)([\w$]+)\??(?:\(\))?;$/.exec(
        line,
      );
    if (!member) return line;
    hides.push(`${className}.${member[1]}`);
    return line.replace(/;$/, `: { "${PRIVATE}": never };`);
  });
  return { text: lines.join("\n"), hides };
}

/**
 * The hidden members that source text reaches through `Class["member"]` or `object["member"]`.
 * `loose` also counts `anything["member"]`, such as an array that holds that word.
 */
export function usesPrivate(text, hides, { loose = false } = {}) {
  const used = new Set();
  for (const [, owner, member] of text.matchAll(
    /([\w$]*)(?:<[^<>\n]*>)?\s*(?:\?\.)?\[\s*["'`]([\w$]+)["'`]\s*\]/g,
  )) {
    if (owner === "" && !loose) continue;
    for (const hidden of hides) {
      const [className, name] = hidden.split(".");
      if (name === member && (loose || !/^[A-Z]/.test(owner) || owner === className)) {
        used.add(hidden);
      }
    }
  }
  return used;
}

/** Whether source text uses a changed name; `changesOf(specifier)` is what changed there. */
export function usesChanged(text, changesOf) {
  for (const match of text.matchAll(SPECIFIERS)) {
    const [, kind, specifier] = match;
    const changed = changesOf(specifier);
    if (changed.size === 0) continue;
    if (!kind.startsWith("from")) {
      // `import "x"` takes no names, the type `import("x").Name` one; other forms can use any.
      if (!kind.includes("(")) continue;
      const rest = text.slice(match.index + match[0].length, match.index + match[0].length + 200);
      const name = /^\s*\)\s*\.\s*(?!(?:then|catch|finally)\b)([\w$]+)/.exec(rest)?.[1];
      if (hits(changed, name ?? ALL)) return true;
      continue;
    }
    const start = Math.max(
      text.lastIndexOf("import", match.index),
      text.lastIndexOf("export", match.index),
    );
    const clause = text
      .slice(start + "import".length, match.index)
      .replace(/^\s*type\b(?=\s*[\w${*])/, "");
    const pairs = /^\s*\*\s*$/.test(clause) ? [[ALL]] : parseClause(clause);
    if (start === -1 || !pairs || pairs.some(([name]) => hits(changed, name))) return true;
  }
  return false;
}
