import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { mentionedFiles } from "./fork-typecheck-affected.mjs";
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
  const references = ["/r/src/a.ts", "/r/src/b.web.tsx", "/r/src/c/index.ts", "/r/p/types/m.d.ts"];
  const paths = [
    ["@/*", ["/r/src/*"]],
    ["@x/p/m", ["/r/p/types/m.d.ts"]],
  ];
  const mentioned = (text) => mentionedFiles({ text, file: "/r/src/f.ts", references, paths });
  assert.deepEqual(mentioned('import type { A } from "./a";\nexport * from "react";'), [
    "/r/src/a.ts",
  ]);
  assert.deepEqual(mentioned('export declare const x: import("@/b").B;'), ["/r/src/b.web.tsx"]);
  assert.deepEqual(mentioned('import "@/c";\nimport { M } from "@x/p/m";'), [
    "/r/src/c/index.ts",
    "/r/p/types/m.d.ts",
  ]);
  assert.deepEqual(mentioned('import { Q } from "./gone";'), references);
  assert.deepEqual(mentioned("export {};"), []);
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

test("declarations that cannot be written are not errors in a package that writes none", (t) => {
  const { write, check } = createRepo(t);
  write(
    "packages/app/src/private.ts",
    "interface Hidden { x: number }\nexport function make() { return class { #x = 1; h!: Hidden }; }\nexport const Made = class { private p = 1 };\n",
  );
  assert.equal(check().ok, true);
  assert.equal(check().ok, true);
});
