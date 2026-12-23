// fast-check with the settings every property test shares: the same inputs on every run, 100 of
// them. See "Property tests" in docs/testing.md.
//   PROPERTY_SEED=<n>  other inputs
//   PROPERTY_RUNS=<n>  that many runs, also for a property that asks for fewer itself
// Vitest sends every import of "fast-check" here (vitest.property-tests.ts). Tests that Vitest does
// not run, in scripts/ and the Playwright specs, import this file by path.
import fastCheck, { assert as assertProperty, configureGlobal } from "fast-check";

export * from "fast-check";

const env = import.meta.env ?? process.env;
const forcedRuns = Number(env.PROPERTY_RUNS) || undefined;

configureGlobal({
  seed: Number(env.PROPERTY_SEED) || 20261223,
  numRuns: forcedRuns ?? 100,
});

export const assert = (property, parameters) =>
  assertProperty(property, forcedRuns ? { ...parameters, numRuns: forcedRuns } : parameters);

export default { ...fastCheck, assert };
