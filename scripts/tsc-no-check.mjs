// Fork-only (Khang5687/paseo); never upstreamed.
// Preload for the package builds in fork-check.yml (NODE_OPTIONS=--import): every tsc emits the same
// JavaScript without checking types first, half of its time. The jobs that only run tests use it;
// the `static` job builds without it, so a type error still fails the check there.
import path from "node:path";

if (path.basename(process.argv[1] ?? "") === "tsc") process.argv.push("--noCheck");
