// Fork-only (Khang5687/paseo); never upstreamed.
// R8 check for the fork APK: native libraries that find Java classes by name (JNI FindClass,
// GetMethodID) need those classes and their members kept as they are. A renamed or removed one
// is not an exception: the app aborts the first time native code reaches it ("java_class == null
// in call to GetMethodID"). See docs/realtime-voice.md, "Hey Jarvis".
//
//   node scripts/fork-android-r8.mjs <apk> <mapping.txt>   exit 1 when a needed class is stripped

import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Native libraries in the APK that look up Java classes by name, and the package they look up.
 * Add a library here when its AAR ships no keep rules and the app keeps them itself.
 */
export const JNI_LOOKUPS = [{ library: "libonnxruntime4j_jni.so", packagePath: "ai/onnxruntime/" }];

/** Class names (dotted) that a native library's strings name under `packagePath`. */
export function jniClassNames(bytes, packagePath) {
  const text = Buffer.from(bytes).toString("latin1");
  const escaped = packagePath.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");
  const names = new Set();
  for (const match of text.matchAll(new RegExp(`${escaped}[A-Za-z0-9_$/]+`, "g"))) {
    names.add(match[0].replaceAll("/", "."));
  }
  return [...names].sort();
}

/**
 * R8's mapping.txt as original class name -> { renamedTo, renamedMembers }. A class R8 removed
 * has no entry.
 */
export function parseMapping(text) {
  const classes = new Map();
  let current = null;
  for (const line of text.split("\n")) {
    if (line.startsWith("#") || line.trim() === "") continue;
    if (!line.startsWith(" ")) {
      const match = /^(\S+) -> (\S+):$/.exec(line);
      if (!match) continue;
      current = { renamedTo: match[2], renamedMembers: [] };
      classes.set(match[1], current);
      continue;
    }
    // "    int field -> a", "    1:2:void method(int) -> b", "    void <init>() -> <init>"
    const member = /^\s+(?:\d+:\d+:)?(\S+) ([^\s(]+)(\([^)]*\))?(?::\d+(?::\d+)?)? -> (\S+)$/.exec(
      line,
    );
    if (!current || !member) continue;
    const [, , name, , renamed] = member;
    // A member line naming another class's member ("a.b.C.m") is inlined code, not this class's.
    // Lambda bodies (`lambda$x$0`) are moved by desugaring even under -keep; native code never
    // names them.
    if (name.includes(".") || name.startsWith("lambda$") || renamed === name) continue;
    current.renamedMembers.push(`${name} -> ${renamed}`);
  }
  return classes;
}

/** What R8 did to each class a native library needs; empty when every one is kept as it is. */
export function strippedJniClasses(mapping, classNames) {
  const problems = [];
  for (const name of classNames) {
    const entry = mapping.get(name);
    if (!entry) problems.push(`${name}: removed`);
    else if (entry.renamedTo !== name) problems.push(`${name}: renamed to ${entry.renamedTo}`);
    else if (entry.renamedMembers.length > 0) {
      problems.push(`${name}: members renamed (${entry.renamedMembers.join(", ")})`);
    }
  }
  return problems;
}

/** Problems for one APK and its mapping; reads each library from the APK's first ABI that has it. */
export function checkApk(apkPath, mappingText) {
  const entries = execFileSync("unzip", ["-Z1", apkPath], { encoding: "utf8" }).split("\n");
  const mapping = parseMapping(mappingText);
  const problems = [];
  for (const { library, packagePath } of JNI_LOOKUPS) {
    const entry = entries.find((name) => name.startsWith("lib/") && name.endsWith(`/${library}`));
    if (!entry) {
      problems.push(`${library}: not in the APK`);
      continue;
    }
    const bytes = execFileSync("unzip", ["-p", apkPath, entry], { maxBuffer: 256 * 1024 * 1024 });
    const names = jniClassNames(bytes, packagePath);
    if (names.length === 0) problems.push(`${library}: names no class under ${packagePath}`);
    problems.push(...strippedJniClasses(mapping, names).map((problem) => `${library}: ${problem}`));
  }
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [apkPath, mappingPath] = process.argv.slice(2);
  if (!apkPath || !mappingPath) {
    process.stderr.write("usage: node scripts/fork-android-r8.mjs <apk> <mapping.txt>\n");
    process.exit(2);
  }
  const problems = checkApk(apkPath, readFileSync(mappingPath, "utf8"));
  for (const problem of problems) process.stderr.write(`[fork-android-r8] ${problem}\n`);
  if (problems.length > 0) {
    process.stderr.write(
      "[fork-android-r8] R8 stripped classes a native library finds by name; the app aborts when it reaches them. Add a keep rule (docs/realtime-voice.md, Hey Jarvis).\n",
    );
    process.exit(1);
  }
  process.stderr.write("[fork-android-r8] every class a native library names is kept\n");
}
