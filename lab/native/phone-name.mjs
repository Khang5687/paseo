// Lab only. phone-name.mjs <name>, in the checkout: the app gets its own package name and link scheme, and the lab driver.
import { readFileSync, writeFileSync } from "node:fs";
const name = process.argv[2];
function edit(path, changes) {
  let text = readFileSync(path, "utf8");
  for (const [from, to] of changes) {
    if (!text.includes(from)) throw new Error(`${path}: no ${from}`);
    text = text.replace(from, () => to);
  }
  writeFileSync(path, text);
}
edit("packages/app/app.config.js", [
  ['packageId: "sh.paseo.debug"', `packageId: "sh.paseo.speed${name}"`],
  ['name: "Paseo Debug"', `name: "Speed ${name}"`],
  ['scheme: "paseo"', `scheme: "paseospeed${name}"`],
]);
const early = 'import "./src/polyfills/install-early";';
edit("packages/app/index.ts", [[early, `${early}\nimport "./src/speed-driver";`]]);
