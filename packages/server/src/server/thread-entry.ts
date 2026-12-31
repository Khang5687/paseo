/** What `new Worker` needs to run a module of this package on a thread of its own. */
export interface ThreadEntry {
  url: URL;
  execArgv: string[];
}

/**
 * `name` is the module next to `parentUrl` (an `import.meta.url`), without its extension. Built
 * code runs it as it is. tsx registers itself on main threads only, so a run from source brings
 * its own loader.
 */
export function threadEntry(parentUrl: string, name: string): ThreadEntry {
  if (!parentUrl.endsWith(".ts")) {
    return { url: new URL(`./${name}.js`, parentUrl), execArgv: [] };
  }
  const loaderUrl = new URL("../terminal/terminal-ts-loader.mjs", import.meta.url).href;
  const importSource = `import { register } from "node:module"; register(${JSON.stringify(loaderUrl)});`;
  return {
    url: new URL(`./${name}.ts`, parentUrl),
    execArgv: [
      // Stripping alone refuses constructor parameter properties.
      "--experimental-transform-types",
      "--import",
      `data:text/javascript,${encodeURIComponent(importSource)}`,
    ],
  };
}
