#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// Checks the merge the next "build it" will make before anyone asks for it: fork main, upstream when
// it merges cleanly, and every PR whose handoff entry says `ready`. The build then finds its exact
// tree checked and waits for nothing (fork-check-github.mjs). See "The check" in
// docs/fork-integrator.md.
//
//   node scripts/fork-check-ahead.mjs              one pass: read how the last check ended, start the
//                                                  next one when the tree changed; about 3 s, no wait
//   node scripts/fork-check-ahead.mjs --dry-run    say which tree is next and what is known about it
//   node scripts/fork-check-ahead.mjs install      write and enable the user systemd units
//   node scripts/fork-check-ahead.mjs uninstall    disable and remove them
//   --checkout <path>       (install) the checkout it runs in (default: this repo's main checkout)
//   --workflow-ref <branch> take the workflow file from a branch, to try a change to it; a build
//                           counts only runs of main's file
//
// A pass runs when the handoff file changes (a PR turned ready, a build moved its entries), when this
// machine sees main move, and every two minutes for the rest: the check ended, GitHub alone knows
// that main moved. Until a running fork
// build has pushed it does nothing: that build moves main, and it may be waiting for the check
// started here. The last merge that passed is kept for `fork-build-bg.mjs --checked`. A tree
// whose check failed is not checked again; the Paseo manager gets one message with the report.
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  activeForkBuild,
  buildBeforePush,
  CHECKED_SET,
  readyPrs,
  tellManager,
} from "./fork-build-lib.mjs";
import {
  featuresOf,
  findTreeRuns,
  gh,
  planNextBuild,
  startGithubCheck,
  waitGithubCheck,
} from "./fork-check-github.mjs";
import { REPO } from "./fork-release-lib.mjs";
import { stageNext } from "./fork-stage-lib.mjs";

const HANDOFF = path.join(os.homedir(), "git/paseo-HANDOFF.md");
const DIR = path.join(os.homedir(), ".paseo-fork-build", "ahead");
// The check started last: `{ runId, runUrl, tree, base, sha, branch, prs }`, until its result is read.
const STATE = path.join(DIR, "running.json");
const UNIT = "paseo-fork-check-ahead";
const log = (line) => process.stdout.write(`${new Date().toISOString()} ${line}\n`);

/** Reads how the check started by an earlier pass ended. Returns false while it still runs. */
async function collect({ root, running, dryRun }) {
  const view = gh(["run", "view", String(running.runId), "--repo", REPO, "--json", "status"]);
  if (!view.ok) {
    log(`could not look at ${running.runUrl}: ${view.err.trim().split("\n")[0]}`);
    return false;
  }
  if (JSON.parse(view.out).status !== "completed") return false;
  if (dryRun) return true;
  const logDir = path.join(DIR, String(running.runId));
  mkdirSync(logDir, { recursive: true });
  const cleanup = () => dropBranch(root, running.branch);
  const result = await waitGithubCheck(
    { repo: REPO, runId: running.runId, runUrl: running.runUrl, log, cleanup },
    {
      features: featuresOf({ root, sha: running.sha, dir: logDir }),
      logDir,
      head: `main with ${running.prs.map((pr) => `#${pr}`).join(", ")}`,
      // A pass never waits for the request limit; the timer starts the next one.
      runGh: gh,
    },
  );
  rmSync(STATE, { force: true });
  if (result.kind !== "done") {
    log(`no result from ${running.runUrl}: ${result.reason}`);
    return true;
  }
  if (result.cancelled) {
    log(`stopped: ${running.runUrl}`);
    return true;
  }
  log(`${result.ok ? "passed" : "FAILED"}: ${running.runUrl}`);
  if (result.ok) {
    keepPassed(running);
    return true;
  }
  const report = path.join(logDir, "report.md");
  writeFileSync(report, result.report);
  const list = running.prs.map((pr) => `#${pr}`).join(", ");
  tellManager({
    log,
    file: path.join(logDir, "message.md"),
    message: [
      `The next build would fail: main with ${list} merged in did not pass the check.`,
      `Report: ${report}`,
      `Run: ${running.runUrl}`,
      "",
      "Find the PR that broke it (the report names the failing features), set its handoff entry to `blocked: <reason>` or fix its branch. Either one starts a new check by itself. This message comes once per set of files.",
    ].join("\n"),
  });
  return true;
}

