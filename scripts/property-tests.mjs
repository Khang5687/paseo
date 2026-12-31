// fast-check with the settings every property test shares: the same inputs on every run, 100 of
// them. See "Property tests" in docs/testing.md.
//   PROPERTY_SEED=<n>  other inputs, also for a property that names its own seed
//   PROPERTY_RUNS=<n>  that many runs, also for a property that asks for fewer itself
// Vitest sends every import of "fast-check" here (vitest.property-tests.ts). Tests that Vitest does
// not run, in scripts/ and the Playwright specs, import this file by path.
import fastCheck, { assert as assertProperty, configureGlobal } from "fast-check";

export * from "fast-check";

const env = import.meta.env ?? process.env;
const forcedSeed = Number(env.PROPERTY_SEED) || undefined;
const forcedRuns = Number(env.PROPERTY_RUNS) || undefined;

configureGlobal({
  seed: forcedSeed ?? 20261223,
  numRuns: forcedRuns ?? 100,
});

export const assert = (property, parameters) => {
  const forced = { ...parameters };
  if (forcedRuns) forced.numRuns = forcedRuns;
  // A property that pins one input to look at a failure still gets the inputs asked for here.
  if (forcedSeed) {
    delete forced.seed;
    delete forced.path;
  }
  return assertProperty(property, forced);
};

export default { ...fastCheck, assert };
