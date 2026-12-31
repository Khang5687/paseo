import { runTitle } from "@getpaseo/protocol/command-run";
import { spawn } from "node:child_process";
import { asyncProperty, assert as assertProperty, constantFrom, array } from "fast-check";
import { describe, expect, it } from "vitest";
import { createNativeHeadlessTerminal } from "@/terminal/native-renderer/headless-terminal-state";
import { buildRunInput, readRunOutput, type RunOutput } from "./command";

// What a command typed by the Run card does in a real shell. `script` (util-linux) gives bash a
// terminal to live in; macOS ships another `script`, so these run on Linux.

const NONCE = "paseo-run-abc12345";
const CTRL_C = "\u0003";
const PROMPT = "PROMPT> ";

// oxlint-disable-next-line eslint/no-control-regex -- escape sequences are what this strips
const ESCAPES = /\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007]*\u0007)/g;

function plain(text: string): string {
  return text.replace(ESCAPES, "");
}

interface ShellRun {
  output: RunOutput;
  /** The rows the terminal shows a person. */
  seen: string[];
}

/**
 * Types the command into a fresh bash, then `press` as soon as `at` shows, until its exit line.
 * The job a Ctrl-C ends must print `at` itself: one that lands while bash still starts the job
 * stops neither.
 */
async function runInShell(
  command: string,
  press?: { at: string; keys: string },
): Promise<ShellRun> {
  // `script` runs this through $SHELL or sh, and dash keeps an inherited PS1 to itself.
  const start = `exec env PS1='${PROMPT}' bash --norc --noprofile -i`;
  const shell = spawn("script", ["-qfc", start, "/dev/null"], {
    env: { ...process.env, PROMPT_COMMAND: "", TERM: "xterm-256color", HISTFILE: "" },
  });
  const terminal = createNativeHeadlessTerminal({ rows: 24, cols: 100 });
  let raw = "";
  let typed = false;
  let pressed = press === undefined;
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`No exit line in: ${raw}`)), 10_000);
    shell.on("error", reject);
    shell.stdout.on("data", (chunk: Buffer) => {
      raw += chunk.toString();
      if (!typed && raw.includes(PROMPT)) {
        typed = true;
        raw = "";
        shell.stdin.write(buildRunInput(command, NONCE, runTitle(command)));
        return;
      }
      const started = plain(raw).split(new RegExp(`\\[start \\d+\\] ${NONCE}`))[1];
      if (!started) return;
      if (press && !pressed && started.includes(press.at)) {
        pressed = true;
        shell.stdin.write(press.keys);
      }
      const end = new RegExp(`\\[exit \\d+ \\d+\\] ${NONCE}`).exec(started);
      if (pressed && end && started.slice(end.index).includes(PROMPT)) {
        clearTimeout(timer);
        resolve();
      }
    });
  }).finally(() => shell.kill("SIGKILL"));
  await terminal.write(raw);
  const { oldestRow, newestRow } = terminal.getBufferBounds();
  const { rows } = terminal.getBufferWindow({
    startRow: oldestRow,
    rowCount: newestRow - oldestRow + 1,
  });
  const seen = rows
    .map((row) =>
      row
        .map((cell) => cell.char)
        .join("")
        .trimEnd(),
    )
    .filter((row) => row !== "");
  terminal.dispose();
  const lines = plain(raw.slice(raw.lastIndexOf("\u001b[3J"))).split(/\r?\n/);
  return {
    output: readRunOutput({ lines, nonce: NONCE, complete: true, settled: true }),
    seen,
  };
}

async function expectCleanTerminal(words: readonly string[]): Promise<void> {
  const { seen } = await runInShell(words.map((word) => `echo "${word}"`).join("\n"));
  expect(seen).toEqual([`$ echo "${words[0]}"`, ...words, PROMPT.trimEnd()]);
}

describe.runIf(process.platform === "linux")("a Run command in a real shell", () => {
  it("rule: the terminal of a run shows the command and what it printed, and no helper line", async () => {
    await assertProperty(
      asyncProperty(
        array(constantFrom("plain words", "it's quoted", "two  spaces", "# a comment"), {
          minLength: 1,
          maxLength: 3,
        }),
        expectCleanTerminal,
      ),
      { numRuns: 6, ignoreEqualValues: true },
    );
  }, 60_000);

  it("reports the last status, and does not run the lines after a failed `exit`-free command", async () => {
    const { output } = await runInShell("echo first\nfalse");
    expect(output).toMatchObject({ lines: ["first"], exitCode: 1 });
  });

  it("reads as stopped when the shell is told to run nothing", async () => {
    const { output } = await runInShell("(exit 130)");
    expect(output).toMatchObject({ lines: [], exitCode: 130 });
  });

  it("ends with 130 when Ctrl-C kills the command, and runs none of its later lines", async () => {
    const { output } = await runInShell("bash -c 'echo waiting; exec sleep 30'\necho too late", {
      at: "waiting",
      keys: CTRL_C,
    });
    expect(output.exitCode).toBe(130);
    expect(output.lines.join("\n")).not.toContain("too late");
  });

  it("goes on when the command handles Ctrl-C, and reports its own end", async () => {
    const { output } = await runInShell(
      `bash -c 'trap "echo cleaning" INT; echo ready; sleep 0.4; sleep 0.4; echo finished; exit 7'`,
      { at: "ready", keys: CTRL_C },
    );
    expect(output.lines.join("\n")).toContain("cleaning");
    expect(output.lines.join("\n")).toContain("finished");
    expect(output.exitCode).toBe(7);
  });
});
