// Lab: names our app imports from a phone package that the GPUI stand-in does not export.
//   node lab/gpui/adapter-gaps.mjs
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const app = "packages/app/";
const config = readFileSync(app + "gpui/desktop/metro.config.js", "utf8");
const adapters = new Map();
for (const [, quoted, bare, file] of config.matchAll(
  /^ {2}(?:"([^"]+)"|(\w+)): "([\w.-]+\.jsx?)",$/gm,
)) {
  adapters.set(quoted ?? bare, app + "gpui/adapters/" + file);
}
adapters.set("expo-notifications", app + "src/fdroid/expo-notifications.ts");
adapters.set("expo-camera", app + "src/fdroid/expo-camera.tsx");
const files = execFileSync("git", ["ls-files", app + "src", app + "modules"], { encoding: "utf8" })
  .split("\n")
  .filter((file) => /\.tsx?$/.test(file))
  .filter((file) => !/\.(test|web|electron|ios|android|d)\.|\/fdroid\/|e2e/.test(file));
for (const [name, adapter] of adapters) {
  const source = readFileSync(adapter, "utf8");
  if (/export \* from/.test(source)) console.log(name, "passes everything through in part");
  const missing = new Map();
  for (const file of files) {
    const text = readFileSync(file, "utf8");
    for (const [, type, list, from] of text.matchAll(
      /import (type )?(?:\w+, )?\{([^}]*)\} from "([^"]+)"/g,
    )) {
      if (type || from !== name) continue;
      for (const part of list.split(",")) {
        const wanted = part.trim().split(" as ")[0];
        if (!wanted || wanted.startsWith("type ")) continue;
        if (!new RegExp("\\b" + wanted + "\\b").test(source)) {
          missing.set(wanted, [...(missing.get(wanted) ?? []), file.replace(app, "")]);
        }
      }
    }
  }
  for (const [wanted, users] of missing) console.log(name, "lacks", wanted, "|", users.join(" "));
}
