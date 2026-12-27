// Fork-only (Khang5687/paseo); never upstreamed.
// Which installed packages differ after a change to package-lock.json or patches/. Used by
// fork-typecheck.mjs. Most lockfile changes only hold new versions of this repo's own packages, and
// the rest are about a few packages that few files import.
import { spawnSync } from "node:child_process";
import { globSync, readFileSync } from "node:fs";
import path from "node:path";
import { packageAt } from "./fork-typecheck-globals.mjs";

const LOCKFILE = "package-lock.json";
const DEPENDENCIES = ["dependencies", "peerDependencies", "optionalDependencies"];
/** What decides an installed package's files and where its own imports lead. */
const DECIDING = ["version", "resolved", "integrity", "link", ...DEPENDENCIES];
const COMPILER = /^(?:typescript|@typescript\/(?:native-preview|typescript-))/;
const TYPES = /(?:^|\/)node_modules\/@types\/[^/]+$/;
// With more changed packages than this, reading their declarations takes longer than it saves.
const MANY = 60;

/** The content ids of everything that decides what is installed, from git's listing. */
export function installInputs(files) {
  const patches = [...files].filter(([file]) => file.startsWith("patches/"));
  return { lock: files.get(LOCKFILE), patches: Object.fromEntries(patches) };
}

const git = (root, args) =>
  spawnSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });

/** Keeps a lockfile that is not committed yet, so a later check can compare with it. */
export function keepLockfile(root) {
  git(root, ["hash-object", "-w", LOCKFILE]);
}

const describe = (entry) => entry && JSON.stringify(DECIDING.map((field) => entry[field]));

/** `@scope+name+1.2.3.patch` patches `@scope/name`; `a++b+1.0.0.patch` the `b` inside `a`. */
function patchedPackage(file) {
  const parts = path.posix.basename(file, ".patch").split("++").at(-1).split("+");
  return parts[0].startsWith("@") ? `${parts[0]}/${parts[1]}` : parts[0];
}

/** Whether a package's declarations add types to files that do not import it. */
function addsGlobals(root, folder) {
  return globSync("**/*.d.{ts,mts,cts}", { cwd: path.join(root, folder) }).some((file) => {
    const text = readFileSync(path.join(root, folder, file), "utf8");
    return (
      /\bdeclare\s+(?:global\b|module\s+["'])/.test(text) || !/^\s*(import|export)\b/m.test(text)
    );
  });
}

/**
 * The names of the packages that changed and of those that depend on one of them; null when every
 * file has to be checked again.
 */
export function changedPackages(root, before, after) {
  const names = new Set();
  const folders = [];
  for (const file of new Set([...Object.keys(before.patches), ...Object.keys(after.patches)])) {
    if (before.patches[file] === after.patches[file]) continue;
    const name = patchedPackage(file);
    names.add(name);
    folders.push(`node_modules/${name}`);
  }
  if (before.lock === after.lock && names.size === 0) return names;

  const old = git(root, ["cat-file", "blob", before.lock]);
  if (old.status !== 0) return null;
  const locks = [
    JSON.parse(old.stdout).packages,
    JSON.parse(readFileSync(path.join(root, LOCKFILE), "utf8")).packages,
  ];
  for (const at of new Set(locks.flatMap(Object.keys))) {
    if (!at.includes("node_modules/") || describe(locks[0][at]) === describe(locks[1][at]))
      continue;
    if (TYPES.test(at) || COMPILER.test(at.slice(at.lastIndexOf("node_modules/") + 13)))
      return null;
    names.add(packageAt(at));
    folders.push(at);
  }
  if (folders.length > MANY || folders.some((folder) => addsGlobals(root, folder))) return null;
  followDependents(locks, names);
  return names;
}

/** Adds every package that depends on one of `names`, directly or not. */
function followDependents(locks, names) {
  const dependents = new Map();
  for (const [at, entry] of locks.flatMap(Object.entries)) {
    if (!at.includes("node_modules/")) continue;
    for (const name of DEPENDENCIES.flatMap((field) => Object.keys(entry[field] ?? {}))) {
      const users = dependents.get(packageAt(`node_modules/${name}`)) ?? [];
      dependents.set(packageAt(`node_modules/${name}`), [...users, packageAt(at)]);
    }
  }
  // The set grows while the loop runs.
  for (const name of names) for (const user of dependents.get(name) ?? []) names.add(user);
}
