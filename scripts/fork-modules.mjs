// Fork-only (Khang5687/paseo); never upstreamed.
// The daemon's node_modules on their way from GitHub to the build host. A new lockfile or patch
// changes a few files of 850 MB, so only those travel when a daemon folder there still holds the
// packages of an earlier run. See "Built on GitHub" in docs/fork-updates.md.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

/** Says which run made the packages of a folder. It stays with them when they are hardlinked. */
const ORIGIN = "node_modules/.fork-modules.json";
// What is no package: our own notes, tools' caches, and libraries only the phone app loads. The
// install stamp says "all installed", which this is not.
const LEFT_OUT = /^node_modules\/(\.fork-[^/]+|\.cache|react-native-skia-[^/]+)$/;

/** The node_modules folders the daemon runs with; the phone app's and the website's are half. */
export function moduleFolders(root) {
  const packages = path.join(root, "packages");
  const own = (existsSync(packages) ? readdirSync(packages) : [])
    .filter((name) => name !== "app" && name !== "website")
    .map((name) => `packages/${name}/node_modules`);
  return ["node_modules", ...own].filter((folder) => existsSync(path.join(root, folder)));
}

/** Every file and link of those folders, by its path in `root`, with a hash of what it is. */
export function readModules(root) {
  const found = new Map();
  const visit = (folder) => {
    for (const entry of readdirSync(path.join(root, folder), { withFileTypes: true })) {
      const name = `${folder}/${entry.name}`;
      if (LEFT_OUT.test(name)) continue;
      const file = path.join(root, name);
      if (entry.isDirectory()) visit(name);
      else if (entry.isSymbolicLink()) found.set(name, `link ${readlinkSync(file)}`);
      else {
        const runs = lstatSync(file).mode & 0o100 ? "x" : "-";
        found.set(name, `${runs} ${createHash("sha256").update(readFileSync(file)).digest("hex")}`);
      }
    }
  };
  for (const folder of moduleFolders(root)) visit(folder);
  return found;
}

/** One hash of all of `files` (what `readModules` returns). */
export function modulesHash(files) {
  const hash = createHash("sha256");
  for (const name of [...files.keys()].toSorted()) hash.update(`${name}\0${files.get(name)}\0`);
  return hash.digest("hex");
}

/** The run whose packages `root` holds, or null. */
export function modulesRun(root) {
  const file = path.join(root, ORIGIN);
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")).run : null;
}

function tar(args, input) {
  const done = spawnSync("tar", args, { input, stdio: ["pipe", 2, 2] });
  if (done.status !== 0) throw new Error(`tar ${args[0]} failed (${done.status})`);
}

/** Packs the packages of `root`, made by run `run`, into the tar `file`. */
export function packModules({ root, file, run }) {
  const files = readModules(root);
  writeFileSync(path.join(root, ORIGIN), JSON.stringify({ run, hash: modulesHash(files) }));
  tar(["-cf", file, "-C", root, "--null", "-T", "-"], [ORIGIN, ...files.keys()].join("\0"));
  return files;
}

/** Writes into `dir` what turns the packages of `old` into those of `root`, already packed there. */
export function writeModulesDelta({ root, files, old, dir }) {
  const before = readModules(old);
  const changed = [...files.keys()].filter((name) => files.get(name) !== before.get(name));
  const removed = [...before.keys()].filter((name) => !files.has(name));
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, "removed"), removed.join("\0"));
  const list = [ORIGIN, ...changed].join("\0");
  tar(["-cf", path.join(dir, "changed.tar"), "-C", root, "--null", "-T", "-"], list);
  return { changed: changed.length, removed: removed.length };
}

/**
 * Fills the empty folder `target` with the packages of `base` and the changes in `dir`. The files
 * are hardlinks to those of `base`, where a daemon may run: a changed one is made anew, never
 * written through. Throws when the result is not what GitHub installed.
 *
 * No empty folder stays: Node looks for a package in the nearest folder of its name and fails there
 * when it is empty, also when the package itself moved to another node_modules. The hash cannot see
 * one, since it is over files.
 */
export function applyModulesDelta({ base, dir, target }) {
  for (const folder of moduleFolders(base)) {
    mkdirSync(path.dirname(path.join(target, folder)), { recursive: true });
    const from = path.join(base, folder);
    const done = spawnSync("cp", ["-al", from, path.join(target, folder)], { stdio: [0, 2, 2] });
    if (done.status !== 0) throw new Error(`cp -al ${from} failed (${done.status})`);
  }
  const removed = readFileSync(path.join(dir, "removed"), "utf8").split("\0").filter(Boolean);
  for (const name of removed) rmSync(path.join(target, name), { force: true });
  tar(["-xf", path.join(dir, "changed.tar"), "-C", target, "--unlink-first", "--recursive-unlink"]);
  const folders = moduleFolders(target).map((folder) => path.join(target, folder));
  const pruned = spawnSync("find", [...folders, "-type", "d", "-empty", "-delete"], {
    stdio: [0, 2, 2],
  });
  if (pruned.status !== 0) throw new Error(`could not clear empty folders (${pruned.status})`);
  const wanted = JSON.parse(readFileSync(path.join(target, ORIGIN), "utf8")).hash;
  const found = modulesHash(readModules(target));
  if (found !== wanted) throw new Error(`the packages are ${found}, not ${wanted}`);
}
