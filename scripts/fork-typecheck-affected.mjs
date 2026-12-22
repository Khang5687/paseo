// Fork-only (Khang5687/paseo); never upstreamed.
// Which files a type change can reach, for fork-typecheck.mjs.
//
// When the types a file exports change, tsgo checks every file that imports it through any chain:
// 1,890 of the app's files for the median app file, a 5 GB run. Most chains cannot carry a type. If
// `b.ts` uses `a.ts` only inside its functions, `b.d.ts` does not mention `a`, and nothing that
// imports `b` can see the change. So tsgo runs with assumeChangesOnlyAffectDirectDependencies, and
// the files it leaves out are found here from the written declarations: the importers of every file
// whose declaration reaches a changed one. That is 4 files for the median app file.
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const IMPORTS = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)["']([^"']+)["']/g;
const DECLARATION = /\.d\.[cm]?ts$/;

/** A module's path without what a specifier leaves out: extension, platform suffix, `/index`. */
function moduleName(file) {
  return file
    .replace(/(\.d)?\.[cm]?[jt]sx?$/, "")
    .replace(/\.(web|native|electron|ios|android)$/, "")
    .replace(/\/index$/, "");
}

/** The absolute path a specifier names in this repo, or null for an installed package. */
function resolveSpecifier(specifier, fromFile, paths) {
  if (specifier.startsWith(".")) return path.resolve(path.dirname(fromFile), specifier);
  for (const [pattern, [target]] of paths) {
    const [prefix, suffix] = pattern.split("*");
    if (suffix === undefined) {
      if (specifier === pattern) return target;
    } else if (specifier.startsWith(prefix) && specifier.endsWith(suffix)) {
      return target.replace("*", () =>
        specifier.slice(prefix.length, specifier.length - suffix.length),
      );
    }
  }
  return null;
}

/**
 * The files among `references` that a declaration mentions. A specifier that names a file of this
 * repo but none of `references` means we read it wrong: then all of them count.
 */
export function mentionedFiles({ text, file, references, paths }) {
  if (text.includes("/// <reference path")) return references;
  const byName = new Map();
  for (const reference of references) {
    const name = moduleName(reference);
    byName.set(name, [...(byName.get(name) ?? []), reference]);
  }
  const mentioned = new Set();
  for (const [, specifier] of text.matchAll(IMPORTS)) {
    const resolved = resolveSpecifier(specifier, file, paths);
    if (resolved === null) continue;
    const found = byName.get(moduleName(resolved));
    if (!found) return references;
    for (const reference of found) mentioned.add(reference);
  }
  return [...mentioned];
}

function reversed(edges) {
  const result = new Map();
  for (const [from, targets] of edges) {
    for (const target of targets) {
      const sources = result.get(target);
      if (sources) sources.push(from);
      else result.set(target, [from]);
    }
  }
  return result;
}

/** tsgo's saved state of one program, plus the declarations it wrote. */
export class Program {
  constructor({ buildInfo, declarationOf, paths }) {
    this.info = JSON.parse(readFileSync(buildInfo, "utf8"));
    this.declarationOf = declarationOf;
    this.paths = Object.entries(paths);
    // A config that matches no files leaves a state without any.
    this.files = (this.info.fileNames ?? []).map((name) =>
      path.resolve(path.dirname(buildInfo), name),
    );
    this.ids = new Map(this.files.map((file, index) => [file, index + 1]));
  }

  /** File to a hash of what other files see of it: its declaration, or itself when it has none. */
  shapes() {
    const shapes = {};
    for (const file of this.files) {
      if (file.includes("/node_modules/") || !path.isAbsolute(file)) continue;
      const declaration = this.declarationOf(file);
      const source = declaration !== null && existsSync(declaration) ? declaration : file;
      // lib.*.d.ts are named without a folder.
      if (!existsSync(source)) continue;
      shapes[file] = createHash("sha1").update(readFileSync(source)).digest("hex");
    }
    return shapes;
  }

  /** The files that can see a change in the types of `changed`. */
  affectedBy(changed) {
    const references = new Map(
      (this.info.referencedMap ?? []).map(([id, list]) => [
        this.files[id - 1],
        this.info.fileIdsList[list - 1].map((target) => this.files[target - 1]),
      ]),
    );
    const visible = new Map();
    for (const [file, targets] of references) {
      if (file.includes("/node_modules/")) continue;
      const declaration = DECLARATION.test(file) ? null : this.declarationOf(file);
      if (declaration === null || !existsSync(declaration)) {
        visible.set(file, targets);
        continue;
      }
      const text = readFileSync(declaration, "utf8");
      visible.set(file, mentionedFiles({ text, file, references: targets, paths: this.paths }));
    }

    const seenBy = reversed(visible);
    const importedBy = reversed(references);
    const carriers = new Set(changed);
    for (const file of carriers) for (const next of seenBy.get(file) ?? []) carriers.add(next);

    // A file that adds global types is visible to every file.
    const isGlobal = (file) => this.info.fileInfos[this.ids.get(file) - 1]?.affectsGlobalScope;
    const checkable = (file) => !DECLARATION.test(file) && !file.includes("/node_modules/");
    if ([...carriers].some(isGlobal))
      return this.files.filter((file) => path.isAbsolute(file) && checkable(file));
    const affected = new Set(carriers);
    for (const file of carriers)
      for (const importer of importedBy.get(file) ?? []) affected.add(importer);
    return [...affected].filter(checkable);
  }

  /**
   * The saved state with `files` marked as never checked and their declarations as not written, in
   * tsgo's own notation: a bare file id. The next run does exactly those.
   */
  withUnchecked(files) {
    const ids = new Set(files.map((file) => this.ids.get(file)));
    const idOf = (entry) => (Array.isArray(entry) ? entry[0] : entry);
    const mark = (entries = []) => [...entries.filter((entry) => !ids.has(idOf(entry))), ...ids];
    return {
      ...this.info,
      semanticDiagnosticsPerFile: mark(this.info.semanticDiagnosticsPerFile),
      affectedFilesPendingEmit: mark(this.info.affectedFilesPendingEmit),
    };
  }

  /** `file(line,col): error TS1234` lines that only say a declaration cannot be written. */
  isDeclarationError(file, code) {
    this.declarationErrors ??= new Set(
      (this.info.emitDiagnosticsPerFile ?? []).flatMap(([id, diagnostics]) =>
        diagnostics.map((diagnostic) => `${this.files[id - 1]} ${diagnostic.code}`),
      ),
    );
    return this.declarationErrors.has(`${file} ${code}`);
  }
}
