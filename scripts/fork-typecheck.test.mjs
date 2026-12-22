import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { ALL, changedParts, Declaration, usesChanged } from "./fork-typecheck-names.mjs";
import { mentionedFiles } from "./fork-typecheck-program.mjs";
import { exportedTypes, outsideInputs, typecheckSteps } from "./fork-typecheck.mjs";

const scripts = import.meta.dirname;

test("a package's typecheck script becomes steps, nested scripts included", () => {
  const steps = typecheckSteps({
    pretypecheck: "npm run generate",
    generate: "node generate.mjs",
    typecheck: "tsgo -p tsconfig.a.json --noEmit && npm run typecheck:b",
    "typecheck:b": "tsgo --noEmit",
  });
  assert.deepEqual(steps, [
    { command: "node generate.mjs" },
    { config: "tsconfig.a.json" },
    { config: "tsconfig.json" },
  ]);
});

test("exports without types are not importable declarations", () => {
  assert.deepEqual(
    exportedTypes({
      name: "@x/p",
      exports: {
        ".": { types: "./dist/index.d.ts" },
        "./*": { types: "./dist/*.d.ts" },
        "./css": "./a.css",
      },
    }),
    { "@x/p": "./dist/index.d.ts", "@x/p/*": "./dist/*.d.ts" },
  );
});

test("files read or globbed outside the package decide whether it is checked again", () => {
  const inputs = outsideInputs({
    programFiles: [
      "packages/a/src/x.ts",
      "packages/a/src/gen.ts",
      "packages/b/src/y.ts",
      "node_modules/z/i.d.ts",
    ],
    includes: ["src/**/*.ts", "../../plugin-examples/**/*.ts"],
    packageDir: "packages/a",
    isVisible: (file) => file !== "packages/a/src/gen.ts",
  });
  assert.deepEqual(inputs, {
    prefixes: ["packages/b/src/", "plugin-examples/"],
    files: ["packages/a/src/gen.ts"],
  });
});

test("a declaration mentions only the imports its types need, and all of them when unsure", () => {
  const references = ["src/a.ts", "src/b.web.tsx", "src/c/index.ts", "p/types/m.d.ts"];
  const paths = { "@/*": ["src/*"], "@x/p/m": ["p/types/m.d.ts"] };
  const mentioned = (text) => mentionedFiles({ text, file: "src/f.ts", references, paths });
  assert.deepEqual(mentioned('import type { A } from "./a";\nexport * from "react";'), [
    "src/a.ts",
  ]);
  assert.deepEqual(mentioned('export declare const x: import("@/b").B;'), ["src/b.web.tsx"]);
  assert.deepEqual(mentioned('import "@/c";\nimport { M } from "@x/p/m";'), [
    "src/c/index.ts",
    "p/types/m.d.ts",
  ]);
  assert.deepEqual(mentioned('import { Q } from "./gone";'), references);
  assert.deepEqual(mentioned("export {};"), []);
});

const changedBetween = (before, after) => {
  const declaration = new Declaration(after);
  const own = changedParts(new Declaration(before).parts, declaration.parts);
  return [...declaration.spread(own)].sort();
};

test("a changed declaration changes the names made from it and no others", () => {
  const file = (fields) =>
    `/** Doc. */\ninterface Own {\n    ${fields}\n}\nexport declare const one: Own, two: number;\nexport type Far = typeof one;\nexport { Own as Renamed };\nexport default one;\n`;
  assert.deepEqual(changedBetween(file("a: 1;"), file("a: 2;")), [
    "Far",
    "Own",
    "Renamed",
    "default",
    "one",
    "two",
  ]);
  const base = file("a: 1;");
  assert.deepEqual(changedBetween(base, `${base}export declare function added(): void;\n`), [
    "added",
  ]);
  assert.deepEqual(changedBetween(base, base), []);
});

test("a name whose import moved to another file counts as changed", () => {
  const file = (from) => `import { A } from "${from}";\nexport type B = A;\nexport type C = 1;\n`;
  assert.deepEqual(changedBetween(file("./x"), file("./y")), ["B"]);
});

