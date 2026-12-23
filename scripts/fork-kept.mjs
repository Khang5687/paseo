#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// What the compilers of a whole phone app made, kept from one GitHub job to the next, so only
// changed native code is compiled again. It travels as an artifact: these folders are larger than
// the 10 GB all caches of the repo share. See "Whole phone apps" in docs/fork-updates.md.
//
//   node scripts/fork-kept.mjs restore <name>
//       unpacks the newest artifact <name> this workflow's runs of main made; none is no failure
//   node scripts/fork-kept.mjs pack <name> <folder>...
//       packs the folders into $RUNNER_TEMP/<name>.tar.zst for actions/upload-artifact
//
// Every tool that reads a kept folder checks its inputs itself: Gradle, ccache and Xcode's
// compilation cache by content, ninja and Xcode's build system by a file's time. A checkout gives
// every file a new time, so restore gives the files that are still the same their old one back.
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { download, ghJson, runner } from "./fork-artifacts.mjs";
import { createTimer } from "./fork-build-lib.mjs";
import { isMainModule } from "./is-main-module.mjs";
import { REPO } from "./fork-release-lib.mjs";

/**
 * The newest artifact of `artifacts` that a run of `branch` in the repo itself made. Anyone's pull
 * request can upload an artifact of any name from a fork of the repo.
 */
export function newestKept(artifacts, { branch = "main" } = {}) {
  return artifacts
    .filter(({ expired, workflow_run: run }) => {
      if (expired || run?.head_branch !== branch) return false;
      return run.head_repository_id !== undefined && run.head_repository_id === run.repository_id;
    })
    .toSorted((a, b) => b.created_at.localeCompare(a.created_at))[0];
}

/** The files of the repo in the folder `cwd` that lie in `folders`. */
export function trackedIn(folders, cwd = process.cwd()) {
  const inside = folders.filter((folder) => !path.relative(cwd, folder).startsWith(".."));
  if (inside.length === 0) return [];
  const listed = execFileSync("git", ["ls-files", "-z", "--", ...inside], {
    cwd,
    encoding: "utf8",
  });
  return listed.split("\0").filter(Boolean);
}

// Travels in node_modules, which the iPhone build keeps.
const SOURCES = "node_modules/.fork-kept-sources.json";

/** The files under packages/ git tracks, with the id of their content. */
function sources(root) {
  const listed = execFileSync("git", ["ls-files", "-s", "-z", "--", "packages"], {
    cwd: root,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  return listed
    .split("\0")
    .filter((line) => line.startsWith("100"))
    .map((line) => ({ file: line.slice(line.indexOf("\t") + 1), blob: line.split(" ")[1] }));
}

/** Writes down when each source was last changed, for restoreTimes in the next job. */
export function saveTimes(root) {
  const times = sources(root).map(({ file, blob }) => {
    return [file, [blob, Math.floor(statSync(path.join(root, file)).mtimeMs / 1000)]];
  });
  writeFileSync(path.join(root, SOURCES), JSON.stringify(Object.fromEntries(times)));
}

/**
 * Gives every source the time it had in the kept build when its content is the same, else `now`.
 * In whole seconds, which survive the trip through JSON. Returns how many are the same.
 */
export function restoreTimes(root, now = Math.floor(Date.now() / 1000)) {
  const file = path.join(root, SOURCES);
  const old = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  let same = 0;
  for (const { file: name, blob } of sources(root)) {
    const known = old[name]?.[0] === blob;
    if (known) same++;
    const seconds = known ? old[name][1] : now;
    utimesSync(path.join(root, name), seconds, seconds);
  }
  return same;
}

async function restore(name, { log, run }) {
  const query = `repos/${REPO}/actions/artifacts?name=${name}&per_page=100`;
  const branch = process.env.GITHUB_REF_NAME ?? "main";
  const artifact = newestKept(ghJson("api", query).artifacts, { branch });
  if (!artifact) return log(`no ${name} is kept yet`);
  log(`${name} of ${artifact.created_at}, ${(artifact.size_in_bytes / 1024 ** 3).toFixed(1)} GB`);
  const dir = mkdtempSync(path.join(process.env.RUNNER_TEMP ?? os.tmpdir(), "fork-kept-"));
  try {
    await download({ artifact, dir, run });
    run("sh", [
      "-c",
      `zstd -q -d -T0 --long=27 -c "$0" | tar -xf - -C /`,
      `${dir}/${name}.tar.zst`,
    ]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function pack(name, folders, { log, run }) {
  const found = folders
    .map((folder) => path.resolve(folder))
    .filter((folder) => existsSync(folder));
  // Restoring would put an old commit's files over the checkout.
  const tracked = trackedIn(found);
  if (tracked.length > 0) throw new Error(`git tracks files in there: ${tracked[0]}`);
  saveTimes(process.cwd());
  for (const folder of found) run("du", ["-sh", folder]);
  const target = path.join(process.env.RUNNER_TEMP, `${name}.tar.zst`);
  const relative = found.map((folder) => folder.slice(1));
  const script = `out=$1; shift; tar --format=pax -cf - -C / "$@" | zstd -q -T0 -3 --long=27 -o "$out"`;
  run("sh", ["-c", script, "pack", target, ...relative]);
  run("du", ["-sh", target]);
  log(`packed ${found.length} of ${folders.length} folders`);
}

if (isMainModule(import.meta.url)) {
  const log = (message) => process.stderr.write(`[fork-kept] ${message}\n`);
  const [command, name, ...folders] = process.argv.slice(2);
  const timer = createTimer(log);
  const tools = { log, run: runner(log) };
  const started = Date.now();
  if (command === "restore" && name) {
    try {
      await restore(name, tools);
    } catch (error) {
      // Without it the build compiles everything, as the first one did.
      log(`not restored: ${error.message}`);
    }
    log(`${restoreTimes(process.cwd())} sources are the same as then`);
  } else if (command === "pack" && folders.length > 0) {
    pack(name, folders, tools);
  } else {
    process.stderr.write("usage: fork-kept.mjs restore <name> | pack <name> <folder>...\n");
    process.exit(2);
  }
  timer.record(command, (Date.now() - started) / 1000);
}
