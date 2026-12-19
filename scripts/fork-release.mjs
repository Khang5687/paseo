#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// One command makes a fork release: a GitHub release page on Khang5687/paseo with grouped notes
// and our own phone, Mac, Linux and Windows apps attached. No model runs; see docs/fork-releases.md.
//
//   node scripts/fork-release.mjs --dry-run      print the tag, the notes and the files; create nothing
//   node scripts/fork-release.mjs                make the release (agents start fork-release-bg.mjs)
//   --build <id>   release that feed record instead of the newest one
//   --since <rev>  list PRs after this commit or tag instead of after the last fork-* tag
//
// 1. Target: the newest record in the update feed (~/.paseo-fork-build/updates.json), which must be
//    on origin/main. Nothing is built for it and fork-check does not run.
// 2. The phone APK and Mac tarball are the files that record published. Each is checked against
//    its size, hash and commit; a file that does not belong to the target stops the release.
// 3. A draft release with the notes is created (the tag appears only when it is published), the
//    two files go up, the Windows workflow is dispatched, and Linux builds here from a clean
//    checkout of the target while Windows builds on GitHub.
// 4. When all five files are on the draft it is published and the tag is checked.
// A failed run leaves the draft; it never publishes a release with files missing.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { freeGb, gitRoot, MIN_FREE_GB } from "./fork-build-lib.mjs";
import {
  ASSETS,
  buildNotes,
  FIRST_RELEASE_PRS,
  nextTag,
  pickAppRecord,
  pickUpstreamVersion,
  REPO,
} from "./fork-release-lib.mjs";
import { defaultFeedPath, parseChanges, readFeed, shippedTo } from "./fork-updates-feed.mjs";
import { getGitHubRelease, getReleaseLookupTag } from "./github-release.mjs";
import { uploadWithRetry } from "./upload-release-assets.mjs";

const { values: args } = parseArgs({
  options: {
    "dry-run": { type: "boolean", default: false },
    build: { type: "string" },
    since: { type: "string" },
  },
});

const root = gitRoot();
const feedPath = process.env.PASEO_FORK_UPDATES_FEED || defaultFeedPath(os.homedir());
const WORKFLOW = "fork-release-windows.yml";
const WINDOWS_TIMEOUT_MIN = 90;
const log = (message) => process.stderr.write(`[fork-release] ${message}\n`);

const result = {};
function note(fields) {
  Object.assign(result, fields);
  if (process.env.PASEO_FORK_RELEASE_RESULT) {
    writeFileSync(process.env.PASEO_FORK_RELEASE_RESULT, JSON.stringify(result, null, 2));
  }
}

/** Runs a command and returns its trimmed stdout; a failure throws with the command's stderr. */
function run(command, commandArgs, options = {}) {
  const done = spawnSync(command, commandArgs, { cwd: root, encoding: "utf8", ...options });
  if (done.status !== 0) {
    throw new Error(
      `${command} ${commandArgs.join(" ")}: ${(done.stderr || "").trim() || done.error}`,
    );
  }
  return done.stdout.trim();
}
const git = (...gitArgs) => run("git", gitArgs);
const lines = (text) => text.split("\n").filter(Boolean);
const isAncestor = (a, b) =>
  spawnSync("git", ["merge-base", "--is-ancestor", a, b], { cwd: root }).status === 0;

function sha256(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    createReadStream(file)
      .on("data", (chunk) => hash.update(chunk))
      .on("end", () => resolve(hash.digest("hex")))
      .on("error", reject);
  });
}

const megabytes = (bytes) => `${(bytes / 1024 ** 2).toFixed(0)} MB`;

