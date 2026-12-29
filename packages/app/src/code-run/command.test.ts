import { formatRunDuration } from "@getpaseo/protocol/command-run";
import { array, assert as assertProperty, constantFrom, nat, option, property } from "fast-check";
import { describe, expect, it, test } from "vitest";
import {
  buildRunInput,
  commandRisk,
  formatRunReport,
  readRunOutput,
  readRunPrompt,
  resolveRunPrompt,
  shellFenceCommand,
} from "./command";

const NONCE = "paseo-run-abc123";

const screenRow = constantFrom(
  "",
  "",
  "   ",
  "CPU[|||  12%]",
  "  1 top",
  "~",
  "Bảng điều khiển",
  "$ npm test",
);
const askedRow = constantFrom(
  { row: "[sudo] password for k:", asks: "password" },
  { row: "Enter passphrase for key '/home/k/.ssh/id':", asks: "password" },
  { row: "Continue? [y/N]", asks: "confirm" },
);

test("rule: a program that fills the terminal shows its screen in the Run card, and what it asks", () => {
  assertProperty(
    property(
      array(screenRow, { minLength: 1, maxLength: 20 }),
      option(askedRow),
      option(constantFrom('[chain] 0:sudo*  "omen" 06:12', "F1Help  F10Quit")),
      nat(20),
      (rows, asked, bar, gap) => {
        // tmux keeps its bar on the last row, far under the words.
        const drawn = [...rows, ...(asked ? [asked.row] : []), ...Array<string>(gap).fill("")];
        const lines = bar ? [...drawn, bar] : drawn;
        const seen = lines.filter((line) => line.trim() !== "");
        const run = readRunOutput({ lines, nonce: NONCE, complete: true, settled: true });

        expect(run.exitCode).toBeNull();
        expect(run.lines.filter((line) => line.trim() !== "")).toEqual(seen);
        expect(run.screen).toBe(seen.length > 0);
        // The card shows its last lines, so a long gap would push the words out of it.
        const gaps = run.lines.filter(
          (line, index) => line.trim() === "" && !run.lines[index + 1]?.trim(),
        );
        expect(gaps).toEqual([]);
        if (asked) expect(readRunPrompt(run.lines, run.screen)?.kind).toBe(asked.asks);
      },
    ),
  );
});

describe("shellFenceCommand", () => {
  it("runs only shell fence languages", () => {
    expect(shellFenceCommand("bash", "npm test\n")).toBe("npm test");
    expect(shellFenceCommand("SH", "ls")).toBe("ls");
    expect(shellFenceCommand("zsh title=x", "ls")).toBe("ls");
    expect(shellFenceCommand("ts", "ls")).toBeNull();
    expect(shellFenceCommand("powershell", "ls")).toBeNull();
    expect(shellFenceCommand("constructor", "ls")).toBeNull();
  });

  it("keeps a multi-line script intact apart from surrounding blank lines", () => {
    expect(shellFenceCommand("bash", "\n# install\nnpm ci\n\nnpm test\n\n")).toBe(
      "# install\nnpm ci\n\nnpm test",
    );
  });

  it("does not offer a block with no command", () => {
    expect(shellFenceCommand("bash", "# just a note\n\n")).toBeNull();
    expect(shellFenceCommand("sh", "   \n")).toBeNull();
  });

  it("takes console prompts and drops their output", () => {
    const transcript = "$ git status\nOn branch main\n$ npm run build \\\n> --watch\nwatching...\n";
    expect(shellFenceCommand("console", transcript)).toBe("git status\nnpm run build \\\n--watch");
    expect(shellFenceCommand("console", "On branch main\nnothing to commit")).toBeNull();
  });
});

describe("buildRunInput", () => {
  it("groups the block so stdin readers cannot consume the status line", () => {
    const typed = buildRunInput("sudo true\necho ok", NONCE, "sudo true").split("\r");
    expect(typed.map((line) => line.split(" ")[0])).toEqual([":", "{", "sudo", "echo", "};", ""]);
    expect(typed.at(-2)).toBe(`}; _paseo_precmd_run ${NONCE}`);
  });
});

