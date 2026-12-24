import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import {
  classifyTerminalWorkerProtocol,
  TERMINAL_WORKER_PROTOCOL_VERSION,
} from "./terminal-worker-protocol.js";

describe("classifyTerminalWorkerProtocol", () => {
  it("rejects the unreleased cell protocol without a draining adapter", () => {
    expect(classifyTerminalWorkerProtocol(1, 2)).toBe("obsolete");
    expect(classifyTerminalWorkerProtocol(2, 3)).toBe("obsolete");
    expect(classifyTerminalWorkerProtocol(3, 4)).toBe("obsolete");
    expect(classifyTerminalWorkerProtocol(4, 5)).toBe("obsolete");
  });
  it.each([
    [7, "current"],
    [6, "previous"],
    [5, "obsolete"],
    [4, "obsolete"],
    [-1, "obsolete"],
    [8, "newer"],
    // A version this daemon cannot read comes from a Paseo it does not know.
    ["7", "newer"],
    [4.5, "newer"],
    [Number.NaN, "newer"],
    [undefined, "newer"],
  ])("a worker reporting %s to a daemon at 7 is %s", (reported, fit) => {
    expect(classifyTerminalWorkerProtocol(reported, 7)).toBe(fit);
  });
});

it("drains v8 terminals, whose worker ignores joinWrapped, and closes v7", () => {
  expect(TERMINAL_WORKER_PROTOCOL_VERSION).toBe(9);
  expect(classifyTerminalWorkerProtocol(8)).toBe("previous");
  expect(classifyTerminalWorkerProtocol(7)).toBe("obsolete");
});

const TERMINAL_DIR = dirname(fileURLToPath(import.meta.url));
const PROTOCOL_PACKAGE_DIR = resolve(TERMINAL_DIR, "../../../protocol/src");

/** The file an import names, for this folder and the protocol package; null for a library. */
function importedFile(fromFile: string, specifier: string): string | null {
  const base = specifier.startsWith(".")
    ? resolve(dirname(fromFile), specifier.replace(/\.js$/, ""))
    : specifier.replace(/^@getpaseo\/protocol/, PROTOCOL_PACKAGE_DIR);
  const file = `${base}.ts`;
  return existsSync(file) ? file : null;
}

/** Every top-level declaration `typeName` is made of, across files, without its comments. */
function declarationsOf(rootFile: string, typeName: string): string[] {
  const printer = ts.createPrinter({ removeComments: true });
  const sources = new Map<string, ts.SourceFile>();
  const found = new Map<string, string>();

  function visit(file: string, name: string): void {
    const key = `${file}#${name}`;
    if (found.has(key)) return;
    let source = sources.get(file);
    if (!source) {
      source = ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
      sources.set(file, source);
    }
    for (const statement of source.statements) {
      if (ts.isImportDeclaration(statement)) {
        const bindings = statement.importClause?.namedBindings;
        if (!bindings || !ts.isNamedImports(bindings)) continue;
        const binding = bindings.elements.find((element) => element.name.text === name);
        const target =
          binding && importedFile(file, (statement.moduleSpecifier as ts.StringLiteral).text);
        if (target) visit(target, (binding.propertyName ?? binding.name).text);
        continue;
      }
      const names = ts.isVariableStatement(statement)
        ? statement.declarationList.declarations.map((declaration) => declaration.name.getText())
        : [(statement as ts.DeclarationStatement).name?.getText()];
      if (!names.includes(name)) continue;
      found.set(key, printer.printNode(ts.EmitHint.Unspecified, statement, source));
      const visitReferences = (node: ts.Node): void => {
        if (ts.isIdentifier(node) && node.text !== name) visit(file, node.text);
        ts.forEachChild(node, visitReferences);
      };
      visitReferences(statement);
    }
  }

  visit(rootFile, typeName);
  return [...found.values()].sort();
}

// The digest of every request a worker of that protocol version answers.
const REQUESTS_BY_VERSION: Record<number, string> = {
  9: "432eae5c29a65226",
};

it("changes its version whenever a request changes", () => {
  const declarations = declarationsOf(
    resolve(TERMINAL_DIR, "terminal-worker-protocol.ts"),
    "TerminalWorkerRequest",
  );
  // Proof that the walk follows imports into both packages.
  expect(declarations.join("\n")).toMatch(/interface TerminalReplayOptions/);
  expect(declarations.join("\n")).toMatch(/const HexColorSchema/);

  expect(
    createHash("sha256").update(declarations.join("\n")).digest("hex").slice(0, 16),
    "A terminal worker's requests changed. A worker of the old shape outlives the update and " +
      "ignores what it does not know, so its terminals would miss the change without a word. " +
      "Raise TERMINAL_WORKER_PROTOCOL_VERSION, then replace the entry here with the new " +
      'version and this digest. See "Protocol versions" in docs/terminal-worker.md.',
  ).toBe(REQUESTS_BY_VERSION[TERMINAL_WORKER_PROTOCOL_VERSION]);
});
