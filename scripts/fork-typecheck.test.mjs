import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { InstalledGlobals, packagesAddedTo } from "./fork-typecheck-globals.mjs";
import { changedPackages } from "./fork-typecheck-installs.mjs";
import { ALL, changedParts, Declaration, shortened, usesChanged } from "./fork-typecheck-names.mjs";
import { mentionedFiles, surfaceOf } from "./fork-typecheck-program.mjs";
import { exportedTypes, outsideInputs, typecheckSteps } from "./fork-typecheck.mjs";
import { assert as assertProperty, property, subarray } from "./property-tests.mjs";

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
  return [...declaration.spread(own, { isDiff: true })].sort();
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

test("a name the same type written another way is not a change", () => {
  const same = (before, after) => assert.deepEqual(changedBetween(before, after), []);
  same(
    'export declare function f(a: string | null, b?: "x" | 1): Map<string, A | B> | void;',
    'export declare function f(a: null | string, b?: 1 | "x"): void | Map<string, B | A>;',
  );
  same(
    'export declare const a: import("react-native").TextStyle;',
    'export declare const a: import("react-native/Libraries/Text").TextStyle;',
  );
  // Which side of a condition a type is on does matter, and so does a bar inside a string.
  const isChange = (before, after) => assert.deepEqual(changedBetween(before, after), ["T"]);
  isChange(
    "export type T<X> = X extends A ? B | C : D;",
    "export type T<X> = X extends A ? D : B | C;",
  );
  isChange('export type T = "a | b";', 'export type T = "b | a";');
  isChange("export type T = { a: X | Y; b: Z };", "export type T = { a: X | Z; b: Y };");
});

test("a repeated type gets the name it has, and still changes everything it is part of", () => {
  const object = (fields, indent) =>
    `z.ZodObject<{\n${indent}    ${fields}\n${indent}}, z.core.$strip>`;
  const long = (field) => `${field}: z.ZodString; type: z.ZodLiteral<"${"x".repeat(60_000)}">;`;
  const file = (field, inner = `export declare const Inner: ${object(long(field), "")};`) =>
    [
      inner,
      `export declare const Outer: z.ZodUnion<[${object(long(field), "    ")}, z.ZodPipe<z.ZodNull, (a: 1) => 2>]>;`,
      "export type Out = z.infer<typeof Outer>;\n",
    ].join("\n");
  const short = (text) => shortened(new Declaration(text));
  assert.match(
    short(file("a")),
    /const Outer: z\.ZodUnion<\[typeof\/\*\*\/Inner, z\.ZodPipe<z\.ZodNull, \(a: 1\) => 2>\]>;/,
  );
  assert.deepEqual(changedBetween(short(file("a")), short(file("b"))), ["Inner", "Out", "Outer"]);
  // A name for a type that was there without one does not change that type.
  assert.deepEqual(changedBetween(short(file("a", "")), short(file("a"))), ["Inner"]);
  // A change that comes from another file is not in the parts.
  const imports = 'import { z } from "zod";\nimport { Far } from "./far";\n';
  const user = new Declaration(short(imports + file("b: Far; a")));
  const changesOf = (specifier) => new Set(specifier === "./far" ? ["Far"] : []);
  assert.deepEqual([...user.receive(changesOf)].sort(), ["Far", "Inner", "Out", "Outer"]);
});

test("the names a file exports keep their types when only a function body changes", () => {
  const file = (body, parameter = "a: string", field = "x: 1") =>
    `import { b } from "./b";\nconst own = ${body};\ntype T = {\n  ${field};\n};\nexport function f(${parameter}): T {\n  return ${body};\n}\nexport class C {\n  m(${parameter}): void {\n    b(${body});\n  }\n}\n`;
  const isSame = (after) => surfaceOf(file("1")) === surfaceOf(after);
  assert.equal(isSame(file("2")), true);
  assert.equal(isSame(file("1", "a: number")), false);
  assert.equal(isSame(file("1", "a: string", "x: 2")), false);
  assert.equal(isSame(`${file("1")}export const z = 1;\n`), false);
});

test("a comment inside a declaration does not hide the names around it", () => {
  const text = (type) =>
    `export interface A {\n    /** One line.\nAnother, not indented. */\n    a: ${type};\n}\nexport type B = 1;\n`;
  assert.deepEqual(changedBetween(text("string"), text("number")), ["A"]);
});

