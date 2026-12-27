// Lab, on the build machine only: GPUI wants a bundle of plain ASCII, and the minifier cannot
// escape letters inside String.raw. Writes them as \uXXXX, which means the same in a RegExp.
//   node lab/gpui/ascii.mjs [--dry]
//   node lab/gpui/ascii.mjs --count <bundle>     every place left in a built bundle
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const [mode, bundle] = process.argv.slice(2);
if (mode === "--count") {
  const text = readFileSync(bundle, "utf8");
  const places = [...text.matchAll(/[\u0080-\uffff]+/g)];
  console.log(`${places.length} places with other letters in ${bundle}`);
  for (const { index } of places.slice(0, 40)) {
    console.log(JSON.stringify(text.slice(Math.max(0, index - 60), index + 40)));
  }
  process.exit(0);
}

const files = execFileSync(
  "git",
  ["grep", "-lF", "String.raw`", "--", ":(glob)packages/*/src/**"],
  { encoding: "utf8" },
)
  .trim()
  .split("\n")
  // Tests and the web view's page are not in the GPUI bundle.
  .filter((file) => !/\.(test|gen)\.|\.web\./.test(file));
for (const file of files) {
  const before = readFileSync(file, "utf8");
  const after = before.replace(/String\.raw`[^`]*`/g, (template) =>
    template.replace(
      /[\u0080-\uffff]/g,
      (letter) => `\\u${letter.charCodeAt(0).toString(16).padStart(4, "0")}`,
    ),
  );
  if (after === before) continue;
  console.log(`${file}: written as \\uXXXX`);
  if (mode !== "--dry") writeFileSync(file, after);
}
