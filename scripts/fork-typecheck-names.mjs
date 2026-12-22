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

const STATEMENT =
  /^(?:export|declare|import|type|interface|abstract|class|function|const|let|var|enum|namespace|module)\b/;
const LEADING_COMMENTS = /^(?:\s*\/\*[\s\S]*?\*\/|\s*\/\/[^\n]*\n)*\s*/;
const NAMED =
  /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:const\s+enum|async\s+function|type|interface|class|function|enum|namespace|module)\s+([\w$]+)/;
const VARIABLE = /^(?:export\s+)?(?:declare\s+)?(?:const|let|var)\s+/;
const WORDS = /[\w$]+/g;
const INLINE_IMPORT = /\bimport\(\s*["']([^"']+)["']\s*(?:,[^)]*)?\)(?:\s*\.\s*([\w$]+))?/g;
/** Every way a file names a module. */
const SPECIFIERS = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+|\brequire\s*\(\s*)["']([^"'\n]+)["']/g;

export const specifiersIn = (text) => [...text.matchAll(SPECIFIERS)].map((match) => match[2]);

/** Cuts a declaration file at the lines a statement starts on; null for any other layout. */
function splitStatements(text) {
  const blocks = [];
  let block = [];
  let hasStatement = false;
  for (const line of text.split("\n")) {
    const starts = STATEMENT.test(line);
    if (hasStatement && (starts || /^\/[*/]/.test(line))) {
      blocks.push(block.join("\n"));
      block = [];
      hasStatement = false;
    }
    if (
      !starts &&
      !hasStatement &&
      !/^\s*(?:$|\/\/|\/\*|\*)/.test(line) &&
      !/\*\/\s*$/.test(line)
    ) {
      return null;
    }
    hasStatement ||= starts;
    block.push(line);
  }
  if (hasStatement) blocks.push(block.join("\n"));
  return blocks.map((lines) => lines.replace(LEADING_COMMENTS, "").trimEnd());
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

/** The names of `const a: X, b: Y;`: words followed by a colon outside all brackets. */
function variableNames(statement) {
  const names = [];
  let depth = 0;
  const tokens = statement
    .replace(VARIABLE, "")
    .matchAll(
      /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|=>|[([{<]|[)\]}>]|([\w$]+)\s*(?=[:=](?!>))/g,
    );
  for (const [token, name] of tokens) {
    if (name !== undefined) {
      if (depth === 0) names.push(name);
    } else if ("([{<".includes(token)) depth += 1;
    else if (")]}>".includes(token)) depth -= 1;
  }
  return names;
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

const hits = (changed, name) =>
  changed.size > 0 && (name === ALL || changed.has(ALL) || changed.has(name));

/** A declaration file, as statements that declare names and mention other names. */
export class Declaration {
  constructor(text) {
    this.text = text;
    const statements = splitStatements(text)?.map((statement) => {
      const parsed = parseStatement(statement);
      return parsed && Object.assign(parsed, { text: statement });
    });
    /** Null when it has something this file cannot read. */
    this.statements = statements?.every(Boolean) ? statements : null;
  }

  /** `{ name: hash }`, to tell later which names changed. */
  get parts() {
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
        const origins = new Set();
        for (const word of text.match(WORDS)) if (imports.has(word)) origins.add(imports.get(word));
        return [name, hash([text, ...origins].join("\0"))];
      }),
    );
  }

  /** The names that change along with `seeds`, which are names of this file, imported ones too. */
  spread(seeds) {
    if (!this.statements) return new Set(seeds.size > 0 ? [ALL] : []);
    if (seeds.has(ALL)) return new Set([ALL]);
    if (!this.users) {
      this.users = new Map();
      for (const statement of this.statements) {
        if (statement.imports) continue;
        for (const word of new Set(statement.text.match(WORDS))) {
          const users = this.users.get(word);
          if (users) users.push(statement);
          else this.users.set(word, [statement]);
        }
      }
    }
    const reached = new Set(seeds);
    for (const name of reached) {
      for (const user of this.users.get(name) ?? [])
        for (const next of user.names) reached.add(next);
    }
    return reached;
  }

  /** The names that change when other files do; `changesOf(specifier)` is what changed there. */
  receive(changesOf) {
    if (!this.statements) {
      const isReached = specifiersIn(this.text).some((from) => changesOf(from).size > 0);
      return new Set(isReached ? [ALL] : []);
    }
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
    return line.replace(/;$/, ': { "private, unknown to the quick check": never };');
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
      // `import "x"` takes no names; `import("x")` and `require("x")` can use any.
      if (kind.includes("(")) return true;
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
