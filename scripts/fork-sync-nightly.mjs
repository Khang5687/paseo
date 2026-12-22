#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// The nightly upstream catch-up. A user systemd timer on the build host (paseo-fork-sync.timer,
// 03:00 Asia/Bangkok) runs this; see "Syncing with upstream" in CLAUDE.md.
//
//   node scripts/fork-sync-nightly.mjs               run fork-sync --apply-if-green once
//   node scripts/fork-sync-nightly.mjs --dry-run     rehearse: fork-sync --no-check (merge and report,
//                                                    never pushes), and print the message it would send
//   node scripts/fork-sync-nightly.mjs install       write the timer and service units and enable the timer
//   node scripts/fork-sync-nightly.mjs uninstall     disable and remove them
//   --checkout <path>   (install) the main checkout the timer runs in (default: this repo's main checkout)
//   --assume-exit <n>   skip fork-sync and act as if it exited n (tests the message step; pair with --dry-run)
//
// What happens after fork-sync, by its exit code: 0 (level with upstream, or merged and pushed
// green) nothing more; 3 (another fork-sync runs) skip; 1 (checks failed) or 2 (conflicts) send
// ONE message to the Paseo manager (the unarchived agent labelled topic=paseo-manager), once
// until the outcome changes, but only on the Sunday-night run (03:00 Monday) or when upstream
// has a stable release fork main lacks; other nights only log (syncNotifyDecision). It never
// starts an agent: the manager resolves it or asks the owner. Last, whatever the sync said, it
// refreshes the spare worktrees (fork-worktree.mjs).
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  newUpstreamRelease,
  paseoCli,
  pickManager,
  syncManagerMessage,
  syncNotifyDecision,
  syncOutcome,
} from "./fork-build-lib.mjs";

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    "dry-run": { type: "boolean", default: false },
    "assume-exit": { type: "string" },
    checkout: { type: "string" },
  },
});
const command = positionals[0] ?? "run";
const log = (message) => process.stdout.write(`[fork-sync-nightly] ${message}\n`);

const here = path.resolve(import.meta.dirname, "..");
const commonDir = path.resolve(
  here,
  spawnSync("git", ["rev-parse", "--git-common-dir"], {
    cwd: here,
    encoding: "utf8",
  }).stdout.trim(),
);
const mainCheckout = path.dirname(commonDir);
const syncWorktree = path.join(path.dirname(mainCheckout), "paseo-sync");
const reportPath = path.join(os.homedir(), ".paseo-fork-sync", "last-report.md");
// The exit code the manager was last told about; cleared when the sync ends green.
const notifiedPath = path.join(os.homedir(), ".paseo-fork-sync", "last-notified");

const unitDir = path.join(os.homedir(), ".config/systemd/user");
const SERVICE = "paseo-fork-sync.service";
const TIMER = "paseo-fork-sync.timer";
const systemctl = (...a) => spawnSync("systemctl", ["--user", ...a], { encoding: "utf8" });

if (command === "install") install();
else if (command === "uninstall") uninstall();
else if (command === "run") {
  const code = run();
  if (!args["dry-run"] && args["assume-exit"] === undefined) refreshSpares();
  process.exit(code);
} else {
  process.stderr.write(`unknown command ${command}; use run, install or uninstall\n`);
  process.exit(2);
}

function run() {
  // Test terminals run the owner's rc files, and a .bashrc that attaches to tmux over SSH would
  // type the tests' input into the live session; fork scripts also expect a bash SHELL. The
  // caller's agent variables go too, so a hand run behaves like the timer (which has none).
  const dropped = new Set(["SSH_CONNECTION", "SSH_CLIENT", "SSH_TTY"]);
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !dropped.has(key) && !key.startsWith("PASEO_AGENT_") && key !== "PASEO_WORKSPACE_ID",
    ),
  );
  env.SHELL = "/bin/bash";
  const assumed = args["assume-exit"];
  let code;
  if (assumed === undefined) {
    const syncArgs = args["dry-run"] ? ["--no-check"] : ["--apply-if-green"];
    log(`node scripts/fork-sync.mjs ${syncArgs.join(" ")} in ${mainCheckout}`);
    const sync = spawnSync("node", ["scripts/fork-sync.mjs", ...syncArgs], {
      cwd: mainCheckout,
      env,
      stdio: "inherit",
    });
    code = sync.status ?? 1;
  } else {
    code = Number(assumed);
  }
  const outcome = syncOutcome(code);
  log(`fork-sync exit ${code}: ${outcome.note}`);
  if (outcome.kind === "done") rmSync(notifiedPath, { force: true });
  if (outcome.kind === "done" || outcome.kind === "skip") return 0;
  if (outcome.kind === "crash") return code;

  // A dry run ignores the once-per-outcome file so it always shows what would be sent.
  const told =
    !args["dry-run"] && existsSync(notifiedPath) ? readFileSync(notifiedPath, "utf8").trim() : "";
  const decision = syncNotifyDecision({ code, told, now: new Date(), newRelease: newRelease() });
  log(decision.note);
  if (!decision.send) return 0;
  const message = syncManagerMessage({
    code,
    why: outcome.note,
    reason: decision.reason,
    reportPath,
    checkout: mainCheckout,
    worktree: syncWorktree,
  });
  if (args["dry-run"]) {
    log(`dry run: would send the Paseo manager:\n${message}`);
    return 0;
  }
  const cli = paseoCli();
  const manager = findManager(cli, env);
  if (!manager) {
    log(
      "no unarchived agent labelled topic=paseo-manager; the build summaries still say the sync failed",
    );
    return 1;
  }
  const messageFile = path.join(os.homedir(), ".paseo-fork-sync", "manager-message.md");
  writeFileSync(messageFile, message);
  const sent = spawnSync(cli, ["send", manager, "--prompt-file", messageFile, "--no-wait"], {
    env,
    encoding: "utf8",
  });
  log(`send to ${manager}: exit ${sent.status}\n${sent.stdout}${sent.stderr}`);
  if (sent.status !== 0) return 1;
  writeFileSync(notifiedPath, `${code}\n`);
  return 0;
}

