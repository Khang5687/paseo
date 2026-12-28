#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// Finishes a PR in one command, run in its worktree. See "Finishing a change" in CLAUDE.md.
//
//   node ~/git/paseo/scripts/fork-ready.mjs --notify <agent-id> [--title T] [--body-file F]
//                                           [--note N] [--stacked "#12"] [--alone]
//   --title, --body-file  open the draft PR, or replace the title or body of the one there is
//   --note, --stacked     the lines of the same name in the handoff entry
//   --alone               check main plus this PR only, without the other ready PRs
//   --draft               stop after the push: PR, feature file and handoff entry, no check
//   --dry-run             say what is missing and what would be checked; change nothing
//
// 0. Refuses a branch that holds upstream commits fork main lacks, before anything is pushed.
// 1. Pushes the branch, opens the draft PR when there is none, adds the handoff entry, and writes a
//    feature file from the tests the branch touched when it has none.
// 2. Names everything the PR still lacks, all at once, and stops there (exit 1).
// 3. Practice-merges it with main and the other PRs whose handoff entry is `ready`.
// 4. Starts the full check of that merge on GitHub (fork-check-github.mjs) in a systemd user unit
//    and returns. When it ends, one message goes to the agent. On green the PR is marked ready, gets
//    a comment with the run, and the handoff entry becomes `ready`.
//
// It runs from the main checkout so a branch cut from upstream, which has no fork scripts, can use
// it. Logs: ~/.paseo-fork-build/ready-<PR>-<time>/.
import { spawn, spawnSync } from "node:child_process";
import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { acquireLock, gitRoot, paseoCli, scriptMessage } from "./fork-build-lib.mjs";
import { patientGh } from "./fork-check-github.mjs";
import { FEATURES_DIR, validateFeatures } from "./fork-lib.mjs";
import {
  checkVerdict,
  openEntries,
  planMerge,
  prNumbers,
  proposeFeature,
  readyMessage,
  readyProblems,
  runUrl,
  setEntry,
  shipsIn,
  strayUpstream,
} from "./fork-ready-lib.mjs";
import { REPO } from "./fork-release-lib.mjs";

const HANDOFF = process.env.PASEO_FORK_HANDOFF ?? path.join(os.homedir(), "git/paseo-HANDOFF.md");

const { values: args } = parseArgs({
  options: {
    notify: { type: "string" },
    title: { type: "string" },
    "body-file": { type: "string" },
    note: { type: "string" },
    stacked: { type: "string" },
    alone: { type: "boolean", default: false },
    draft: { type: "boolean", default: false },
    "dry-run": { type: "boolean", default: false },
    worker: { type: "string" },
  },
});

