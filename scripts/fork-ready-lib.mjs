// Fork-only (Khang5687/paseo); never upstreamed.
// Pure logic of scripts/fork-ready.mjs: the handoff file, what a PR still lacks, which ready PRs a
// check should include, whether a branch holds upstream commits main lacks, and the message the
// waiting agent gets.
import { FEATURES_DIR } from "./fork-lib.mjs";

/** The PRs a "stacked on" line names. */
export const prNumbers = (text) => [...text.matchAll(/#(\d+)/g)].map((match) => Number(match[1]));

/** The `## Open` entries of the handoff file: PR number, branch, status and what it is stacked on. */
export function openEntries(text) {
  const open = /^## Open\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(text)?.[1] ?? "";
  return open
    .split(/^(?=### )/m)
    .map((entry) => {
      const head = /^### #(\d+) (\S+)/.exec(entry);
      if (!head) return null;
      return {
        pr: Number(head[1]),
        branch: head[2],
        status: /^- status: *(.*)$/m.exec(entry)?.[1].trim() ?? "",
        stackedOn: prNumbers(/^- stacked on: *(.*)$/m.exec(entry)?.[1] ?? ""),
      };
    })
    .filter(Boolean);
}

/**
 * Sets `fields` (`{ status: "ready", ... }`) in the entry of `pr` and leaves every other byte of the
 * file alone. A field the entry lacks goes at its end; a missing entry goes at the top of `## Open`.
 */
export function setEntry(text, { pr, branch }, fields) {
  const start = text.search(new RegExp(`^### #${pr} `, "m"));
  if (start === -1) {
    const lines = Object.entries(fields).map(([key, value]) => `- ${key}: ${value}`);
    const heading = /^## Open\n+/m.exec(text);
    if (!heading) throw new Error('The handoff file has no "## Open" section.');
    const at = heading.index + heading[0].length;
    return `${text.slice(0, at)}### #${pr} ${branch}\n\n${lines.join("\n")}\n\n${text.slice(at)}`;
  }
  const next = text.indexOf("\n##", start);
  const end = next === -1 ? text.length : next + 1;
  const tail = /\n*$/.exec(text.slice(start, end))[0];
  let entry = text.slice(start, end - tail.length);
  for (const [key, value] of Object.entries(fields)) {
    const line = `- ${key}: ${value}`;
    const known = new RegExp(`^- ${key}:.*$`, "m");
    entry = known.test(entry) ? entry.replace(known, () => line) : `${entry}\n${line}`;
  }
  return text.slice(0, start) + entry + tail + text.slice(end);
}

// scripts/fork-sync.mjs merges upstream on this branch: bringing in new commits is its job.
const SYNC_BRANCH = "fork-sync";

/**
 * Says how many upstream commits HEAD holds that fork main lacks, and the way out; null when there
 * are none. Merging such a branch would sync main with upstream by accident. What the branches in
 * `stackedOn` hold is theirs to answer for. `git(...args)` returns what git printed.
 *
 * The way out makes the branch again from its own commits, and keeps the old one under another name.
 * A rebase would copy what came in with a merge of main or of the branch below, and drop work done
 * inside a merge commit without a word.
 */
export function strayUpstream({ git, branch, stackedOn }) {
  if (branch === SYNC_BRANCH) return null;
  const lines = (...args) =>
    git(...args)
      .split("\n")
      .filter(Boolean);
  const shared = lines("merge-base", "--all", "HEAD", "upstream/main");
  const count = Number(git("rev-list", "--count", ...shared, "--not", "origin/main", ...stackedOn));
  if (count === 0) return null;
  const own = ["HEAD", "--not", "origin/main", "upstream/main", ...stackedOn];
  const commits = lines(
    "rev-list",
    "--reverse",
    "--topo-order",
    "--no-merges",
    "--abbrev-commit",
    ...own,
  );
  const merges = lines("rev-list", "--reverse", "--merges", "--abbrev-commit", ...own);
  const [below, ...alsoBelow] = stackedOn;
  const names = lines("branch", "--list", "--format=%(refname:short)", `${branch}-old*`);
  let old = `${branch}-old`;
  for (let next = 2; names.includes(old); next += 1) old = `${branch}-old-${next}`;
  const start = below ?? git("merge-base", "origin/main", "upstream/main").slice(0, 10);
  return [
    `${branch} holds ${count} upstream commit(s) that fork main does not have yet. Merging it would bring them all in. Nothing was pushed or changed.`,
    `- Nobody else builds on this branch: make it again from ${below ? "the branch it is stacked on" : "the newest upstream commit main has"}, with your own commits, then rerun this. The old one stays as ${old}.`,
    `    git branch -m ${old}`,
    `    git switch --no-track -c ${branch} ${start}`,
    ...alsoBelow.map((ref) => `    git merge --no-edit ${ref}`),
    ...(commits.length > 0
      ? [
          `    git cherry-pick ${commits.join(" ")}      (it stops on a commit that is there already: git cherry-pick --skip)`,
        ]
      : []),
    `    git push --force-with-lease origin ${branch}      (only when it was pushed before)`,
    "    node ~/git/paseo/scripts/fork-prepare.mjs --update      (the packages of the older base)",
    ...(merges.length > 0
      ? [
          `  Merge commits do not come along: ${merges.join(" ")}. Look at each with \`git show --remerge-diff <commit>\` and make by hand what was changed in it.`,
        ]
      : []),
    "- Another branch is stacked on it: do not rewrite it. Rerun this after the next sync has brought main up to upstream.",
  ].join("\n");
}

const isTest = (file) => /\.(test|spec)\.[cm]?[jt]sx?$/.test(file);

/** The handoff's "ships in" line, from the changed paths. */
export function shipsIn(changed) {
  const files = changed.filter((file) => !isTest(file));
  const under = (...roots) => files.some((file) => roots.some((root) => file.startsWith(root)));
  const parts = [];
  if (under("packages/server/", "packages/protocol/", "packages/cli/", "packages/relay/")) {
    parts.push("daemon");
  }
  if (under("packages/app/src/", "packages/client/")) parts.push("app (every client)");
  if (under("packages/desktop/")) parts.push("desktop app");
  if (
    under("patches/", "packages/app/patches/", "packages/app/plugins/", "packages/app/modules/")
  ) {
    parts.push("a new phone build (native code)");
  }
  return parts.join(" + ") || "nothing (scripts, tests or docs)";
}

/** The feature file proposed when a PR has none: the test files the branch itself touched. */
export function proposeFeature({ pr, title, files }) {
  const e2e = files.filter((file) => /\/e2e\/.*\.spec\.tsx?$/.test(file));
  const tests = files.filter((file) => isTest(file) && !e2e.includes(file));
  return {
    pr,
    title,
    tests,
    ...(e2e.length > 0 ? { e2e } : {}),
    ...(tests.length + e2e.length === 0 ? { untested: "TODO: why nothing can test this" } : {}),
  };
}

/** What stops the PR from being ready, each with its fix. `featureErrors` is validateFeatures'. */
export function readyProblems({ dirty, body, files, feature, featureErrors }) {
  const problems = [];
  if (dirty.length > 0) {
    problems.push(
      `${dirty.length} uncommitted change(s): ${dirty.slice(0, 5).join("; ")}. Commit them.`,
    );
  }
  if (feature?.untested?.startsWith("TODO")) {
    problems.push(`${FEATURES_DIR}/${feature.pr}.json: write the "untested" reason or list tests.`);
  }
  problems.push(...featureErrors);
  if (body.trim().length < 200) {
    problems.push(
      "The PR body does not say what was broken, what changed and how it was checked. Write it to a file and pass --body-file.",
    );
  }
  if (files.some((file) => file.startsWith("packages/app/src/")) && !/^\|\s*iOS\b/m.test(body)) {
    problems.push(
      "packages/app changed, and the PR body has no platform table (docs/qa.md). Add it with --body-file.",
    );
  }
  return problems;
}

/**
 * Which ready PRs the check merges beside this one: every one that still merges, so two PRs that
 * only break together are found now and not in the build. `merge(sha, ref)` returns
 * `{ sha }` or `{ conflicts: [file] }`.
 */
export function planMerge({ base, own, others, merge }) {
  let merged = merge(base, own.ref);
  if (merged.conflicts) return { ownConflicts: merged.conflicts };
  const included = [];
  const left = [];
  for (const other of others) {
    const next = merge(merged.sha, other.ref);
    if (next.conflicts) {
      left.push({ pr: other.pr, conflicts: next.conflicts });
      continue;
    }
    merged = next;
    included.push(other.pr);
  }
  return { included, left };
}

/**
 * What the check said. `fork-check-github.mjs` exits 0 on a pass, 1 on a failure, 2 on a conflict
 * and 3 when GitHub could not run it. A pass counts only when the output says so.
 */
export function checkVerdict(exitCode, output) {
  if (exitCode === 0 && /^(## Fork check: PASS|PASS:)/m.test(output)) return "pass";
  if (exitCode === 1 && /^## Fork check: FAIL/m.test(output)) return "fail";
  if (exitCode === 2) return "conflict";
  return "not-checked";
}

/** The run the check ended with; an earlier one in the log was stopped. */
export function runUrl(output) {
  return output.match(/https:\/\/github\.com\/\S+\/actions\/runs\/\d+/g)?.at(-1) ?? null;
}

/** The one message the agent gets when the check ended. */
export function readyMessage({ verdict, pr, included, output, moved, rerun, logPath }) {
  const beside =
    included.length > 0 ? ` together with ${included.map((n) => `#${n}`).join(", ")}` : "";
  const heads = {
    pass: `#${pr} is READY: the GitHub check passed on main with it merged in${beside}. The PR is marked ready and its handoff entry says so. Nothing left to do for the PR.`,
    fail: `#${pr} is NOT ready: the GitHub check FAILED on main with it merged in${beside}. Fix it on the branch, commit, and rerun: ${rerun}\nA failed file that belongs to another PR usually means the two clash: fix it on your branch when yours is the later one. Why a test failed: \`gh run view <run id> -R Khang5687/paseo --log-failed\`.`,
    conflict: `#${pr} is NOT ready: it no longer merges. In its worktree run \`git fetch origin && git merge origin/main\`, resolve, commit, and rerun: ${rerun}`,
    "not-checked": `#${pr} is NOT ready: GitHub did not check it to the end, so nothing is known about its tests. When a step is named below, read why it failed before you rerun: \`gh run view --job <job id> -R Khang5687/paseo --log-failed\`. The same step failing twice is likely your change (a package that no longer builds stops every job before its tests). Rerun: ${rerun}`,
  };
  const head =
    verdict === "pass" && moved
      ? `#${pr} is NOT ready: the check passed, but the branch got new commits meanwhile. Rerun: ${rerun}`
      : heads[verdict];
  return [head, "", "---", output.trim().slice(-6000), "", `Log: ${logPath}`].join("\n");
}
