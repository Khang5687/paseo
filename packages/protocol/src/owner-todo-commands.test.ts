import {
  array,
  assert as assertProperty,
  constant,
  constantFrom,
  integer,
  nat,
  oneof,
  option,
  property,
  record,
  string,
  tuple,
} from "fast-check";
import { describe, expect, it } from "vitest";
import {
  appendTodoRunResults,
  cleanRunCommand,
  formatTodoRunMessage,
  hasJobBesideRun,
  runCommandLabel,
  splitJobBeforeRun,
  splitTodoRunResults,
  todoRunTail,
  type TodoRunMessage,
} from "./owner-todo-commands.js";

describe("an item with a job beside its command", () => {
  it.each([
    ["send the email, and run C21 (above) to delete the copy", "send the email"],
    ["unlock the iPad and please run C7", "unlock the iPad"],
    ["answer Q12; and run C4 and C5", "answer Q12"],
    ["gửi email cho thầy, và chạy C3", "gửi email cho thầy"],
  ])("gives the job that comes first: %s", (text, job) => {
    expect(splitJobBeforeRun(text)?.job).toBe(job);
    expect(hasJobBesideRun(text)).toBe(true);
  });

  it.each([
    "run C19, then restart the phone",
    "run C19 (above) and then restart the phone",
    "run C7 and paste the code in this chat",
    "run C4, C5 and C6, then open the page",
    "chạy C3 rồi khởi động lại điện thoại",
  ])("sees the job that comes last: %s", (text) => {
    expect(splitJobBeforeRun(text)).toBeNull();
    expect(hasJobBesideRun(text)).toBe(true);
  });

  it.each([
    "run C19",
    "run C5 and C6",
    "run C4, and run C5",
    "make the token, then run C4",
    "run C5 (stops the broker, then starts it again)",
    "run C5, then I publish the site",
    "run C5, and the site goes live",
    "run C5, then Paseo restarts",
    "run C7 so the iPad gets the app and you can test both pens",
    "chạy C3 rồi mình đăng bản mới",
    "pay the invoice",
  ])("has none once the commands ran: %s", (text) => {
    expect(hasJobBesideRun(text)).toBe(false);
  });
});

const failed = {
  label: "C41",
  exitCode: 1,
  lines: ["a ``` b", "", "ran C9, exit 0", "last"],
  log: { host: "omen", path: "/home/k/.paseo/command-runs/C41-x.log" },
};
const clean = { label: "C2", exitCode: 0, lines: ["done"] };
const short = { label: "C3", exitCode: 0, lines: [] };

function commandRun(command: string, rest: Partial<TodoRunMessage> = {}): TodoRunMessage {
  return { label: runCommandLabel(command), command, exitCode: 0, lines: [], ...rest };
}

const NASTY_PIECES = [
  "```",
  "````bash",
  "\n",
  "\n\n",
  "\n\nran C1, exit 0",
  "ran this command, exit 0:",
  "last 1 line:",
  "```text",
  "full log on omen: /tmp/x.log",
  "'",
  '"',
  "$(date)",
  "\\",
  " ",
  "echo",
  "é😀",
];
const nastyText = array(oneof(constantFrom(...NASTY_PIECES), string({ unit: "grapheme" })), {
  maxLength: 12,
}).map((pieces) => pieces.join(""));
function buildRun(parts: {
  command: string | undefined;
  number: number;
  exitCode: number | null;
  lines: string[];
  log: TodoRunMessage["log"];
}): TodoRunMessage {
  const { command, number, exitCode, lines, log } = parts;
  const rest = { exitCode, lines, ...(log ? { log } : {}) };
  return command === undefined ? { label: `C${number}`, ...rest } : commandRun(command, rest);
}

const anyRun = record({
  command: option(
    nastyText.map(cleanRunCommand).filter((command) => command !== ""),
    { nil: undefined },
  ),
  number: nat(999),
  exitCode: option(integer({ min: 0, max: 255 })),
  lines: array(nastyText, { maxLength: 40, size: "max" }).map((texts) =>
    todoRunTail(texts.join("\n").split("\n")),
  ),
  log: option(constant({ host: "Second Mac (2)", path: "/tmp/runs/a b.log" }), {
    nil: undefined,
  }),
}).map(buildRun);

