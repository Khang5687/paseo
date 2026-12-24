/**
 * Loaded before a package's code generator (`node --import`), so that Node itself reads the
 * TypeScript sources and not jiti, which spends most of its time looking for `x.js` when the file
 * is `x.ts`. What the generator writes differs only in the layout of the functions it copies.
 */
import { registerHooks } from "node:module";

const isSource = (url) => /\.ts(\?|$)/.test(url) && !url.includes("/node_modules/");

// zod-aot leaves a source file to the runtime when that is Deno.
globalThis.Deno = {};

registerHooks({
  resolve(specifier, context, next) {
    // zod-aot adds `?t=<now>` to read a file again; nothing changes during one run.
    const plain = specifier.replace(/\?t=\d+$/, "");
    const isRelative = plain.startsWith(".") && isSource(context.parentURL ?? "");
    return next(isRelative ? plain.replace(/\.js$/, ".ts") : plain, context);
  },
});
