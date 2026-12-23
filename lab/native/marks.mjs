// Notes when the message list takes each step to its first place. For variants called mark..., built last: it edits node_modules.
import { readFileSync, writeFileSync } from "node:fs";

const steps = [
  ["function setInitialRenderState(ctx, {\n  didLayout,\n  didInitialScroll\n}) {", "didInitialScroll ? 'scrolled' : 'laid out'"],
  ["function evaluateBootstrapInitialScroll(ctx) {", "'pass'"],
  ["function dispatchInitialScroll(ctx, params) {", "'scroll to end ' + Math.round(params.resolvedOffset)"],
  ["  const checkHasScrolled = () => {", "'check, scrolled ' + state.hasScrolled"],
  ["function finishInitialScroll(ctx, options) {", "'finish'"],
];
for (const kind of ["mjs", "js"]) {
  const file = `node_modules/@legendapp/list/react-native.${kind}`;
  let text = readFileSync(file, "utf8");
  if (text.includes("global.__mark")) continue;
  for (const [line, name] of steps) {
    if (text.split(line).length !== 2) throw new Error(`${file}: ${line}`);
    text = text.replace(line, () => `${line}\n  global.__mark && global.__mark(${name});`);
  }
  writeFileSync(file, text);
}
