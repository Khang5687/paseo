// Lab only. modtimes.mjs <index.js> <index.js.map> <names.json>: every module says when it began and how long it took,
// in global.__modtimes, and names.json says which file each number is.
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
const { TraceMap, originalPositionFor } = createRequire(`${process.cwd()}/package.json`)("@jridgewell/trace-mapping");
const [bundle, map, names] = process.argv.slice(2);
let text = readFileSync(bundle, "utf8");
const call = /\n(\s*)(factory\(\n[\s\S]*?dependencyMap,?\s*\);)/;
const found = call.exec(text);
if (!found) throw new Error("the way Metro runs a module looks different");
const trace = new TraceMap(readFileSync(map, "utf8"));
const lines = text.split("\n");
const starts = lines.flatMap((line, at) => (line.startsWith("__d(") ? [at] : []));
const list = {};
starts.forEach((start, index) => {
  const block = lines.slice(start, starts[index + 1] ?? lines.length);
  const id = [...block.join("\n").matchAll(/\}\)?, ?(\d+), ?[[{]/g)].at(-1)?.[1];
  if (!id) return;
  for (const [at, line] of block.entries()) {
    const { source } = originalPositionFor(trace, { line: start + at + 1, column: line.search(/\S|$/) });
    if (!source || source.startsWith("\0")) continue;
    list[id] = source.replace(/^.*\/(node_modules|packages)\//, "$1/");
    return;
  }
});
text = text.replace(
  call,
  (_, space, run) =>
    // One line stays one line longer: the lines after it move, and only a build with this in it cares.
    `\n${space}const modAt = global.nativePerformanceNow?.() ?? 0;\n${space}${run}\n${space}(global.__modtimes ??= []).push([moduleId, modAt, global.nativePerformanceNow?.() ?? 0]);`,
);
writeFileSync(bundle, text);
writeFileSync(names, JSON.stringify(list));
console.log(Object.keys(list).length, "modules named");