function keepPassed({ base, prs, runUrl }) {
  writeFileSync(CHECKED_SET, JSON.stringify({ base, prs, runUrl }));
}

function dropBranch(root, branch) {
  const dropped = spawnSync("git", ["push", "--quiet", "origin", "--delete", branch], {
    cwd: root,
    encoding: "utf8",
  });
  if (dropped.status !== 0) log(`could not delete ${branch}: ${dropped.stderr.trim()}`);
}

function runGit(root, ...gitArgs) {
  const result = spawnSync("git", gitArgs, { cwd: root, encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${gitArgs.join(" ")}: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

/** The open PRs against fork main, by number. */
function openPulls() {
  const listed = gh([
    "pr",
    "list",
    "--repo",
    REPO,
    "--base",
    "main",
    "--limit",
    "200",
    "--json",
    "number,title,headRefOid,isDraft",
  ]);
  if (!listed.ok) throw new Error(`gh pr list: ${listed.err.trim()}`);
  return new Map(JSON.parse(listed.out).map((pull) => [pull.number, pull]));
}

/** The next build as things are now: `{ base, sha, tree, included, what }`, `tree` null without a PR. */
function fetchNextBuild(root, open) {
  const prs = readyPrs(readFileSync(HANDOFF, "utf8")).flatMap((pr) => {
    const pull = open.get(pr);
    return pull && !pull.isDraft ? [{ pr, title: pull.title, head: pull.headRefOid }] : [];
  });
  runGit(
    root,
    "fetch",
    "--quiet",
    "origin",
    "main",
    ...prs.map(({ pr }) => `refs/pull/${pr}/head`),
  );
  runGit(root, "fetch", "--quiet", "upstream", "main");
  const base = runGit(root, "rev-parse", "origin/main");
  const { sha, included, left } = planNextBuild({
    root,
    base,
    upstream: runGit(root, "rev-parse", "upstream/main"),
    prs,
  });
  return {
    base,
    sha,
    // Upstream alone is the nightly sync's to check, not the next build's.
    tree: included.length > 0 ? runGit(root, "rev-parse", `${sha}^{tree}`) : null,
    included,
    what:
      `main with ${included.map((pr) => `#${pr}`).join(", ") || "no PR"}` +
      (left.length > 0 ? ` (left out, conflicts: ${left.join(", ")})` : ""),
  };
}

/** The check an earlier pass started, or null once it ended and its result is read. */
async function stillRunning({ root, dryRun }) {
  if (!existsSync(STATE)) return null;
  const running = JSON.parse(readFileSync(STATE, "utf8"));
  return (await collect({ root, running, dryRun })) ? null : running;
}

async function pass({ root, dryRun, workflowRef }) {
  const open = openPulls();
  if (buildBeforePush(activeForkBuild(), open)) {
    log("nothing to do until the running fork build has pushed");
    return;
  }
  const running = await stillRunning({ root, dryRun });
  const next = fetchNextBuild(root, open);
  if (next.tree !== null && running?.tree === next.tree) {
    if (!dryRun) await buildAhead({ root, next, open, workflowRef });
    return;
  }
  const known =
    next.tree && (await findTreeRuns({ repo: REPO, tree: next.tree, log, workflowRef }));
  const seen = known && (known.passed ?? known.going ?? known.failed);
  if (dryRun) {
    const fate = seen ? `${seen.conclusion || seen.status}, ${seen.url}` : "would be checked";
    log(next.tree === null ? "no ready PR to check" : `${next.what}: ${fate}`);
    return;
  }
  if (running) stop(root, running);
  if (known?.passed) {
    keepPassed({ base: next.base, prs: next.included, runUrl: known.passed.url });
  }
  if (next.tree !== null && !seen) await start({ root, next, workflowRef });
  await buildAhead({ root, next, open, workflowRef });
}

/** The same merge, built: a failure costs "build it" its head start and nothing else. */
async function buildAhead(what) {
  await stageNext({ ...what, log }).catch((error) => log(`not built ahead: ${error.message}`));
}

/** Its tree is not the next build's any more; its 20 machines are. */
function stop(root, running) {
  log(`the ready list or main changed; stopping ${running.runUrl}`);
  gh(["run", "cancel", String(running.runId), "--repo", REPO]);
  dropBranch(root, running.branch);
  rmSync(STATE, { force: true });
}

async function start({ root, next, workflowRef }) {
  const time = new Date()
    .toISOString()
    .replace(/\.\d+Z$/, "Z")
    .replaceAll(":", "");
  const started = await startGithubCheck({
    root,
    repo: REPO,
    sha: next.sha,
    stamp: `ahead-${time}`,
    log,
    workflowRef,
  });
  if (started.kind !== "started") {
    log(`${next.what}: not checked, ${started.reason ?? `passed in ${started.runUrl}`}`);
    return;
  }
  const { runId, runUrl, branch } = started.handle;
  const { tree, base, sha, included } = next;
  writeFileSync(STATE, JSON.stringify({ runId, runUrl, tree, base, sha, branch, prs: included }));
  log(`${next.what}: checking in ${runUrl}`);
}

const unitDir = path.join(os.homedir(), ".config/systemd/user");
const systemctl = (...unitArgs) =>
  spawnSync("systemctl", ["--user", ...unitArgs], { encoding: "utf8" });

function install(checkout) {
  const header = `# Written by scripts/fork-check-ahead.mjs ("uninstall" removes it).`;
  const units = {
    service: `${header}
[Unit]
Description=Paseo fork: check the next build's merge ahead of time

[Service]
Type=oneshot
TimeoutStartSec=10min
Environment=SHELL=/bin/bash
WorkingDirectory=${checkout}
ExecStart=/bin/bash -lc 'exec mise exec -- node scripts/fork-check-ahead.mjs'
StandardOutput=append:%h/.paseo-fork-build/ahead/ahead.log
StandardError=append:%h/.paseo-fork-build/ahead/ahead.log
`,
    path: `${header}
[Unit]
Description=Paseo fork: the ready list or main changed

[Path]
PathChanged=${HANDOFF}
PathChanged=${path.join(checkout, ".git/refs/remotes/origin/main")}

[Install]
WantedBy=default.target
`,
    timer: `${header}
[Unit]
Description=Paseo fork: look at the next build's check

[Timer]
OnActiveSec=1min
OnUnitInactiveSec=2min

[Install]
WantedBy=timers.target
`,
  };
  mkdirSync(unitDir, { recursive: true });
  for (const [kind, text] of Object.entries(units)) {
    writeFileSync(path.join(unitDir, `${UNIT}.${kind}`), text);
  }
  systemctl("daemon-reload");
  const enabled = systemctl("enable", "--now", `${UNIT}.path`, `${UNIT}.timer`);
  if (enabled.status !== 0) throw new Error(`enable failed: ${enabled.stderr}`);
  log(`installed for ${checkout}; log: ${path.join(DIR, "ahead.log")}`);
}

function uninstall() {
  systemctl("disable", "--now", `${UNIT}.path`, `${UNIT}.timer`);
  for (const kind of ["service", "path", "timer"]) {
    rmSync(path.join(unitDir, `${UNIT}.${kind}`), { force: true });
  }
  systemctl("daemon-reload");
  log("removed");
}

async function main() {
  const { values: args, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      "dry-run": { type: "boolean", default: false },
      checkout: { type: "string" },
      "workflow-ref": { type: "string", default: "main" },
    },
  });
  const root = path.resolve(import.meta.dirname, "..");
  const command = positionals[0] ?? "pass";
  mkdirSync(DIR, { recursive: true });
  if (command === "pass") {
    await pass({ root, dryRun: args["dry-run"], workflowRef: args["workflow-ref"] });
    return 0;
  }
  if (command === "install") {
    const common = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
      cwd: root,
      encoding: "utf8",
    }).stdout.trim();
    install(path.resolve(args.checkout ?? path.dirname(common)));
    return 0;
  }
  if (command === "uninstall") {
    uninstall();
    return 0;
  }
  process.stderr.write(`unknown command ${command}; use install or uninstall, or none\n`);
  return 2;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await main());
}