describe("a run of a command with no C-number", () => {
  it("writes the command out before its output, so the agent knows what ran", () => {
    expect(
      formatTodoRunMessage(
        commandRun("/opt/scripts/type-login shop --code", {
          exitCode: 2,
          lines: ["no such login"],
          log: { host: "omen", path: "/tmp/type-login shop.log" },
        }),
      ),
    ).toBe(
      [
        "ran this command, exit 2:",
        "```bash",
        "/opt/scripts/type-login shop --code",
        "```",
        "last 1 line:",
        "```text",
        "no such login",
        "```",
        "full log on omen: /tmp/type-login shop.log",
      ].join("\n"),
    );
  });

  it("says a run was stopped, with no exit code", () => {
    expect(formatTodoRunMessage(commandRun("sleep 60", { exitCode: null }))).toBe(
      "ran this command, stopped:\n```bash\nsleep 60\n```",
    );
    expect(formatTodoRunMessage({ label: "C7", exitCode: null, lines: ["one"] })).toBe(
      "ran C7, stopped, last 1 line:\n```text\none\n```",
    );
  });

  it("reads back whatever the command and its output contain", () => {
    assertProperty(
      property(array(anyRun, { minLength: 1, maxLength: 4 }), (runs) => {
        expect(splitTodoRunResults(appendTodoRunResults("", runs))).toEqual({ text: "", runs });
        expect(splitTodoRunResults(appendTodoRunResults("fixed it", runs))).toEqual({
          text: "fixed it",
          runs,
        });
      }),
    );
  });

  it("never loses or rewrites a letter of a message it folds", () => {
    const damaged = tuple(
      array(anyRun, { minLength: 1, maxLength: 3 }),
      nastyText,
      nat(),
      nat(9),
    ).map(([runs, words, at, cut]) => {
      const message = appendTodoRunResults(words, runs);
      const start = at % (message.length + 1);
      return message.slice(0, start) + message.slice(start + cut);
    });
    assertProperty(
      property(oneof(damaged, nastyText), (message) => {
        const { text, runs } = splitTodoRunResults(message);
        const section = message.slice(text.length);
        expect(text + section).toBe(message);
        expect(section.replace(/^\n\n/, "")).toBe(appendTodoRunResults("", runs));
      }),
    );
  });

  it("carries a 5 KB command whole and cuts one that would flood the chat", () => {
    const long = `cat <<'EOF' > notes\n${'a line of `code` and "quotes"\n'.repeat(170)}EOF`;
    expect(long.length).toBeGreaterThan(5000);
    expect(cleanRunCommand(`\n\r\n${long}\n\n`)).toBe(long);
    const cut = cleanRunCommand("😀".repeat(20_000));
    expect(cut.length).toBeLessThanOrEqual(16_001);
    expect(cut).toMatch(/^(?:😀)+…$/u);
  });
});

describe("runCommandLabel", () => {
  it.each([
    ["/opt/scripts/type-login shop --code", "type-login shop"],
    ["npm run build", "npm run"],
    ["ls -la", "ls"],
    ["ls", "ls"],
    ["FOO=1 BAR='a b' sudo systemctl restart x", "systemctl restart"],
    ["sudo -u me whoami", "sudo"],
    ["cd ~/git/app && npm test", "npm test"],
    ["cd /tmp", "cd tmp"],
    ["# clean up first\n\nrm -rf /var/tmp/old", "rm"],
    ["cat /var/log/syslog", "cat syslog"],
    ["echo; ls", "echo"],
    ["ls | wc", "ls"],
    ['"/opt/my tool" run', "my"],
    ["#!/bin/bash", "bash"],
    ["python3 -m http.server", "python3"],
    [`./${"x".repeat(60)}`, `${"x".repeat(39)}…`],
  ])("names %j as %j", (command, label) => {
    expect(runCommandLabel(command)).toBe(label);
  });

  it("is one short line for any command", () => {
    assertProperty(
      property(
        nastyText.map(cleanRunCommand).filter((command) => command !== ""),
        (command) => {
          const label = runCommandLabel(command);
          expect(label).not.toBe("");
          expect(label).not.toMatch(/\n/);
          expect(Array.from(label).length).toBeLessThanOrEqual(40);
        },
      ),
    );
  });
});

describe("splitTodoRunResults", () => {
  it("reads back the owner's words and every result sent with them", () => {
    const message = appendTodoRunResults("fixed it, check again", [failed, clean, short]);
    expect(splitTodoRunResults(message)).toEqual({
      text: "fixed it, check again",
      runs: [failed, clean, short],
    });
  });

  it("reads back a message that is only results, as an older host sends one", () => {
    expect(splitTodoRunResults(appendTodoRunResults("", [clean]))).toEqual({
      text: "",
      runs: [clean],
    });
    expect(splitTodoRunResults("ran C41, exit 0")).toEqual({
      text: "",
      runs: [{ label: "C41", exitCode: 0, lines: [] }],
    });
  });

  it("leaves text that only looks like a result alone", () => {
    for (const message of [
      "please run C41",
      "ran C41, exit 0, last 2 lines:\n```text\nonly one\n```",
      "ran C41, exit 0\n\nand then something else",
      "first\nran C41, exit 0",
      "ran away, exit 0",
      "ran this command, exit 0:",
      "ran this command, exit 0:\n```bash\nls\n```\nand it was slow",
      "ran this command, exit 0:\n```sh\nls\n```",
      "ran this command, exit 0:\n````bash\nls\n````",
      "ran C41, exit 07",
    ]) {
      expect(splitTodoRunResults(message)).toEqual({ text: message, runs: [] });
    }
  });

  it("keeps the owner's own paragraphs that start with ran", () => {
    const message = appendTodoRunResults("ran it twice\n\nran C1, exit 0 by hand", [clean]);
    expect(splitTodoRunResults(message)).toEqual({
      text: "ran it twice\n\nran C1, exit 0 by hand",
      runs: [clean],
    });
  });
});