describe("readRunOutput", () => {
  it("shows nothing while the shell still echoes the typed wrapper", () => {
    const lines = [
      `$ : ${NONCE}; setopt interactive_comments 2>/dev/null`,
      `$ { _paseo_precmd_run() { printf '[exit]' ${NONCE}; }`,
      "> npm test",
    ];
    expect(readRunOutput({ lines, nonce: NONCE, complete: true, settled: true })).toEqual({
      lines: [],
      exitCode: null,
      durationSeconds: null,
      screen: false,
    });
  });
  const screen = [
    `me@host app % : ${NONCE}; setopt interactive_comments 2>/dev/null`,
    `me@host app % { printf '[start %s] %s\\n' "$(date +%s)" ${NONCE}`,
    "cursh> npm test",
    `cursh> }; printf '\\n[exit %s %s] %s\\n' "$?" "$(date +%s)" ${NONCE}`,
    `[start 1730000000] ${NONCE}`,
    "PASS src/a.test.ts",
    "",
    `[exit 1 1730000003] ${NONCE}`,
    "me@host app %",
    "",
  ];

  const read = (
    lines: readonly string[],
    options: { complete?: boolean; settled?: boolean } = {},
  ) =>
    readRunOutput({
      lines,
      nonce: NONCE,
      complete: options.complete ?? true,
      settled: options.settled ?? true,
    });

  it("returns the output between the start and status lines with the host duration", () => {
    expect(read(screen)).toEqual({
      lines: ["PASS src/a.test.ts"],
      exitCode: 1,
      durationSeconds: 3,
      screen: false,
    });
  });

  it("reports a running command without a status", () => {
    expect(read(screen.slice(0, 6))).toEqual({
      lines: ["PASS src/a.test.ts"],
      exitCode: null,
      durationSeconds: null,
      screen: false,
    });
  });

  it("shows nothing before the shell has read the command", () => {
    expect(read(["me@host app %", ""], { settled: false })).toEqual({
      lines: [],
      exitCode: null,
      durationSeconds: null,
      screen: false,
    });
  });

  it("shows the screen a full-screen program drew over the run", () => {
    // tmux on the alternate screen: sudo's prompt above tmux's status bar, no wrapper lines.
    const bar = '[chain] 0:sudo*          "omen" 06:12 15-Nov';
    const tmux = ["[sudo] password for k:", ...Array<string>(21).fill(""), bar, ""];
    expect(read(tmux)).toEqual({
      lines: ["[sudo] password for k:", "", bar],
      exitCode: null,
      durationSeconds: null,
      screen: true,
    });
  });

  it("keeps what a command printed after clearing the screen once it ends", () => {
    expect(read(["total 0", "", `[exit 0 1730000009] ${NONCE}`, "me@host app %"])).toEqual({
      lines: ["total 0"],
      exitCode: 0,
      durationSeconds: null,
      screen: false,
    });
  });

  it("treats a window whose echo scrolled away as all output", () => {
    expect(
      read(["line 900", "line 901", `[exit 0 1730000009] ${NONCE}`], { complete: false }),
    ).toEqual({
      lines: ["line 900", "line 901"],
      exitCode: 0,
      durationSeconds: null,
      screen: false,
    });
  });

  it("ignores another run's status line", () => {
    const other = [...screen.slice(0, 6), "[exit 0 1730000003] paseo-run-other"];
    expect(read(other).exitCode).toBeNull();
  });
});

describe("readRunPrompt", () => {
  it("recognizes the password prompts sudo, ssh and login tools print", () => {
    expect(readRunPrompt(["Building", "[sudo] password for khang:"])).toEqual({
      kind: "password",
      sudo: true,
      named: true,
    });
    expect(readRunPrompt(["Password:"])).toEqual({ kind: "password", sudo: false, named: true });
    expect(readRunPrompt(["Enter passphrase for key '/Users/me/.ssh/id_ed25519':"])).toEqual({
      kind: "password",
      sudo: false,
      named: true,
    });
  });

  it("recognizes yes/no confirmations", () => {
    for (const line of ["Proceed? [y/N]", "Overwrite (y/n)", "Are you sure (yes/no)?", "Continue?"])
      expect(readRunPrompt([line])).toEqual({ kind: "confirm" });
  });

  it("only looks at the line being waited on", () => {
    expect(readRunPrompt(["Password:", "Done"])).toBeNull();
    expect(readRunPrompt([])).toBeNull();
  });

  it("finds a prompt above a full-screen program's status bar", () => {
    const tmux = ["[sudo] password for k:", "", '[chain] 0:sudo*  "omen" 06:12'];
    expect(readRunPrompt(tmux, true)).toEqual({ kind: "password", sudo: true, named: true });
    expect(readRunPrompt(tmux)).toBeNull();
  });
});