function stop(message, code = 1) {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

function run(command, commandArgs, options = {}) {
  const result = spawnSync(command, commandArgs, {
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
    ...options,
  });
  return {
    ok: result.status === 0,
    code: result.status,
    out: (result.stdout ?? "").trim(),
    err: `${result.stderr ?? ""}${result.error ? result.error.message : ""}`.trim(),
  };
}

function must(command, commandArgs, options) {
  const result = run(command, commandArgs, options);
  if (!result.ok) stop(`${command} ${commandArgs.slice(0, 4).join(" ")} failed: ${result.err}`);
  return result.out;
}

function updateHandoff(entry, fields) {
  const release = acquireLock(`${HANDOFF}.lock`, (line) => process.stderr.write(`${line}\n`));
  try {
    const temp = `${HANDOFF}.${process.pid}`;
    writeFileSync(temp, setEntry(readFileSync(HANDOFF, "utf8"), entry, fields));
    renameSync(temp, HANDOFF);
  } finally {
    release();
  }
}

if (args.worker) process.exit(await runWorker(args.worker));
if (!args.notify && !args.draft && !args["dry-run"]) {
  stop('Name the agent to tell: --notify "$PASEO_AGENT_ID" (or --draft, or --dry-run).', 2);
}
main();

function main() {
  const dryRun = args["dry-run"];
  const root = gitRoot();
  const git = (...gitArgs) => must("git", gitArgs, { cwd: root });
  const branch = git("branch", "--show-current");
  if (!branch || branch === "main") {
    stop(`${root} is on ${branch || "a detached HEAD"}. Run this in the PR's worktree.`, 2);
  }
  git("fetch", "--quiet", "origin", "main");
  const files = git("diff", "--name-only", "origin/main...HEAD").split("\n").filter(Boolean);
  if (files.length === 0) stop(`${branch} has no commits of its own yet. Commit first.`);

  const stray = strayUpstream({ git, branch, stackedOn: stackedRefs(root, branch) });
  if (stray) stop(stray);

  if (!dryRun) git("push", "--quiet", "--set-upstream", "origin", "HEAD");
  const pull = pullRequest(branch, dryRun);
  const stackedOn = args.stacked ?? "none";
  const entry = { pr: pull.number, branch };
  const known = openEntries(readFileSync(HANDOFF, "utf8")).some(({ pr }) => pr === pull.number);
  if (!dryRun) {
    updateHandoff(entry, {
      ...(known
        ? {}
        : {
            status: "wip",
            worktree: root.replace(os.homedir(), "~"),
            "stacked on": stackedOn,
            "ships in": shipsIn(files),
            note: "none",
          }),
      ...(args.stacked ? { "stacked on": args.stacked } : {}),
      ...(args.note ? { note: args.note } : {}),
    });
  }

  const featureFile = `${FEATURES_DIR}/${pull.number}.json`;
  const featurePath = path.join(root, featureFile);
  if (!existsSync(featurePath)) {
    const proposed = proposeFeature({ pr: pull.number, title: pull.title, files });
    if (dryRun) {
      process.stdout.write(`Would write ${featureFile}: ${JSON.stringify(proposed)}\n`);
    } else {
      mkdirSync(path.dirname(featurePath), { recursive: true });
      writeFileSync(featurePath, `${JSON.stringify(proposed, null, 2)}\n`);
      // The commit hook checks the formatter's layout, which puts a short list on one line.
      must(path.join(root, "node_modules/.bin/oxfmt"), [featureFile], { cwd: root });
      process.stdout.write(`Wrote ${featureFile} from the tests this branch touched. Check it.\n`);
    }
  }
  if (args.draft) {
    process.stdout.write(`Draft: ${pull.url}\n`);
    return;
  }

  const { feature, featureErrors } = readFeature(root, pull.number);
  const problems = readyProblems({
    dirty: git("status", "--porcelain").split("\n").filter(Boolean),
    body: pull.body,
    files,
    feature,
    featureErrors,
  });
  if (problems.length > 0) {
    stop(`#${pull.number} is not ready yet:\n${problems.map((line) => `- ${line}`).join("\n")}`);
  }

  const plan = practiceMerge(root, pull.number);
  if (plan.ownConflicts) {
    stop(
      `#${pull.number} conflicts with main in ${plan.ownConflicts.join(", ")}. Run \`git merge origin/main\`, resolve, commit, rerun.`,
    );
  }
  for (const { pr, conflicts } of plan.left) {
    process.stdout.write(
      `#${pr} is ready too and conflicts with this PR in ${conflicts.join(", ")}: whichever merges second must merge main. Say so in --note.\n`,
    );
  }
  const prs = [...plan.included, pull.number].sort((a, b) => a - b);
  const what = `main with ${prs.map((pr) => `#${pr}`).join(", ")}`;
  if (dryRun) {
    process.stdout.write(`Would check ${what} on GitHub.\n`);
    return;
  }
  startWorker(root, { pull, branch, prs, what, head: git("rev-parse", "HEAD") });
}

/** The branches this one is stacked on, by --stacked or else its handoff entry. */
function stackedRefs(root, branch) {
  const entries = openEntries(readFileSync(HANDOFF, "utf8"));
  const prs =
    args.stacked === undefined
      ? (entries.find((entry) => entry.branch === branch)?.stackedOn ?? [])
      : prNumbers(args.stacked);
  return entries
    .filter(({ pr }) => prs.includes(pr))
    .map((entry) => {
      const refspec = `+refs/heads/${entry.branch}:refs/remotes/origin/${entry.branch}`;
      const fetched = run("git", ["fetch", "--quiet", "origin", refspec], { cwd: root });
      if (!fetched.ok) {
        stop(
          `${branch} is stacked on #${entry.pr}, and git could not fetch that branch: ${fetched.err}\nPush ${entry.branch} first.`,
        );
      }
      return `origin/${entry.branch}`;
    });
}

/** This branch's PR: opened as a draft when there is none, its title and body brought up to date. */
function pullRequest(branch, dryRun) {
  const body = args["body-file"] ? readFileSync(args["body-file"], "utf8") : undefined;
  const fields = "number,title,body,url,isDraft";
  const list = must("gh", [
    "pr",
    "list",
    "-R",
    REPO,
    "--head",
    branch,
    "--state",
    "open",
    "--json",
    fields,
  ]);
  const pull = JSON.parse(list)[0];
  const input = JSON.stringify({ title: args.title, body });
  if (pull) {
    // `gh pr edit` fails on repos with a classic project board; the REST call does not.
    if (!dryRun && (args.title !== undefined || body !== undefined)) {
      must("gh", ["api", "-X", "PATCH", `repos/${REPO}/pulls/${pull.number}`, "--input", "-"], {
        input,
      });
    }
    return { ...pull, title: args.title ?? pull.title, body: body ?? pull.body };
  }
  if (args.title === undefined || body === undefined) {
    stop(`${branch} has no PR yet. Pass --title and --body-file to open its draft.`);
  }
  if (dryRun) stop("Would open the draft PR; the rest needs its number.", 0);
  const created = JSON.parse(
    must("gh", ["api", `repos/${REPO}/pulls`, "--input", "-"], {
      input: JSON.stringify({ title: args.title, body, head: branch, base: "main", draft: true }),
    }),
  );
  process.stdout.write(`Opened ${created.html_url}\n`);
  return { number: created.number, title: args.title, body, url: created.html_url };
}

function readFeature(root, pr) {
  const file = path.join(root, FEATURES_DIR, `${pr}.json`);
  if (!existsSync(file))
    return { feature: null, featureErrors: [`${FEATURES_DIR}/${pr}.json is missing.`] };
  const feature = JSON.parse(readFileSync(file, "utf8"));
  if (feature.pr !== pr || !Array.isArray(feature.tests)) {
    return {
      feature,
      featureErrors: [
        `${FEATURES_DIR}/${pr}.json needs "pr": ${pr} and a "tests" list ([] is valid).`,
      ],
    };
  }
  // A branch cut from upstream may list a test only fork main has; the check merges main in.
  const exists = (test) =>
    existsSync(path.join(root, test)) ||
    run("git", ["cat-file", "-e", `origin/main:${test}`], { cwd: root }).ok;
  return { feature, featureErrors: validateFeatures([feature], { exists, mergedPrs: [] }) };
}

function practiceMerge(root, pr) {
  const git = (...gitArgs) => run("git", gitArgs, { cwd: root });
  const ready = args.alone
    ? []
    : openEntries(readFileSync(HANDOFF, "utf8")).filter(
        (entry) => entry.pr !== pr && entry.status === "ready",
      );
  const others = ready
    .sort((a, b) => a.pr - b.pr)
    .flatMap((entry) => {
      const ref = `refs/remotes/origin/${entry.branch}`;
      const fetched = git("fetch", "--quiet", "origin", `+refs/heads/${entry.branch}:${ref}`);
      // One whose commits another PR already brought to main stays open only for its upstream PR.
      const merged = git("merge-base", "--is-ancestor", ref, "origin/main").ok;
      return fetched.ok && !merged ? [{ pr: entry.pr, ref }] : [];
    });
  const merge = (sha, ref) => {
    const tree = git("merge-tree", "--write-tree", "--name-only", "--no-messages", sha, ref);
    const [id, ...conflicts] = tree.out.split("\n");
    if (!tree.ok) return { conflicts };
    return {
      sha: must("git", ["commit-tree", id, "-p", sha, "-p", ref, "-m", "practice"], { cwd: root }),
    };
  };
  return planMerge({ base: "origin/main", own: { ref: "HEAD" }, others, merge });
}

function startWorker(root, { pull, branch, prs, what, head }) {
  const stamp = new Date()
    .toISOString()
    .replace(/\.\d+Z$/, "Z")
    .replaceAll(":", "");
  const dir = path.join(os.homedir(), ".paseo-fork-build", `ready-${pull.number}-${stamp}`);
  mkdirSync(dir, { recursive: true });
  const job = {
    pr: pull.number,
    branch,
    prs,
    what,
    head,
    root,
    notify: args.notify,
    alone: args.alone,
  };
  writeFileSync(path.join(dir, "job.json"), JSON.stringify(job, null, 2));
  const unit = `paseo-fork-ready-${pull.number}`;
  // A clean environment, and a login shell for mise's PATH, as in fork-build-bg.mjs. The fixed unit
  // name makes systemd refuse a second check of the same PR while one runs.
  const started = run("systemd-run", [
    "--user",
    "--quiet",
    "--collect",
    `--unit=${unit}`,
    `--working-directory=${path.resolve(import.meta.dirname, "..")}`,
    "--setenv=SHELL=/bin/bash",
    ...(process.env.PASEO_FORK_HANDOFF ? [`--setenv=PASEO_FORK_HANDOFF=${HANDOFF}`] : []),
    "--",
    "/bin/bash",
    "-lc",
    'exec "$@"',
    "bash",
    "mise",
    "exec",
    "--",
    "node",
    import.meta.filename,
    "--worker",
    dir,
  ]);
  if (!started.ok) {
    stop(
      `Could not start ${unit}: ${started.err}\nA check of this PR may still run: systemctl --user stop ${unit}`,
    );
  }
  process.stdout.write(
    `Checking ${what} on GitHub as ${unit}.\n` +
      `One message goes to agent ${args.notify} when it ends. Do not wait on it; end your turn.\n` +
      `Progress: tail -f ${dir}/check.log   Stop: systemctl --user stop ${unit}\n`,
  );
}

async function runWorker(dir) {
  const job = JSON.parse(readFileSync(path.join(dir, "job.json"), "utf8"));
  const logPath = path.join(dir, "check.log");
  // The agent's chat shows the check as a job row with time left (docs/script-jobs.md).
  const jobId = scriptJob([
    "start",
    "--name",
    "Fork PR check",
    "--agent",
    job.notify,
    "--log",
    logPath,
    "--pid",
    String(process.pid),
  ]);
  const log = openSync(logPath, "w");
  const check = path.join(import.meta.dirname, "fork-check-github.mjs");
  // systemd tells the check to stop as well, and what is still there once this process ends gets a
  // second signal: it would end the check in the middle of cancelling its run.
  let stopped = false;
  const onStop = () => (stopped = true);
  process.on("SIGTERM", onStop);
  const exitCode = await new Promise((resolve) => {
    const child = spawn("node", [check, ...job.prs.flatMap((pr) => ["--pr", String(pr)])], {
      stdio: ["ignore", log, log],
    });
    child.on("error", () => resolve(127));
    child.on("close", (code) => resolve(code ?? 1));
  });
  process.off("SIGTERM", onStop);
  closeSync(log);
  if (stopped) return 1;
  const output = readFileSync(logPath, "utf8");
  const verdict = checkVerdict(exitCode, output);
  const askGh = patientGh({ log: (line) => appendFileSync(logPath, `${line}\n`) });
  const now = await askGh([
    "pr",
    "view",
    String(job.pr),
    "-R",
    REPO,
    "--json",
    "headRefOid,isDraft",
  ]);
  const pull = now.ok ? JSON.parse(now.out) : null;
  const moved = pull !== null && pull.headRefOid !== job.head;
  const notes = [];
  if (verdict === "pass" && !moved) {
    const done = [
      [
        "pr",
        "comment",
        String(job.pr),
        "-R",
        REPO,
        "--body",
        `Checked ${job.what}: passed. ${runUrl(output) ?? ""}`,
      ],
    ];
    if (pull?.isDraft !== false) done.unshift(["pr", "ready", String(job.pr), "-R", REPO]);
    for (const step of done) {
      const result = await askGh(step);
      if (!result.ok)
        notes.push(`\`gh ${step.slice(0, 3).join(" ")}\` failed, do it by hand: ${result.err}`);
    }
    updateHandoff(
      { pr: job.pr, branch: job.branch },
      {
        status: "ready",
        check: `green at ${job.head.slice(0, 10)}, ${job.what}, ${runUrl(output)}`,
      },
    );
  }
  const passed = verdict === "pass" && !moved;
  if (jobId) {
    scriptJob([
      "end",
      jobId,
      "--status",
      passed ? "ok" : "failed",
      "--summary",
      `#${job.pr} ${passed ? "ready" : verdict}`,
    ]);
  }
  const rerun = `cd ${job.root} && node ~/git/paseo/scripts/fork-ready.mjs --notify ${job.notify}${job.alone ? " --alone" : ""}`;
  const messagePath = path.join(dir, "message.md");
  const included = job.prs.filter((pr) => pr !== job.pr);
  const message = readyMessage({ verdict, pr: job.pr, included, output, moved, rerun, logPath });
  writeFileSync(messagePath, scriptMessage([message, ...notes].join("\n")));
  const sent = run(paseoCli(), ["send", job.notify, "--prompt-file", messagePath, "--no-wait"]);
  writeFileSync(path.join(dir, "send.log"), `exit ${sent.code}\n${sent.out}\n${sent.err}\n`);
  return sent.ok ? 0 : 1;
}

/** `paseo job start|end`; never fails the check. Returns the job id from `start`, or null. */
function scriptJob(jobArgs) {
  const result = run(paseoCli(), ["job", ...jobArgs, "--json"]);
  if (!result.ok) {
    process.stderr.write(`[fork-ready] paseo job ${jobArgs[0]}: ${result.err}\n`);
    return null;
  }
  try {
    return JSON.parse(result.out).jobId ?? null;
  } catch {
    return null;
  }
}