test("a declaration this cannot read changes as a whole", () => {
  assert.deepEqual(changedBetween("export = a;\n", "export = b;\n"), [ALL]);
  assert.deepEqual(changedBetween('export * from "./a";\n', 'export * from "./b";\n'), [ALL]);
});

test("changed names pass through imports, renames and re-exports", () => {
  const receive = (text, ...names) =>
    [...new Declaration(text).receive((from) => new Set(from === "./m" ? names : []))].sort();
  const renamed =
    'import { A as Local, type Z } from "./m";\nexport type B = Local[];\nexport type C = Z;\n';
  assert.deepEqual(receive(renamed, "A"), ["B", "Local"]);
  assert.deepEqual(receive(renamed, "Local"), []);
  assert.deepEqual(receive('export * from "./m";\n', "A", "default"), ["A"]);
  assert.deepEqual(receive('export { A as B } from "./m";\n', "A"), ["B"]);
  assert.deepEqual(receive('export * as M from "./m";\n', "A"), ["M"]);
  assert.deepEqual(receive('export declare const x: import("./m").A;\n', "A"), ["x"]);
  assert.deepEqual(receive('export declare const x: import("./m").A;\n', "B"), []);
  assert.deepEqual(receive('export declare const x: typeof import("./m");\n', "B"), ["x"]);
});

test("a source file uses a changed name only when it imports it, or when that is unclear", () => {
  const uses = (text) => usesChanged(text, (from) => new Set(from === "./m" ? ["A"] : []));
  assert.equal(uses('import { A } from "./m";'), true);
  assert.equal(uses('import {\n  type B, // A\n  C as A,\n} from "./m";'), false);
  assert.equal(uses('import type { B } from "./m";\nimport { A } from "./n";'), false);
  assert.equal(uses('import type * as M from "./m";'), true);
  assert.equal(uses('import B, { A } from "./m";'), true);
  assert.equal(uses('import B from "./m";'), false);
  assert.equal(uses('export * from "./m";'), true);
  assert.equal(uses('export { B } from "./m";'), false);
  assert.equal(uses('const m = await import("./m");'), true);
  assert.equal(uses('vi.mock(import("./m"));'), true);
});

/** A small repo laid out like this one, checked by the real script and the real tsgo. */
function createRepo(t) {
  const root = mkdtempSync(path.join(os.tmpdir(), "fork-typecheck-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const write = (file, content) => {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    writeFileSync(
      path.join(root, file),
      typeof content === "string" ? content : JSON.stringify(content),
    );
  };
  const compilerOptions = {
    strict: true,
    module: "esnext",
    moduleResolution: "bundler",
    target: "esnext",
    types: [],
  };
  write(".gitignore", ".dev/\nnode_modules\n");
  write("package.json", { workspaces: ["packages/protocol", "packages/app"] });
  write("packages/protocol/package.json", {
    name: "@x/protocol",
    exports: { "./*": { types: "./dist/*.d.ts" } },
    scripts: { typecheck: "tsgo --noEmit" },
  });
  write("packages/protocol/tsconfig.json", {
    compilerOptions: { ...compilerOptions, declaration: true, rootDir: "src", outDir: "dist" },
    include: ["src"],
  });
  write("packages/protocol/src/file.ts", "export interface File { name: string }\n");
  write("packages/app/package.json", {
    name: "@x/app",
    dependencies: { "@x/protocol": "*" },
    scripts: { typecheck: "tsgo --noEmit" },
  });
  write("packages/app/tsconfig.json", {
    compilerOptions: { ...compilerOptions, paths: { "@/*": ["./src/*"] } },
    include: ["src"],
  });
  // `use` never imports the protocol, and `load`'s own declaration does not change with it.
  write(
    "packages/app/src/load.ts",
    'import type { File } from "@x/protocol/file";\nexport declare function load(): File;\n',
  );
  write(
    "packages/app/src/use.ts",
    'import { load } from "@/load";\nexport const shown: string = load().name;\n',
  );
  write("packages/app/src/other.ts", "export const other = 1;\n");
  symlinkSync(path.join(scripts, "../node_modules"), path.join(root, "node_modules"));
  spawnSync("git", ["init", "-q"], { cwd: root });
  const env = { ...process.env, HEAVY_HELD: "1" };
  delete env.GITHUB_ACTIONS;
  const check = () => {
    const result = spawnSync(process.execPath, [path.join(scripts, "fork-typecheck.mjs")], {
      cwd: root,
      encoding: "utf8",
      env,
    });
    return { ok: result.status === 0, output: result.stdout + result.stderr };
  };
  return { root, write, check };
}

