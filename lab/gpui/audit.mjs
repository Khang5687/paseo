// Lab: which phone-only packages went into the GPUI bundle, and which of them ask for a native
// part the Mac app does not have.   node lab/gpui/audit.mjs <bundle.map>
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const map = JSON.parse(readFileSync(process.argv[2], "utf8"));
const maps = map.sections ? map.sections.map((section) => section.map) : [map];
const WANTS =
  /\b(requireNativeModule|requireNativeView|requireNativeViewManager)\b[^(\n]*\(\s*["']([^"']+)/g;
const packages = new Map();
for (const { sources, sourcesContent } of maps) {
  for (const [i, source] of sources.entries()) {
    const file = [source, path.join("packages/app", source)].find((p) => existsSync(p));
    const text = sourcesContent?.[i] ?? (file ? readFileSync(file, "utf8") : "");
    const name =
      /node_modules\/((?:@[^/]+\/)?[^/]+)\/(?!.*node_modules)/.exec(source)?.[1] ?? "our own files";
    const entry = packages.get(name) ?? { files: 0, wants: [] };
    entry.files += 1;
    for (const match of text.matchAll(WANTS)) {
      entry.wants.push(match[2] + " in " + source.split("/").slice(-2).join("/"));
    }
    packages.set(name, entry);
  }
}
for (const [name, { files, wants }] of [...packages].toSorted()) {
  if (wants.length > 0 || /skia|webview|^expo|react-native-(?!gpui)/.test(name)) {
    console.log(name, files, "files", wants.length > 0 ? "| must have: " + wants.join(", ") : "");
  }
}
