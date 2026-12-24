// Fork-only (Khang5687/paseo); never upstreamed.
// Preload for package builds (NODE_OPTIONS=--import): every tsc emits the same files without
// checking types first, half of its time. fork-check.yml's jobs that only run tests use it, and so
// does fork-build.mjs, which checks the same commit; the `static` job builds without it, so a type
// error still fails the check there.
import path from "node:path";

if (path.basename(process.argv[1] ?? "") === "tsc") process.argv.push("--noCheck");