test("a type used by a global block leads to the names and modules the block adds", () => {
  const using = (text, ...names) => {
    const { words, modules } = new Declaration(text).globalsUsing(new Set(names));
    return [[...words].sort(), [...modules]];
  };
  const text =
    'import { Host } from "./host";\ndeclare global {\n    interface Window {\n        host?: Host;\n    }\n}\ndeclare module "react" {\n    interface Props {\n        host: Other;\n    }\n}\n';
  assert.deepEqual(using(text, "Host"), [["host"], []]);
  assert.deepEqual(using(text, "Other"), [[], ["react"]]);
  assert.deepEqual(using(text, "Unrelated"), [[], []]);
});

test("a run loads the installed global types that something in it mentions, and no others", () => {
  const texts = {
    "node_modules/@types/node/index.d.ts": "declare var process: { env: object };",
    "node_modules/words/index.d.ts":
      "// Zap\nexport {};\ndeclare global { interface Zap { inner: 1 } interface Window { zap: Zap } }",
    "node_modules/script/index.d.ts": 'declare module "script/virtual" { export const a: string; }',
    "node_modules/plugin/index.d.ts":
      'import "host";\ndeclare module "host" { interface Commands { bold(): void } }',
    "node_modules/host/index.d.ts": "export interface Commands {}",
    "node_modules/user/index.d.ts": 'import { Commands } from "host";\nexport type C = Commands;',
    "node_modules/zapper/index.d.ts": "export type Z = Zap; export type W = Window;",
    "node_modules/empty/index.d.ts":
      "export {};\ndeclare global { interface Window {} interface Blob {} }",
    "node_modules/odd/index.d.ts": "declare var odd: { a: 1 };\n}",
  };
  const file = (name) => `node_modules/${name}/index.d.ts`;
  const imports = { [file("plugin")]: [file("host")], [file("user")]: [file("host")] };
  const roots = ["@types/node", "words", "script", "plugin", "empty", "odd"].map(file);
  const { saved } = InstalledGlobals.build({
    roots,
    read: (name) => texts[name],
    references: (name) => imports[name] ?? [],
    direct: ["host", "user", "zapper"].map(file),
    libs: ["interface Window {\n}\ndeclare var window: Window;\ninterface Blob {\n}\n"],
    targets: [],
  });
  const globals = new InstalledGlobals(JSON.parse(JSON.stringify(saved)));
  const chosen = (text, ...packages) => {
    const { files, total } = globals.choose([
      globals.ask(text),
      globals.askOfImports(packages.map(file)),
    ]);
    if (total.isUnknown) return "all";
    return [...files].map((name) => name.split("/").at(-2)).filter((name) => name !== "node");
  };
  // One that cannot be read is always there.
  assert.deepEqual(chosen("const a = inner; // Zap"), ["odd"]);
  assert.deepEqual(chosen("let a: Zap;"), ["odd", "words"]);
  assert.deepEqual(chosen("window as Window"), ["odd", "words"]);
  assert.deepEqual(chosen('import { a } from "script/virtual";'), ["odd", "script"]);
  // Additions to a package count when it is loaded, by whoever.
  assert.deepEqual(chosen("Commands"), ["odd"]);
  assert.deepEqual(chosen("", "user"), ["odd", "plugin"]);
  assert.deepEqual(chosen("", "zapper"), ["odd", "words"]);
  assert.equal(chosen("", "new-package"), "all");
});

