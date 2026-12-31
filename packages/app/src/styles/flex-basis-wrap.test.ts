import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import * as ts from "typescript";
import { describe, expect, it } from "vitest";

const SOURCE_ROOT = path.resolve(__dirname, "..");
const NOT_ON_A_PHONE = /\.(?:web|electron|test|spec)\.tsx?$/;

/** Styles that may leave the minWidth out, each with its reason. */
const ALLOWED: Record<string, string> = {
  "components/settings/index.tsx controlFluid":
    "The label beside it can shrink too, and Yoga ignores the basis only of the one child that grows and shrinks.",
};

function listSourceFiles(directory: string): string[] {
  return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) return listSourceFiles(entryPath);
    return /\.tsx?$/.test(entry.name) && !NOT_ON_A_PHONE.test(entry.name) ? [entryPath] : [];
  });
}

/** Names of the styles that grow and shrink from a basis no minimum keeps. */
function findUnkeptBases(source: string): string[] {
  const file = ts.createSourceFile(
    "file.tsx",
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const found: string[] = [];
  function visit(node: ts.Node): void {
    ts.forEachChild(node, visit);
    if (!ts.isObjectLiteralExpression(node)) return;
    const values = new Map(
      node.properties
        .filter(ts.isPropertyAssignment)
        .map((property) => [property.name.getText(file), property.initializer]),
    );
    const isOn = (name: string) => (values.get(name)?.getText(file) ?? "0") !== "0";
    const basis = values.get("flexBasis");
    if (!basis || ts.isStringLiteral(basis) || !isOn("flexBasis")) return;
    if (!isOn("flexGrow") || !isOn("flexShrink")) return;
    const keeps = (name: string) => {
      const minimum = values.get(name)?.getText(file);
      return minimum === basis.getText(file) || Number(minimum) >= Number(basis.getText(file));
    };
    if (keeps("minWidth") || keeps("minHeight")) return;
    found.push(ts.isPropertyAssignment(node.parent) ? node.parent.name.getText(file) : "inline");
  }
  visit(file);
  return found;
}

// On a phone, Yoga sets the flex basis of a row's one child that both grows and shrinks to 0, so the
// row never wraps and the text is squeezed beside its buttons. A browser does wrap, so no browser
// test sees it. See docs/design.md, "Responsiveness".
describe("a flex basis that asks a row to wrap", () => {
  it("is kept by a minWidth in every style", () => {
    const unkept: string[] = [];
    for (const file of listSourceFiles(SOURCE_ROOT)) {
      const source = readFileSync(file, "utf8");
      if (!source.includes("flexBasis")) continue;
      const name = path.relative(SOURCE_ROOT, file).split(path.sep).join("/");
      for (const style of findUnkeptBases(source)) unkept.push(`${name} ${style}`);
    }

    expect(unkept).toEqual(Object.keys(ALLOWED));
  }, 30_000);

  it("is found with no minimum or a smaller one", () => {
    const style = (rest: string) =>
      findUnkeptBases(`const styles = { text: { flexGrow: 1, flexShrink: 1, ${rest} } };`);

    expect(style("flexBasis: 200, minWidth: 0")).toEqual(["text"]);
    expect(style("flexBasis: 200")).toEqual(["text"]);
    expect(style("flexBasis: 200, minWidth: 120")).toEqual(["text"]);
    expect(style("flexBasis: 200, minWidth: 200")).toEqual([]);
    expect(style("flexBasis: 0, minWidth: 0")).toEqual([]);
    expect(style('flexBasis: "auto", minWidth: 0')).toEqual([]);
  });
});
