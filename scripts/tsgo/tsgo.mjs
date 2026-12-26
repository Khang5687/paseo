#!/usr/bin/env node
// TypeScript 7 from its platform packages. The `typescript` package itself has a `tsc` command, and
// `node_modules/.bin/tsc` has to stay the TypeScript 5 that the package builds use.
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const manifest = import.meta.resolve(
  `@typescript/typescript-${process.platform}-${process.arch}/package.json`,
);
const compiler = path.join(
  path.dirname(fileURLToPath(manifest)),
  "lib",
  process.platform === "win32" ? "tsc.exe" : "tsc",
);
const { status, error } = spawnSync(compiler, process.argv.slice(2), { stdio: "inherit" });
if (error) throw error;
process.exitCode = status ?? 1;
