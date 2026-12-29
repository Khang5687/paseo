#!/usr/bin/env node
// Fork-only (Khang5687/paseo); never upstreamed.
// Once a week, at night: every unit, browser, daemon, CLI and desktop test of fork main on GitHub,
// and the app's browser specs that no fork PR lists, which no other check runs. The Paseo manager
// gets one message when it is not green. See "The check" in docs/fork-integrator.md.
//
//   node scripts/fork-check-weekly.mjs             run it now, and wait for it
//   node scripts/fork-check-weekly.mjs install     write and enable the user systemd timer
//   node scripts/fork-check-weekly.mjs uninstall   disable and remove it
//   --checkout <path>   (install) the checkout it runs in (default: this repo's main checkout)
//
// It makes way for every other check: it waits until none runs, and one that starts stops it; it
// then starts again after that one (fork-check-github.mjs --full).
import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { tellManager } from "./fork-build-lib.mjs";

const DIR = path.join(os.homedir(), ".paseo-fork-build", "weekly");
const UNIT = "paseo-fork-check-weekly";
// Other checks may go first all night. This ends before systemd's limit, so the message still goes out.
const GIVE_UP_MS = 5.5 * 60 * 60 * 1000;
const log = (line) => process.stdout.write(`${new Date().toISOString()} ${line}\n`);

function run() {
  const check = spawnSync(
    process.execPath,
    [path.join(import.meta.dirname, "fork-check-github.mjs"), "--full"],
    { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], timeout: GIVE_UP_MS },
  );
  const report = path.join(DIR, "report.md");
  writeFileSync(report, check.stdout);
  log(`exit ${check.status}\n${check.stdout}`);
  if (check.status === 0) return;
  // A crash ends with 1 too, and then no test said a word.
  const isRed = check.status === 1 && check.stdout.includes("Fork check: FAIL");
  tellManager({
    log,
    file: path.join(DIR, "message.md"),
    message: [
      isRed
        ? "The weekly full run of fork main is red: tests fail that no PR check runs."
        : "The weekly full run of fork main did not finish, so nobody knows whether it is red.",
      `Report: ${report}`,
      "",
      check.stdout,
      isRed
        ? "For each red file, find out whether the app or the test is wrong, and fix it in its own PR that lists the file. This message comes once per run."
        : `Why: ${path.join(DIR, "weekly.log")}. Run it again with: node scripts/fork-check-weekly.mjs`,
    ].join("\n"),
  });
}

const unitDir = path.join(os.homedir(), ".config/systemd/user");
const unitFile = (kind) => path.join(unitDir, `${UNIT}.${kind}`);
const systemctl = (...unitArgs) =>
  spawnSync("systemctl", ["--user", ...unitArgs], { encoding: "utf8" });

function install(checkout) {
  const header = `# Written by scripts/fork-check-weekly.mjs ("uninstall" removes it).`;
  mkdirSync(unitDir, { recursive: true });
  // Six hours: a build and its app builds may go first more than once in a night.
  writeFileSync(
    unitFile("service"),
    `${header}
[Unit]
Description=Paseo fork: every test of main that no other check runs, on GitHub

[Service]
Type=oneshot
TimeoutStartSec=6h
Environment=SHELL=/bin/bash
WorkingDirectory=${checkout}
ExecStart=/bin/bash -lc 'exec mise exec -- node scripts/fork-check-weekly.mjs'
StandardOutput=append:%h/.paseo-fork-build/weekly/weekly.log
StandardError=append:%h/.paseo-fork-build/weekly/weekly.log
`,
  );
  writeFileSync(
    unitFile("timer"),
    `${header}
[Unit]
Description=Paseo fork: the weekly full test run, Sunday 01:00

[Timer]
OnCalendar=Sun *-*-* 01:00:00 Asia/Bangkok

[Install]
WantedBy=timers.target
`,
  );
  systemctl("daemon-reload");
  const enabled = systemctl("enable", "--now", `${UNIT}.timer`);
  if (enabled.status !== 0) throw new Error(`enable failed: ${enabled.stderr}`);
  log(`installed for ${checkout}; log: ${path.join(DIR, "weekly.log")}`);
}

function uninstall() {
  systemctl("disable", "--now", `${UNIT}.timer`);
  for (const kind of ["service", "timer"]) rmSync(unitFile(kind), { force: true });
  systemctl("daemon-reload");
  log("removed");
}

const { values: args, positionals } = parseArgs({
  allowPositionals: true,
  options: { checkout: { type: "string" } },
});
mkdirSync(DIR, { recursive: true });
const command = positionals[0] ?? "run";
if (command === "run") run();
else if (command === "install") {
  const common = spawnSync("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], {
    cwd: import.meta.dirname,
    encoding: "utf8",
  }).stdout.trim();
  install(path.resolve(args.checkout ?? path.dirname(common)));
} else if (command === "uninstall") uninstall();
else {
  process.stderr.write(`unknown command ${command}; use install or uninstall, or none\n`);
  process.exit(2);
}