describe("resolveRunPrompt", () => {
  const resolve = (lines: string[], secretInput: boolean | undefined) =>
    resolveRunPrompt({ lines, screen: false, secretInput });

  it("masks a hidden line the printed text does not call a password", () => {
    expect(resolve(["2FA key:"], true)).toEqual({ kind: "password", sudo: false, named: false });
  });

  it("keeps the sudo label when the pty and the text agree", () => {
    expect(resolve(["[sudo] password for k:"], true)).toEqual({
      kind: "password",
      sudo: true,
      named: true,
    });
  });

  it("shows a visible line the text guess would have masked", () => {
    expect(resolve(["Password reset done, type your name:"], false)).toBeNull();
    expect(resolve(["Proceed? [y/N]"], false)).toEqual({ kind: "confirm" });
  });

  it("falls back to the text guess when the pty cannot tell", () => {
    expect(resolve(["[sudo] password for k:"], undefined)).toEqual({
      kind: "password",
      sudo: true,
      named: true,
    });
    expect(resolve(["What is your name?"], undefined)).toBeNull();
  });

  it("masks a question that says its answer is hidden or names a secret when the pty cannot tell", () => {
    const masked = { kind: "password", sudo: false, named: false };
    for (const line of [
      "Paste that password (hidden):",
      "Google client secret (hidden):",
      "Paste the address (hidden): ",
      "Copy it from Bitwarden again and paste it once more (hidden):",
      "ElevenLabs API key:",
      "2FA key:",
      "Paste your token (it will not be shown) >",
    ])
      expect(resolve([line], undefined), line).toEqual(masked);
  });

  it("keeps ordinary lines that mention a secret visible", () => {
    for (const line of [
      "password saved root-only in /etc/offsite-backup/restic-password; both pastes match",
      "Google client ID (ends .apps.googleusercontent.com):",
      "Address of the SECOND Google account (the one with the 5 TB plan):",
      "3 hidden files skipped",
    ])
      expect(resolve([line], undefined), line).toBeNull();
    expect(resolve(["Overwrite the token? [y/N]:"], undefined)).toEqual({ kind: "confirm" });
  });
});

describe("commandRisk", () => {
  it("flags elevation anywhere a command starts", () => {
    expect(commandRisk("sudo bash /tmp/apply.sh")).toBe("admin");
    expect(commandRisk("cd /etc && sudo vim hosts")).toBe("admin");
    expect(commandRisk("FOO=1 doas reboot")).toBe("admin");
    expect(commandRisk("echo pseudo sudoers")).toBeNull();
  });

  it("flags recursive deletes", () => {
    expect(commandRisk("rm -rf node_modules")).toBe("deletes");
    expect(commandRisk("rm -fr build")).toBe("deletes");
    expect(commandRisk("rm -r -f dist")).toBe("deletes");
    expect(commandRisk("rm file.txt")).toBeNull();
  });
});

describe("formatRunDuration", () => {
  it("stays short at every scale", () => {
    expect(formatRunDuration(3)).toBe("3s");
    expect(formatRunDuration(125)).toBe("2m 05s");
    expect(formatRunDuration(3720)).toBe("1h 02m");
  });
});

describe("formatRunReport", () => {
  const labels = {
    exitStatus: "Exit status",
    stopped: "Stopped",
    truncated: "[earlier output cut]",
  };

  it("fences the command with its output and ending", () => {
    expect(formatRunReport({ command: "ls", output: ["a", "b"], exitCode: 0, labels })).toBe(
      "```console\n$ ls\na\nb\n```\nExit status 0",
    );
    expect(formatRunReport({ command: "sleep 9", output: [], exitCode: null, labels })).toBe(
      "```console\n$ sleep 9\n```\nStopped",
    );
  });

  it("keeps the tail of long output on whole lines", () => {
    const output = Array.from({ length: 2000 }, (_, index) => `line ${index}`);
    const report = formatRunReport({ command: "seq", output, exitCode: 0, labels });
    expect(report).toContain("[earlier output cut]\n");
    expect(report).toContain("line 1999\n```");
    expect(report).not.toContain("line 0\n");
    expect(report.length).toBeLessThan(8200);
    const firstKept = report.split("\n")[3];
    expect(firstKept).toMatch(/^line \d+$/);
  });

  it("uses a longer fence when the output contains one", () => {
    const report = formatRunReport({
      command: "cat x.md",
      output: ["```js", "```"],
      exitCode: 0,
      labels,
    });
    expect(report.startsWith("````console\n")).toBe(true);
  });
});