test("a file that only adds to packages is told from one that adds global names too", () => {
  const adds = 'import "a";\ndeclare module "@s/a/deep" { interface P { b: 1 } }\n';
  assert.deepEqual(packagesAddedTo(adds), ["@s/a"]);
  assert.equal(packagesAddedTo(`${adds}declare global { var x: 1 }`), null);
  assert.equal(packagesAddedTo('declare module "whole" { export const a: 1; }'), null);
  assert.equal(packagesAddedTo('import "a";\ndeclare module "./own" { interface P {} }'), null);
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
  const check = (cwd = root, ...args) => {
    const script = path.join(scripts, "fork-typecheck.mjs");
    const result = spawnSync(process.execPath, [script, ...args], { cwd, encoding: "utf8", env });
    return { ok: result.status === 0, output: result.stdout + result.stderr };
  };
  return { root, write, check, env };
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

test("a commit does not start another check of what passed", (t) => {
  const { root, write, check } = createRepo(t);
  const git = (...args) => spawnSync("git", args, { cwd: root });
  check();
  git("add", ".");
  assert.match(check().output, /passed: 0 checked, 2 unchanged/);
  write("packages/app/src/a-new.ts", "export const added = 1;\n");
  write("packages/app/src/other.ts", "export const other = 2;\n");
  assert.match(check().output, /passed: 1 checked, 1 unchanged/);
  git("add", ".");
  assert.match(check().output, /passed: 0 checked, 2 unchanged/);
});

test("the first check in another worktree starts from this one's state", (t) => {
  const { root, check } = createRepo(t);
  const git = (...args) =>
    spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: root });
  check();
  git("add", ".");
  git("commit", "-qm", "first");
  const other = path.join(root, ".dev/other");
  git("worktree", "add", "-q", other);
  symlinkSync(path.join(scripts, "../node_modules"), path.join(other, "node_modules"));
  assert.match(check(other).output, /passed: 0 checked, 2 unchanged/);
  writeFileSync(path.join(other, "packages/protocol/src/file.ts"), "export interface File {}\n");
  assert.match(check(other).output, /src\/use\.ts\(2,\d+\): error TS2339/);
  assert.equal(check().ok, true);
});

