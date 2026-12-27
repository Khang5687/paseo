// Fork-only (Khang5687/paseo); never upstreamed.
// Moves what GitHub built to the build host. GitHub's artifact storage answers this host with
// 0.4 MB/s per connection (2026-12-23), so a file comes over many connections, and an app that was
// taken before comes as its difference to that one: the Mac app is 224 MB, its difference 11 MB.
// See "Built on GitHub" in docs/fork-updates.md.
import { spawnSync } from "node:child_process";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { open } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { REPO } from "./fork-release-lib.mjs";
import { sha256File } from "./fork-updates-feed.mjs";

// zstd reads the old file as its window, 2^30 bytes at most: the largest app is 640 MB.
const WINDOW = "--long=30";
const CONNECTIONS = 64;

const defaultCache = path.join(os.homedir(), ".cache", "paseo-fork-apps");

export function gh(...ghArgs) {
  const done = spawnSync("gh", ghArgs, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return { ok: done.status === 0, out: done.stdout ?? "", err: `${done.stderr ?? ""}` };
}

export function ghJson(...ghArgs) {
  const done = gh(...ghArgs);
  if (!done.ok) throw new Error(`gh ${ghArgs[0]} ${ghArgs[1]}: ${done.err.trim()}`);
  return JSON.parse(done.out);
}

export function runner(log) {
  return (command, commandArgs, options = {}) => {
    log(`${command} ${commandArgs.join(" ")}`);
    const done = spawnSync(command, commandArgs, { stdio: ["ignore", 2, 2], ...options });
    if (done.status !== 0) throw new Error(`${command} ${commandArgs[0]} failed (${done.status})`);
  };
}

const deltaName = (app, base) => `${app}-from-${base}`;

/** The run each app was last taken from, for the apps kept in `cache`: `{ mac: 123 }`. */
export function keptRuns({ apps, cache = defaultCache }) {
  return Object.fromEntries(
    apps.flatMap((app) => {
      const kept = readKept(app, cache);
      return kept ? [[app, kept.run]] : [];
    }),
  );
}

function readKept(app, cache) {
  const meta = path.join(cache, `${app}.json`);
  const tar = path.join(cache, `${app}.tar`);
  return existsSync(meta) && existsSync(tar)
    ? { tar, run: JSON.parse(readFileSync(meta, "utf8")).run }
    : null;
}

/** Keeps `tar`, made by run `run`, as what the next one of `app` differs from. */
export function keep({ app, run, tar, cache = defaultCache }) {
  mkdirSync(cache, { recursive: true });
  rmSync(path.join(cache, `${app}.json`), { force: true });
  try {
    renameSync(tar, path.join(cache, `${app}.tar`));
  } catch (error) {
    if (error.code !== "EXDEV") throw error;
    copyFileSync(tar, path.join(cache, `${app}.tar`));
  }
  writeFileSync(path.join(cache, `${app}.json`), `${JSON.stringify({ run })}\n`);
}

/** Writes how `tar` differs from `base` to `delta`, and the sha256 of `tar` beside it. */
export async function writeDelta({ tar, base, delta, run }) {
  run("zstd", ["-q", "-T0", "-3", WINDOW, `--patch-from=${base}`, tar, "-o", delta]);
  writeFileSync(`${delta}.sha256`, await sha256File(tar));
}

/** Makes `tar` out of `base` and `delta` again; throws when it is not the same file. */
export async function applyDelta({ tar, base, delta, run }) {
  rmSync(tar, { force: true });
  run("zstd", ["-q", "-d", WINDOW, "--memory=2048MB", `--patch-from=${base}`, delta, "-o", tar]);
  const wanted = readFileSync(`${delta}.sha256`, "utf8");
  const found = await sha256File(tar);
  if (found !== wanted) throw new Error(`${path.basename(tar)} is ${found}, not ${wanted}`);
}

/**
 * On GitHub: writes `out`/whole, the artifact `app`: the `tars` packed, and `commit`. With `base`,
 * the run whose `app` the build host keeps, also `out`/delta, the artifact `<app>-from-<base>`. An
 * old artifact GitHub deleted only means there is no delta. `difference({ tar, old, dir })` writes it
 * from the first tar and that run's; by default it is zstd's.
 */
export async function ship({ app, tars, commit, base, out, log, difference }) {
  const run = runner(log);
  const whole = path.join(out, "whole");
  mkdirSync(whole, { recursive: true });
  writeFileSync(path.join(whole, "commit"), `${commit}\n`);
  for (const tar of tars) {
    run("zstd", ["-q", "-T0", "-3", tar, "-o", path.join(whole, `${path.basename(tar)}.zst`)]);
  }
  if (!base) return;
  const delta = path.join(out, "delta");
  try {
    const [tar] = tars;
    const name = path.basename(tar);
    const { artifacts } = ghJson("api", `repos/${REPO}/actions/runs/${base}/artifacts?name=${app}`);
    if (!artifacts[0] || artifacts[0].expired) throw new Error(`run ${base} has no ${app} left`);
    const work = mkdtempSync(path.join(os.tmpdir(), "fork-apps-base-"));
    await download({ artifact: artifacts[0], dir: work, run });
    const old = path.join(work, name);
    run("zstd", ["-q", "-d", `${old}.zst`, "-o", old]);
    rmSync(`${old}.zst`);
    mkdirSync(delta);
    if (difference) await difference({ tar, old, dir: delta, run });
    else await writeDelta({ tar, base: old, delta: path.join(delta, `${name}.delta`), run });
    writeFileSync(path.join(delta, "commit"), `${commit}\n`);
    const sizes = readdirSync(delta).map((file) => statSync(path.join(delta, file)).size);
    log(`difference to run ${base}: ${sizes.reduce((sum, size) => sum + size)} bytes`);
  } catch (error) {
    rmSync(delta, { recursive: true, force: true });
    log(`no difference to run ${base}: ${error.message}`);
  }
}

/**
 * On the build host: waits for what run `runId` made of `app`, and downloads it into `dir`: the
 * difference to the kept one when there is one, else the whole. The tars are in `dir`, plain when
 * `plain`, else packed as they came. An app this module does not keep comes as its difference to
 * run `base` when there is one; the caller applies it. Returns `{ commit, whole }`.
 */
export async function receive(options) {
  const { app, runId, dir, plain, base = null, timer, log, cache = defaultCache } = options;
  const run = runner(log);
  const kept = plain ? readKept(app, cache) : null;
  const from = kept?.run ?? base;
  const names = [...(from ? [deltaName(app, from)] : []), app];
  const step = async (name, work, note) => {
    const started = Date.now();
    const value = await work();
    timer.record(name, (Date.now() - started) / 1000, note?.(value) ?? "");
    return value;
  };
  let artifact = await step("wait for GitHub", () => waitForArtifact({ runId, app, names, log }));
  const fetchIt = () =>
    step(
      "download",
      async () => {
        await download({ artifact, dir, run });
        return artifact.size_in_bytes;
      },
      (bytes) => `${(bytes / 1024 ** 2).toFixed(0)} MB`,
    );
  await fetchIt();
  if (kept && artifact.name !== app) {
    const delta = readdirSync(dir).find((name) => name.endsWith(".delta"));
    const tar = path.join(dir, delta.slice(0, -".delta".length));
    try {
      await step("apply the difference", () =>
        applyDelta({ tar, base: kept.tar, delta: path.join(dir, delta), run }),
      );
    } catch (error) {
      log(`taking the whole ${app}: ${error.message}`);
      rmSync(tar, { force: true });
      artifact = await waitForArtifact({ runId, app, names: [app], log });
      await fetchIt();
    }
  }
  if (plain && artifact.name === app) {
    for (const name of readdirSync(dir).filter((one) => one.endsWith(".tar.zst"))) {
      run("zstd", ["-q", "-d", path.join(dir, name), "-o", path.join(dir, name.slice(0, -4))]);
    }
  }
  const commit = readFileSync(path.join(dir, "commit"), "utf8").trim();
  return { commit, whole: artifact.name === app };
}

/** Waits for the first of `names` the run has; throws when the job `app` failed. */
async function waitForArtifact({ runId, app, names, log }) {
  const which = `repos/${REPO}/actions/runs/${runId}`;
  const deadline = Date.now() + 60 * 60_000;
  let failures = 0;
  while (Date.now() < deadline) {
    try {
      const { artifacts } = ghJson("api", `${which}/artifacts?per_page=100`);
      const found = names
        .map((name) => artifacts.find((artifact) => artifact.name === name))
        .find(Boolean);
      if (found) return found;
      const { jobs } = ghJson("api", `${which}/jobs?per_page=30`);
      const job = jobs.find(({ name }) => name === app);
      failures = 0;
      if (job?.status === "completed" && job.conclusion !== "success") {
        throw new Error(`the job ended ${job.conclusion}: ${job.html_url}`, { cause: "job" });
      }
    } catch (error) {
      if (error.cause === "job" || (failures += 1) >= 30) throw error;
      log(error.message);
    }
    await sleep(5_000);
  }
  throw new Error(`no ${app} after an hour`);
}

/** Downloads the artifact, checks GitHub's sha256 of it, and unpacks the zip into `dir`. */
export async function download({ artifact, dir, run }) {
  const zip = path.join(dir, "artifact.zip");
  const token = spawnSync("gh", ["auth", "token"], { encoding: "utf8" }).stdout.trim();
  // The address GitHub answers with holds for minutes, so every connection asks for its own.
  const address = async () => {
    const from = `https://api.github.com/repos/${REPO}/actions/artifacts/${artifact.id}/zip`;
    const answer = await fetch(from, {
      headers: { authorization: `Bearer ${token}` },
      redirect: "manual",
    });
    const url = answer.headers.get("location");
    if (!url) throw new Error(`${from}: HTTP ${answer.status}`);
    return url;
  };
  await downloadParts({ address, bytes: artifact.size_in_bytes, file: zip });
  const sha256 = `sha256:${await sha256File(zip)}`;
  if (sha256 !== artifact.digest) throw new Error(`${sha256}, but GitHub has ${artifact.digest}`);
  run("unzip", ["-q", "-o", zip, "-d", dir]);
  rmSync(zip);
}

/**
 * Fills `file` over many connections. A part that breaks off goes on where it stopped. Asking for
 * the first address is tried again too: GitHub can answer 404 for an artifact it has just listed.
 */
export async function downloadParts({ address, bytes, file, connections = CONNECTIONS }) {
  const target = await open(file, "w");
  try {
    const first = address();
    const size = Math.max(Math.ceil(bytes / connections), 256 * 1024);
    const starts = Array.from({ length: Math.ceil(bytes / size) }, (_, index) => index * size);
    await Promise.all(
      starts.map(async (start) => {
        const end = Math.min(start + size, bytes);
        let at = start;
        for (let attempt = 1; at < end; attempt += 1) {
          try {
            const url = await (attempt === 1 ? first : address());
            const answer = await fetch(url, { headers: { range: `bytes=${at}-${end - 1}` } });
            if (answer.status !== 206) throw new Error(`HTTP ${answer.status}`);
            for await (const chunk of answer.body) {
              await target.write(chunk, 0, chunk.length, at);
              at += chunk.length;
            }
          } catch (error) {
            if (attempt >= 5) throw error;
            await sleep(attempt * 1_000);
          }
        }
      }),
    );
  } finally {
    await target.close();
  }
}