/** Tomorrow's new worktrees start from tonight's code. */
function refreshSpares() {
  const made = spawnSync("nice", ["-n", "19", "node", "scripts/fork-worktree.mjs", "spare"], {
    cwd: mainCheckout,
    stdio: "inherit",
  });
  log(`fork-worktree spare exit ${made.status}`);
}

/** The newest stable upstream release tag when pushed fork main is on an older version, else null. */
function newRelease() {
  const git = (...a) => spawnSync("git", a, { cwd: mainCheckout, encoding: "utf8" });
  const listed = git("ls-remote", "--tags", "upstream");
  const manifest = git("show", "origin/main:package.json");
  if (listed.status !== 0 || manifest.status !== 0) {
    log(
      `could not read upstream tags or main's version; treating as no new release: ${listed.stderr}${manifest.stderr}`,
    );
    return null;
  }
  return newUpstreamRelease({
    lsRemote: listed.stdout,
    mainVersion: JSON.parse(manifest.stdout).version,
  });
}

function findManager(cli, env) {
  const listed = spawnSync(cli, ["ls", "-g", "--label", "topic=paseo-manager", "--json"], {
    env,
    encoding: "utf8",
  });
  if (listed.status !== 0) throw new Error(`paseo ls failed: ${listed.stderr}`);
  return pickManager(JSON.parse(listed.stdout));
}

function install() {
  const checkout = path.resolve(args.checkout ?? mainCheckout);
  mkdirSync(unitDir, { recursive: true });
  // A login shell brings mise's PATH (the clean unit environment has none); mise exec picks the
  // repo's pinned Node. The sync takes up to about 30 minutes with the e2e run.
  writeFileSync(
    path.join(unitDir, SERVICE),
    `# Written by scripts/fork-sync-nightly.mjs ("uninstall" removes it).
[Unit]
Description=Paseo fork: catch fork main up to upstream/main

[Service]
Type=oneshot
TimeoutStartSec=3h
Environment=SHELL=/bin/bash
WorkingDirectory=${checkout}
ExecStart=/bin/bash -lc 'exec mise exec -- node scripts/fork-sync-nightly.mjs'
StandardOutput=append:%h/.paseo-fork-sync/nightly.log
StandardError=append:%h/.paseo-fork-sync/nightly.log
`,
  );
  writeFileSync(
    path.join(unitDir, TIMER),
    `# Written by scripts/fork-sync-nightly.mjs ("uninstall" removes it).
[Unit]
Description=Paseo fork: nightly upstream catch-up at 03:00

[Timer]
OnCalendar=*-*-* 03:00:00 Asia/Bangkok

[Install]
WantedBy=timers.target
`,
  );
  mkdirSync(path.join(os.homedir(), ".paseo-fork-sync"), { recursive: true });
  systemctl("daemon-reload");
  const enabled = systemctl("enable", "--now", TIMER);
  if (enabled.status !== 0) throw new Error(`enable failed: ${enabled.stderr}`);
  log(
    `installed for ${checkout}; next run: ${systemctl("show", "-p", "NextElapseUSecRealtime", "--value", TIMER).stdout.trim()}`,
  );
}

function uninstall() {
  systemctl("disable", "--now", TIMER);
  rmSync(path.join(unitDir, SERVICE), { force: true });
  rmSync(path.join(unitDir, TIMER), { force: true });
  systemctl("daemon-reload");
  log("removed");
}
