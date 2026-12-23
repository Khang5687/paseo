#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// Starts an iPhone build (fork-ios-ipa.yml) anew from inside its own run. See "Whole phone apps" in
// docs/fork-updates.md.
//
//   node scripts/fork-ios-again.mjs no-mac   when the Mac job still waits after 90 seconds
//   node scripts/fork-ios-again.mjs failed   without what the last build kept, once
//
// The run's inputs come as JSON in INPUTS.
import { gh, ghJson } from "./fork-artifacts.mjs";
import { IOS_IPA_WORKFLOW } from "./fork-build-lib.mjs";
import { isMainModule } from "./is-main-module.mjs";
import { REPO } from "./fork-release-lib.mjs";

const WAIT_MS = 90_000;

/** The inputs of the new run, or null when this one goes on or no new one would help. */
export function nextInputs(why, inputs, { macJob = null } = {}) {
  if (why === "no-mac") {
    return macJob === "queued" ? { ...inputs, tries: Number(inputs.tries) + 1 } : null;
  }
  return inputs.fresh ? null : { ...inputs, fresh: true, tries: 0 };
}

async function main(why) {
  const run = process.env.GITHUB_RUN_ID;
  let macJob = null;
  if (why === "no-mac") {
    await new Promise((resolve) => setTimeout(resolve, WAIT_MS));
    const { jobs } = ghJson("api", `repos/${REPO}/actions/runs/${run}/jobs`);
    macJob = jobs.find(({ name }) => name === "ipa").status;
    process.stderr.write(`the Mac job is ${macJob}\n`);
  }
  const next = nextInputs(why, JSON.parse(process.env.INPUTS), { macJob });
  if (!next) return;
  // A newer build that waits for this one starts when this one stops, and has this commit too. A
  // dispatch would push it out of the line.
  const waiting = ghJson(
    "api",
    `repos/${REPO}/actions/workflows/${IOS_IPA_WORKFLOW}/runs?status=pending`,
  );
  if (waiting.total_count === 0) {
    const fields = Object.entries(next).flatMap(([name, value]) => ["-f", `${name}=${value}`]);
    const ref = process.env.GITHUB_REF_NAME;
    const started = gh(
      "workflow",
      "run",
      IOS_IPA_WORKFLOW,
      "--repo",
      REPO,
      "--ref",
      ref,
      ...fields,
    );
    // Then this run goes on: a late Mac is better than none.
    if (!started.ok) throw new Error(`not started again: ${started.err}`);
  }
  if (why === "no-mac") gh("run", "cancel", run, "--repo", REPO);
}

if (isMainModule(import.meta.url)) {
  const why = process.argv[2];
  if (why !== "no-mac" && why !== "failed") {
    process.stderr.write("usage: fork-ios-again.mjs no-mac | failed\n");
    process.exit(2);
  }
  await main(why);
}
