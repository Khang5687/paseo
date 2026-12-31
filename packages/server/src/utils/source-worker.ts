/**
 * Node options for a worker thread whose entry is a `.ts` file. tsx registers itself on main threads
 * only, so a source run brings its own loader. It only strips types, so the entry and what it
 * imports cannot use parameter properties or enums.
 */
export function sourceWorkerExecArgv(): string[] {
  const loaderUrl = new URL("../terminal/terminal-ts-loader.mjs", import.meta.url).href;
  const importSource = `import { register } from "node:module"; register(${JSON.stringify(loaderUrl)});`;
  return [
    "--experimental-strip-types",
    "--import",
    `data:text/javascript,${encodeURIComponent(importSource)}`,
  ];
}