/** The phone APK or Mac tarball of an app, or a throw that says why it cannot be attached. */
async function findAppFile({ builds, index, app, sha }) {
  const diff = (old) => lines(git("diff", "--name-only", old, sha));
  const picked = pickAppRecord({
    builds,
    index,
    app,
    unchanged: (old) => old === sha || !shippedTo(diff(old))[app],
  });
  const what = app === "phone" ? "phone APK" : "Mac app";
  if (!picked) {
    throw new Error(
      `No ${what} belongs to ${sha.slice(0, 9)}: the feed has none at or before it, or files the ${what} ships changed after the last one. ` +
        `Run a fork build ("build it") for the commit you want to release, then rerun.`,
    );
  }
  const { build, exact } = picked;
  const file = build[app].path;
  if (!existsSync(file)) {
    throw new Error(
      `The ${what} of build ${build.id} is gone (${file}); the build host keeps only the newest copies. Rebuild, then rerun.`,
    );
  }
  const bytes = statSync(file).size;
  const digest = await sha256(file);
  if (app === "phone") {
    if (bytes !== build.phone.bytes || digest !== build.phone.sha256) {
      throw new Error(
        `${file} does not match the size and sha256 the feed recorded for build ${build.id}.`,
      );
    }
  } else {
    const metaPath = path.join(path.dirname(file), "Paseo-mac-arm64.json");
    const meta = existsSync(metaPath) ? JSON.parse(readFileSync(metaPath, "utf8")) : null;
    if (
      !meta ||
      meta.sha !== build.sha ||
      meta.dirty ||
      meta.sha256 !== digest ||
      meta.bytes !== bytes
    ) {
      throw new Error(
        `${file} does not match its build record (${metaPath} ${meta ? `says ${meta.sha.slice(0, 9)}${meta.dirty ? " dirty" : ""}` : "is missing"}, feed says ${build.sha.slice(0, 9)}).`,
      );
    }
  }
  return { file, bytes, buildId: build.id, buildSha: build.sha, exact };
}

function plan() {
  log("fetching origin main, fork tags and upstream release tags (the checkout is not touched)");
  // Explicit refspecs: `--tags` fails on a tag name both remotes have with different commits.
  git(
    "fetch",
    "--quiet",
    "origin",
    "+refs/heads/main:refs/remotes/origin/main",
    "refs/tags/fork-*:refs/tags/fork-*",
  );
  try {
    git("fetch", "--quiet", "upstream", "refs/tags/v*:refs/tags/v*");
  } catch (error) {
    log(`upstream fetch failed, the upstream version may be stale: ${error.message}`);
  }
  const { builds } = readFeed(feedPath);
  if (builds.length === 0) throw new Error(`The update feed ${feedPath} has no builds.`);
  const index = args.build ? builds.findIndex((build) => build.id === args.build) : 0;
  if (index === -1) throw new Error(`No build ${args.build} in ${feedPath}.`);
  const target = builds[index];
  const sha = target.sha;
  if (!isAncestor(sha, "origin/main")) {
    throw new Error(
      `Build ${target.id} (${sha.slice(0, 9)}) is not on origin/main; releases come from pushed main.`,
    );
  }
  return { builds, index, target, sha };
}

function planNotes({ sha, target }) {
  const forkTags = lines(git("tag", "--list", "fork-*", "--sort=-version:refname"));
  const previous = forkTags.find((tag) => isAncestor(tag, sha));
  const base = args.since ?? previous;
  const subjects = lines(
    git("log", "--first-parent", "--format=%s", base ? `${base}..${sha}` : sha),
  );
  let changes = parseChanges(subjects.map((subject) => ({ subject })));
  let capped = 0;
  if (!base) {
    const prs = changes.filter((change) => change.pr !== null);
    if (prs.length > FIRST_RELEASE_PRS) capped = FIRST_RELEASE_PRS;
    changes = prs.slice(0, FIRST_RELEASE_PRS);
  }
  const stable = lines(git("tag", "--list", "v[0-9]*", "--sort=-version:refname"))
    .filter((tag) => /^v\d+\.\d+\.\d+$/.test(tag))
    .slice(0, 8);
  const upstream = pickUpstreamVersion(
    stable.map((tag) => ({ tag, ahead: Number(git("rev-list", "--count", `${sha}..${tag}`)) })),
  );
  const published = (() => {
    try {
      return JSON.parse(
        run("gh", ["release", "list", "--repo", REPO, "--limit", "100", "--json", "tagName"]),
      ).map((release) => release.tagName);
    } catch (error) {
      throw new Error(`gh release list failed (is gh logged in?): ${error.message}`, {
        cause: error,
      });
    }
  })();
  const tag = nextTag({ date: new Date(), existing: [...forkTags, ...published] });
  const notes = buildNotes({ sha, builtAt: target.builtAt, upstream, changes, capped });
  return { tag, notes, base: base ?? null, previous: previous ?? null };
}

