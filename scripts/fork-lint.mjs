#!/usr/bin/env node
// `npm run lint` and the commit hook: oxlint, except that files which passed are not linted again
// while nothing in the checkout changes. The import rules read everything a file imports, so oxlint
// takes up to a second for one file, and an agent lints right before it commits.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { gitRoot } from "./fork-build-lib.mjs";
import { visibleFiles } from "./fork-typecheck.mjs";
import { writeJson } from "./fork-typecheck-program.mjs";

const STATE = ".dev/lint.json";
/** What lint reads: sources, its config and its own rules, and the lockfile for its version. */
const INPUT = /\.([cm]?[jt]sx?|json)$/;

/** The files that passed when the checkout was in the state `tree`. */
function readState(root) {
  try {
    return JSON.parse(readFileSync(path.join(root, STATE), "utf8"));
  } catch {
    return {};
  }
}

const args = process.argv.slice(2);
const root = gitRoot();
const files = args.map((file) => path.relative(root, path.resolve(file)));
const canRemember = args.length > 0 && !args.some((arg) => arg.startsWith("-"));

const oxlint = spawn(path.join(root, "node_modules/.bin/oxlint"), args, {
  stdio: canRemember ? ["ignore", "pipe", "pipe"] : "inherit",
});
let output = "";
oxlint.stdout?.on("data", (chunk) => (output += chunk));
oxlint.stderr?.on("data", (chunk) => (output += chunk));
const finished = new Promise((resolve, reject) => {
  oxlint.on("error", reject);
  oxlint.on("close", (code) => resolve(code ?? 1));
});

/** Whether the files passed before; oxlint, which started at the same time, is stopped then. */
async function hasPassed(tree) {
  const saved = readState(root);
  if (saved.tree !== tree || !files.every((file) => saved.files.includes(file))) return false;
  oxlint.kill();
  await finished;
  return true;
}

if (canRemember) {
  const inputs = [...(await visibleFiles(root))].filter(([file]) => INPUT.test(file));
  const tree = createHash("sha1").update(inputs.flat().join("\0")).digest("hex");
  if (await hasPassed(tree)) {
    console.log(`lint passed before for these ${files.length} files, and nothing changed since`);
  } else {
    process.exitCode = await finished;
    process.stdout.write(output);
    if (process.exitCode === 0) {
      const saved = readState(root);
      const known = saved.tree === tree ? saved.files : [];
      mkdirSync(path.join(root, ".dev"), { recursive: true });
      writeJson(path.join(root, STATE), { tree, files: [...new Set([...known, ...files])] });
    }
  }
} else {
  process.exitCode = await finished;
}