test("deleting a file and adding one are both noticed", (t) => {
  const { root, write, check } = createRepo(t);
  // A package without any file is an error of its own.
  write("packages/protocol/src/kept.ts", "export const kept = 1;\n");
  assert.equal(check().ok, true);
  write("packages/app/src/new.ts", "export const wrong: string = 1;\n");
  assert.match(check().output, /src\/new\.ts\(1,\d+\): error TS2322/);
  rmSync(path.join(root, "packages/app/src/new.ts"));
  assert.equal(check().ok, true);
  rmSync(path.join(root, "packages/protocol/src/file.ts"));
  assert.match(check().output, /src\/load\.ts\(1,\d+\): error TS2307/);
  // One of them imports the other, and both are gone.
  rmSync(path.join(root, "packages/app/src/load.ts"));
  rmSync(path.join(root, "packages/app/src/use.ts"));
  const { ok, output } = check();
  assert.equal(ok, true, output);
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

test("another version of an installed package is checked where its types arrive", (t) => {
  const { write, check } = createRepo(t);
  const install = (version, type) => {
    write("package-lock.json", {
      packages: {
        "packages/app": { version },
        "packages/app/node_modules/lib": { version, dependencies: { inner: "*" } },
        "packages/app/node_modules/inner": { version },
      },
    });
    const own = "packages/app/node_modules";
    write(`${own}/inner/package.json`, { name: "inner", types: "index.d.ts" });
    write(`${own}/inner/index.d.ts`, `export interface Inner { ${type} }\n`);
    write(`${own}/lib/package.json`, { name: "lib", types: "index.d.ts" });
    write(`${own}/lib/index.d.ts`, 'import { Inner } from "inner";\nexport type Lib = Inner;\n');
  };
  install("1", "x: number");
  const near = 'import type { Lib } from "lib";\nexport declare function lib(): Lib;\n';
  write("packages/app/src/near.ts", near);
  write("packages/app/src/far.ts", 'import { lib } from "./near";\nexport const x = lib().x;\n');
  assert.equal(check().ok, true);
  install("2", "y: number");
  assert.match(check().output, /src\/far\.ts\(2,\d+\): error TS2339/);
  install("3", "x: number");
  assert.equal(check().ok, true);
});

test("another version of the compiler checks every file again, another package does not", (t) => {
  const { root, write } = createRepo(t);
  const lock = (name, version) => {
    // Nothing is installed in this place, so only the name can decide.
    const at = `packages/app/node_modules/${name}`;
    write("package-lock.json", { packages: { [at]: { version } } });
    const args = ["hash-object", "-w", "package-lock.json"];
    const id = spawnSync("git", args, { cwd: root, encoding: "utf8" }).stdout.trim();
    return { lock: id, patches: {} };
  };
  const changed = (name) => changedPackages(root, lock(name, "7.1.2"), lock(name, "7.1.3"));
  for (const compiler of [
    "@typescript/typescript-linux-x64",
    "@typescript/native-preview",
    "typescript",
  ]) {
    assert.equal(changed(compiler), null, compiler);
  }
  assert.deepEqual([...changed("no-compiler")], ["no-compiler"]);
});

test("a path a package newly exports is found, and one it no longer exports is missed", (t) => {
  const { root, write, check } = createRepo(t);
  const manifest = path.join(root, "packages/protocol/package.json");
  const before = readFileSync(manifest, "utf8");
  const user = 'import type { Extra } from "@x/protocol/deep/extra";\nexport type E = Extra;\n';
  write("packages/app/src/extra.ts", user);
  assert.match(check().output, /src\/extra\.ts\(1,\d+\): error TS2307/);
  write("packages/protocol/src/extra.ts", "export interface Extra { x: number }\n");
  const types = { "./*": "./dist/*.d.ts", "./deep/extra": "./dist/extra.d.ts" };
  const exports = Object.entries(types).map(([name, file]) => [name, { types: file }]);
  writeFileSync(
    manifest,
    JSON.stringify({ ...JSON.parse(before), exports: Object.fromEntries(exports) }),
  );
  const found = check();
  assert.equal(found.ok, true, found.output);
  writeFileSync(manifest, before);
  assert.match(check().output, /src\/extra\.ts\(1,\d+\): error TS2307/);
});

test("files another package deletes together are missed where they were used", (t) => {
  const { root, write, check } = createRepo(t);
  const remove = (file) => rmSync(path.join(root, file));
  write("packages/protocol/src/inner.ts", "export interface Inner { x: number }\n");
  const outer = 'import type { Inner } from "./inner";\nexport interface Outer { inner: Inner }\n';
  write("packages/protocol/src/outer.ts", outer);
  const user = 'import type { Outer } from "@x/protocol/outer";\nexport type O = Outer;\n';
  write("packages/app/src/user.ts", user);
  assert.equal(check().ok, true);
  remove("packages/protocol/src/inner.ts");
  remove("packages/protocol/src/outer.ts");
  assert.match(check().output, /src\/user\.ts\(1,\d+\): error TS2307/);
  remove("packages/app/src/user.ts");
  const { ok, output } = check();
  assert.equal(ok, true, output);
});

test("a new script with its types beside it is read by those types", (t) => {
  const { root, write, check } = createRepo(t);
  const config = path.join(root, "packages/app/tsconfig.json");
  const { compilerOptions } = JSON.parse(readFileSync(config, "utf8"));
  const options = { ...compilerOptions, allowJs: true };
  write("packages/app/tsconfig.json", { include: ["src/**/*.ts"], compilerOptions: options });
  assert.equal(check().ok, true);
  write("packages/app/src/scene.js", "export const other = 1;\n");
  write("packages/app/src/scene.d.ts", "export interface Scene { x: number }\n");
  const user = 'import type { Scene } from "./scene.js";\nexport type S = Scene;\n';
  write("packages/app/src/about-scene.ts", user);
  assert.equal(check().ok, true);
  write("packages/app/src/about-scene.ts", `${user}export const x = 1;\n`);
  const { ok, output } = check();
  assert.equal(ok, true, output);
});

test("a new script is found beside a new source of the same name that imports it", (t) => {
  const { root, write, check } = createRepo(t);
  const config = path.join(root, "packages/app/tsconfig.json");
  const { compilerOptions } = JSON.parse(readFileSync(config, "utf8"));
  const options = { ...compilerOptions, allowJs: true };
  write("packages/app/tsconfig.json", { include: ["src/**/*.ts"], compilerOptions: options });
  assert.equal(check().ok, true);
  write("packages/app/src/serve.mjs", "export const port = 1;\n");
  const source = (type) =>
    `import { port } from "./serve.mjs";\nexport const own: ${type} = port;\n`;
  write("packages/app/src/serve.ts", source("number"));
  const { ok, output } = check();
  assert.equal(ok, true, output);
  write("packages/app/src/serve.ts", source("string"));
  assert.match(check().output, /src\/serve\.ts\(2,14\): error TS2322/);
});

test("--bail stops after the first errors and the next check finds the others", (t) => {
  const { write, check } = createRepo(t);
  assert.equal(check().ok, true);
  for (let i = 0; i < 300; i++) {
    write(`packages/app/src/many/${i}.ts`, "export const wrong: string = 1;\n");
  }
  const { ok, output } = check(undefined, "--bail");
  assert.equal(ok, false);
  assert.match(output, /stopped here, \d+ files not checked/);
  assert.equal(check().output.match(/error TS2322/g).length, 300);
});

test("a new file is found by a file that is checked in an earlier run than it", (t) => {
  const { write, check } = createRepo(t);
  assert.equal(check().ok, true);
  for (let i = 0; i < 300; i++) write(`packages/app/src/many/${i}.ts`, `export const n = ${i};\n`);
  write("packages/app/src/zz/last.ts", "export const last = 1;\n");
  write("packages/app/src/other.ts", 'import { last } from "./zz/last";\nexport const a = last;\n');
  const { ok, output } = check();
  assert.equal(ok, true, output);
  write("packages/app/src/zz/last.ts", 'export const last = "1";\n');
  write("packages/app/src/use.ts", 'import { a } from "./other";\nexport const b: number = a;\n');
  assert.match(check().output, /src\/use\.ts\(2,14\): error TS2322/);
});

test("a check that was stopped forgets nothing, a new file included", async (t) => {
  const { root, write, check, env } = createRepo(t);
  assert.equal(check().ok, true);
  for (const delay of [100, 150, 200, 250, 300, 400]) {
    write(`packages/app/src/new-${delay}.ts`, "export const wrong: string = 1;\n");
    const running = spawn(process.execPath, [path.join(scripts, "fork-typecheck.mjs")], {
      cwd: root,
      env,
      stdio: "ignore",
      detached: true,
    });
    const ended = once(running, "exit");
    await sleep(delay);
    if (running.exitCode === null) process.kill(-running.pid, "SIGTERM");
    await ended;
    const { output } = check();
    assert.match(output, new RegExp(`new-${delay}\\.ts\\(1,14\\): error TS2322`));
  }
});

test("an edit during a check, undone after it, leaves no wrong answer", async (t) => {
  const { root, write, check, env } = createRepo(t);
  const file = "packages/app/src/other.ts";
  const good = "export const other = 1;\n";
  const wrong = "export const other: string = 1;\n";
  assert.equal(check().ok, true);
  for (const delay of [40, 80, 120, 160, 240, 320]) {
    // So that this check has something to do.
    write("packages/app/src/more.ts", `export const more = ${delay};\n`);
    write(file, good);
    const running = spawn(process.execPath, [path.join(scripts, "fork-typecheck.mjs")], {
      cwd: root,
      env,
      stdio: "ignore",
    });
    const ended = once(running, "exit");
    await sleep(delay);
    write(file, wrong);
    await ended;
    write(file, good);
    const after = check();
    assert.equal(after.ok, true, `${delay} ms: ${after.output}`);
    write(file, wrong);
    assert.equal(check().ok, false, `${delay} ms`);
    write(file, good);
  }
});

test("a light check never starts the first check of a big package", (t) => {
  const { root, write, check } = createRepo(t);
  write("packages/app/src/other.ts", "export const other: string = 1;\n");
  const light = () => check(root, "--light");
  const refused = light();
  assert.equal(refused.ok, false);
  assert.match(refused.output, /packages\/protocol: ok/);
  assert.match(refused.output, /NOT CHECKED: too big for --light/);
  assert.doesNotMatch(refused.output, /error TS/, "nothing read the app");
  write("packages/app/src/other.ts", "export const other = 1;\n");
  assert.equal(check().ok, true);
  write("packages/app/src/other.ts", "export const other: string = 1;\n");
  assert.match(light().output, /other\.ts\(1,\d+\): error TS2322/, "a small one runs");
});

test("after an edit everything is checked, so the check the agent runs has nothing to do", async (t) => {
  const { root, write, check, env } = createRepo(t);
  assert.equal(check().ok, true);
  env.HOME = mkdtempSync(path.join(os.tmpdir(), "fork-typecheck-home-"));
  t.after(() => rmSync(env.HOME, { recursive: true, force: true }));
  // Enough memory, whatever this machine has.
  env.HEAVY_MEMINFO = path.join(env.HOME, "meminfo");
  env.AGENT_ROOM_CG = env.HOME;
  writeFileSync(env.HEAVY_MEMINFO, "MemAvailable: 8000000 kB\n");
  const lock = path.join(env.HOME, ".paseo-fork-build/after-edit.lock");
  const edited = () =>
    spawn(process.execPath, [path.join(scripts, "fork-after-edit.mjs")], {
      cwd: root,
      env,
      stdio: "ignore",
    });
  write("packages/app/src/other.ts", "export const other = 2;\n");
  const worker = edited();
  while (!existsSync(lock)) {
    assert.equal(worker.exitCode, null, "it ended without a check");
    await sleep(20);
  }
  write("packages/app/src/other.ts", "export const other = 3;\n");
  await once(edited(), "exit");
  await once(worker, "exit");
  assert.equal(existsSync(lock), false);
  assert.match(check().output, /passed: 0 checked, 2 unchanged/);
});

/** A line each of these settings finds a mistake in, and no other does. */
const MISTAKES = {
  noImplicitReturns: "export function returns(a: boolean): number | undefined { if (a) return 1; }",
  noUnusedLocals: "export function locals(): void { const unused = 1; }",
  noUnusedParameters: "export function parameters(unused: number): void {}",
  noFallthroughCasesInSwitch:
    "export function falls(a: number): void { switch (a) { case 1: falls(2); case 2: falls(3); } }",
  noImplicitOverride: "class A { m(): void {} }; export class B extends A { m(): void {} }",
  noUncheckedIndexedAccess: "export const at = (list: number[]): number => list[0];",
};

test("rule: a package's stricter settings find its own mistakes and none in a package it uses", (t) => {
  const { root, write, check } = createRepo(t);
  const settings = Object.keys(MISTAKES);
  // Another file reads the private member, so the app loads this file's source and not only its
  // declaration.
  const box = `export class Box { private lid = 1; }\n${Object.values(MISTAKES).join("\n")}\n`;
  write("packages/protocol/src/box.ts", box);
  write(
    "packages/protocol/src/lid.ts",
    'import { Box } from "./box";\nconst box = new Box();\nexport const lid = box["lid"];\n',
  );
  write(
    "packages/protocol/src/shelf.ts",
    'import { Box } from "./box";\nexport const shelf = { box: new Box() };\n',
  );
  const config = path.join(root, "packages/app/tsconfig.json");
  const { compilerOptions, include } = JSON.parse(readFileSync(config, "utf8"));
  const using = 'import { shelf } from "@x/protocol/shelf";\nexport const box = shelf.box;\n';
  const errorLines = (output) =>
    [...output.matchAll(/^(\S+)\((\d+),\d+\): error/gm)].map(([, file, line]) => `${file}:${line}`);

  assertProperty(
    property(
      subarray(settings, { minLength: 1 }),
      subarray(settings),
      subarray(settings),
      (strict, first, second) => {
        const options = Object.fromEntries(strict.map((name) => [name, true]));
        write("packages/app/tsconfig.json", {
          compilerOptions: { ...compilerOptions, ...options },
          include,
        });
        // The first check loads the whole package, the second one only what changed.
        for (const [round, mistakes] of [first, second].entries()) {
          const lines = mistakes.map((name) => MISTAKES[name]).join("\n");
          write("packages/app/src/shelf.ts", `${using}export const round = ${round};\n${lines}\n`);
          const expected = mistakes.flatMap((name, index) =>
            strict.includes(name) ? [`src/shelf.ts:${index + 4}`] : [],
          );
          const { ok, output } = check();
          assert.deepEqual(errorLines(output), expected, output);
          assert.equal(ok, expected.length === 0, output);
        }
      },
    ),
    { numRuns: 8 },
  );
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

test("a wait for the turn of a big job is not an error", (t) => {
  const { root, write, check, env } = createRepo(t);
  write(
    "packages/app/src/private.ts",
    "interface Hidden { x: number }\nexport function make() { return class { #x = 1; h!: Hidden }; }\n",
  );
  const waits = 'echo "heavy: waiting, another heavy job runs" >&2';
  write("bin/heavy", `#!/bin/sh\n${waits}\nexec "$@"\n`);
  chmodSync(path.join(root, "bin/heavy"), 0o755);
  delete env.HEAVY_HELD;
  env.PATH = `${path.join(root, "bin")}${path.delimiter}${env.PATH}`;
  const first = check();
  assert.match(first.output, /waiting for a turn/);
  assert.equal(first.ok, true, first.output);
  write("packages/app/src/other.ts", "export const other: string = 1;\n");
  assert.match(check().output, /error TS2322/);
});