function printPlan({ tag, notes, base, sha, target, files }) {
  const out = (text) => process.stdout.write(`${text}\n`);
  out(`Tag:    ${tag}`);
  out(`Title:  Paseo ${tag}`);
  out(`Target: build ${target.id}, ${sha}`);
  out(`Notes from: ${base ?? `(no earlier fork-* tag; newest ${FIRST_RELEASE_PRS} PRs)`}`);
  out("\nFiles:");
  for (const asset of files) out(`  ${asset.label.padEnd(24)} ${asset.detail}`);
  out("\n----- release notes -----");
  out(notes);
  out("----- end -----");
  out("\nDry run: nothing was created on GitHub, no tag, no build.");
}

function describe(found, label) {
  return {
    label,
    detail: `${path.basename(found.file)} ${megabytes(found.bytes)} (build ${found.buildId}${found.exact ? "" : `, ${found.buildSha.slice(0, 9)}: no later change reached it`})`,
  };
}

function waitFor(child, name) {
  return new Promise((resolve) => {
    child.on("error", (error) => resolve({ ok: false, error: `${name}: ${error.message}` }));
    child.on("close", (code) =>
      resolve(code === 0 ? { ok: true } : { ok: false, error: `${name} exited with ${code}` }),
    );
  });
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Dispatches the Windows workflow and waits for its run; resolves { ok, url, error }. */
async function windowsBuild({ tag, sha, lookup }) {
  const dispatchedAt = Date.now();
  run("gh", [
    "workflow",
    "run",
    WORKFLOW,
    "--repo",
    REPO,
    "--ref",
    "main",
    "-f",
    `sha=${sha}`,
    "-f",
    `tag=${tag}`,
    "-f",
    `release=${lookup}`,
  ]);
  log(`dispatched ${WORKFLOW} for ${tag}`);
  let runInfo = null;
  for (let attempt = 0; attempt < 24 && !runInfo; attempt += 1) {
    await sleep(5_000);
    const runs = JSON.parse(
      run("gh", [
        "run",
        "list",
        "--repo",
        REPO,
        "--workflow",
        WORKFLOW,
        "--event",
        "workflow_dispatch",
        "--limit",
        "10",
        "--json",
        "databaseId,createdAt,displayTitle,url",
      ]),
    );
    runInfo =
      runs.find(
        (r) => r.displayTitle.includes(tag) && Date.parse(r.createdAt) >= dispatchedAt - 60_000,
      ) ?? null;
  }
  if (!runInfo)
    return { ok: false, error: `The Windows run for ${tag} never appeared in ${REPO} Actions.` };
  note({ windowsRun: runInfo.url });
  log(`Windows run: ${runInfo.url}`);
  const deadline = Date.now() + WINDOWS_TIMEOUT_MIN * 60_000;
  while (Date.now() < deadline) {
    const status = JSON.parse(
      run("gh", [
        "run",
        "view",
        String(runInfo.databaseId),
        "--repo",
        REPO,
        "--json",
        "status,conclusion",
      ]),
    );
    if (status.status === "completed") {
      return status.conclusion === "success"
        ? { ok: true, url: runInfo.url }
        : {
            ok: false,
            url: runInfo.url,
            error: `The Windows run ${status.conclusion}: ${runInfo.url}`,
          };
    }
    await sleep(30_000);
  }
  return {
    ok: false,
    url: runInfo.url,
    error: `The Windows run took over ${WINDOWS_TIMEOUT_MIN} minutes: ${runInfo.url}`,
  };
}

async function main() {
  const { builds, index, target, sha } = plan();
  const { tag, notes, base } = planNotes({ sha, target });
  const phone = await findAppFile({ builds, index, app: "phone", sha });
  const mac = await findAppFile({ builds, index, app: "mac", sha });
  const files = [
    describe(phone, ASSETS[0].label),
    describe(mac, ASSETS[1].label),
    {
      label: ASSETS[2].label,
      detail: "built here from a clean checkout of the target, at release time",
    },
    { label: ASSETS[3].label, detail: "same build as the AppImage" },
    { label: ASSETS[4].label, detail: `built by ${WORKFLOW} on a GitHub Windows runner` },
  ];
  note({ tag, sha, buildId: target.id });

  if (args["dry-run"]) {
    printPlan({ tag, notes, base, sha, target, files });
    return;
  }

  const free = freeGb(os.homedir());
  // Before anything is created: GitHub runs a dispatched workflow only when its file is on the
  // default branch, so a release before the file is merged and pushed would stop halfway.
  try {
    run("gh", ["workflow", "view", WORKFLOW, "--repo", REPO]);
  } catch {
    throw new Error(
      `${REPO} has no ${WORKFLOW} on its default branch yet. Merge and push the PR that adds it ("build it"), then rerun.`,
    );
  }

  if (free < MIN_FREE_GB)
    throw new Error(
      `${free.toFixed(1)} GB free, below ${MIN_FREE_GB} GB; free disk space and rerun.`,
    );

  const workDir = path.join(os.homedir(), ".paseo-fork-build", `release-${tag}`);
  mkdirSync(workDir, { recursive: true });
  const notesFile = path.join(mkdtempSync(path.join(os.tmpdir(), "fork-release-")), "notes.md");
  writeFileSync(notesFile, notes);

  log(`creating draft release ${tag} at ${sha.slice(0, 9)}`);
  run("gh", [
    "release",
    "create",
    tag,
    "--repo",
    REPO,
    "--target",
    sha,
    "--draft",
    "--title",
    `Paseo ${tag}`,
    "--notes-file",
    notesFile,
  ]);
  note({ draftTag: tag });
  const draft = getGitHubRelease(REPO, tag);
  if (!draft) throw new Error(`Created draft ${tag} but cannot find it again.`);
  const lookup = getReleaseLookupTag(draft);

  const upload = async (uploads) => {
    const code = await uploadWithRetry({ release: lookup, files: uploads, repo: REPO });
    if (code !== 0)
      throw new Error(`Uploading ${uploads.map((f) => path.basename(f)).join(", ")} failed.`);
  };
  log("uploading the phone and Mac apps");
  await upload([phone.file, mac.file]);

  const windows = windowsBuild({ tag, sha, lookup });
  windows.catch(() => {});
  log("building Linux here (heavy)");
  const linuxOut = path.join(workDir, "linux");
  const linux = await waitFor(
    spawn(
      "node",
      [path.join(root, "scripts/fork-release-linux.mjs"), "--sha", sha, "--out", linuxOut],
      {
        cwd: root,
        stdio: ["ignore", 2, 2],
      },
    ),
    "Linux build",
  );
  if (!linux.ok) throw new Error(linux.error);
  const linuxFiles = readdirSync(linuxOut)
    .filter((name) =>
      ASSETS.some((asset) => asset.key.startsWith("linux") && asset.match.test(name)),
    )
    .map((name) => path.join(linuxOut, name));
  await upload(linuxFiles);

  const win = await windows;
  if (!win.ok) throw new Error(win.error);

  const have = JSON.parse(
    run("gh", ["release", "view", lookup, "--repo", REPO, "--json", "assets"]),
  ).assets.map((asset) => asset.name);
  const missing = ASSETS.filter((asset) => !have.some((name) => asset.match.test(name)));
  if (missing.length > 0) {
    throw new Error(
      `The draft is missing: ${missing.map((asset) => asset.label).join(", ")}. It stays a draft.`,
    );
  }

  log("publishing");
  run("gh", ["release", "edit", lookup, "--repo", REPO, "--tag", tag, "--draft=false"]);
  const tagged = JSON.parse(run("gh", ["api", `repos/${REPO}/git/ref/tags/${tag}`])).object;
  const tagSha =
    tagged.type === "tag"
      ? JSON.parse(run("gh", ["api", `repos/${REPO}/git/tags/${tagged.sha}`])).object.sha
      : tagged.sha;
  if (tagSha !== sha) {
    throw new Error(
      `Published ${tag} but it points at ${tagSha}, not ${sha}. Fix by hand: this is public.`,
    );
  }
  const url = JSON.parse(run("gh", ["release", "view", tag, "--repo", REPO, "--json", "url"])).url;
  note({ url, draftTag: undefined, assets: have });
  rmSync(workDir, { recursive: true, force: true });
  process.stdout.write(`${url}\n`);
}

try {
  await main();
} catch (error) {
  log(`failed: ${error.message}`);
  note({ error: error.message });
  process.exit(1);
}
