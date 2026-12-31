import path from "node:path";
import type { Plugin } from "vitest/config";

const setup = path.resolve(__dirname, "scripts/property-tests.mjs");
const { PROPERTY_SEED, PROPERTY_RUNS } = process.env;

/**
 * Gives `fast-check` the shared seed and run count of scripts/property-tests.mjs. A redirected
 * import costs nothing in the files that have no property; a setup file would load fast-check in
 * every test file.
 */
export function propertyTests(): Plugin {
  return {
    name: "property-tests",
    enforce: "pre",
    config: () => ({
      test: {
        // Browser tests have no process.env; Vitest hands them these.
        env: {
          ...(PROPERTY_SEED ? { PROPERTY_SEED } : {}),
          ...(PROPERTY_RUNS ? { PROPERTY_RUNS } : {}),
        },
        // The usual limits are for 100 runs.
        ...(PROPERTY_RUNS ? { testTimeout: 600_000 } : {}),
      },
    }),
    resolveId: (source, importer) =>
      source === "fast-check" && importer?.split("?")[0] !== setup ? setup : undefined,
  };
}