test("a type change is caught in a file that only sees it through another package and file", (t) => {
  const { write, check } = createRepo(t);
  assert.equal(check().ok, true);
  assert.match(check().output, /0 checked, 2 unchanged/);

  write("packages/protocol/src/file.ts", "export interface File { title: string }\n");
  const broken = check();
  assert.equal(broken.ok, false);
  assert.match(broken.output, /src\/use\.ts\(2,\d+\): error TS2339/);
  assert.equal(check().ok, false, "a failed check is not remembered as a passed one");

  write(
    "packages/app/src/use.ts",
    'import { load } from "@/load";\nexport const shown: string = load().title;\n',
  );
  assert.equal(check().ok, true);
});

test("a type change inside the app is caught two files away", (t) => {
  const { write, check } = createRepo(t);
  write("packages/app/src/a.ts", "export interface A { x: number }\n");
  write(
    "packages/app/src/b.ts",
    'import type { A } from "./a";\nexport declare function b(): A;\n',
  );
  write("packages/app/src/c.ts", 'import { b } from "./b";\nexport const c = b().x;\n');
  assert.equal(check().ok, true);
  write("packages/app/src/a.ts", "export interface A { y: number }\n");
  assert.match(check().output, /src\/c\.ts\(2,\d+\): error TS2339/);
});

test("deleting a file and adding one are both noticed", (t) => {
  const { root, write, check } = createRepo(t);
  assert.equal(check().ok, true);
  write("packages/app/src/new.ts", "export const wrong: string = 1;\n");
  assert.match(check().output, /src\/new\.ts\(1,\d+\): error TS2322/);
  rmSync(path.join(root, "packages/app/src/new.ts"));
  assert.equal(check().ok, true);
  rmSync(path.join(root, "packages/protocol/src/file.ts"));
  assert.match(check().output, /src\/load\.ts\(1,\d+\): error TS2307/);
});

test("the type of a private member is known where another file reads it", (t) => {
  const { write, check } = createRepo(t);
  const box = (type) =>
    `export class Box {\n  private lid: ${type} = null as never;\n  open(lid: Box["lid"]) { this.lid = lid; }\n}\n`;
  const use = 'import { Box } from "./box";\nexport const lid: { x: number } = new Box()["lid"];\n';
  write("packages/app/src/box.ts", box("{ x: number }"));
  write("packages/app/src/use.ts", use);
  assert.equal(check().ok, true);
  write("packages/app/src/use.ts", `${use}new Box().open({ x: 1 });\n`);
  assert.equal(check().ok, true);
  write("packages/app/src/box.ts", box("{ y: number }"));
  assert.match(check().output, /src\/use\.ts\(2,\d+\): error TS2741/);
  write("packages/app/src/box.ts", box("{ x: number }"));
  assert.equal(check().ok, true);
});

test("declarations that cannot be written are not errors in a package that writes none", (t) => {
  const { write, check } = createRepo(t);
  write(
    "packages/app/src/private.ts",
    "interface Hidden { x: number }\nexport function make() { return class { #x = 1; h!: Hidden }; }\nexport const Made = class { private p = 1 };\n",
  );
  assert.equal(check().ok, true);
  assert.equal(check().ok, true);
});
