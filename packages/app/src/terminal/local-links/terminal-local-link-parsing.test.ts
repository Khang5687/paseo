import { assert as assertProperty, array, constantFrom, property, tuple } from "fast-check";
import { describe, expect, it } from "vitest";
import { detectTerminalLocalLinks } from "./terminal-local-link-parsing";

const names = constantFrom("git", "paseo", "my-app", "src", "log", "v2.1");
const prompts = tuple(
  constantFrom("k@omen", "root@box", "ken@mac.local"),
  constantFrom("~", "/tmp", "/var", "~/git"),
  array(names, { maxLength: 3 }),
  constantFrom("$", "#", "%"),
).map(([login, start, folders, sign]) => `${login}:${[start, ...folders].join("/")}${sign} `);

it("rule: the folder in a shell prompt is no link, and a file typed after it is one", () => {
  assertProperty(
    property(prompts, constantFrom("", "cat ", "git add "), names, (prompt, command, folder) => {
      expect(detectTerminalLocalLinks(`${prompt}${command}`)).toEqual([]);
      const file = `${folder}/main.ts`;
      const links = detectTerminalLocalLinks(`${prompt}${command}${file}`);
      expect(links.map((link) => link.path.text)).toEqual([file]);
    }),
  );
});

describe("detectTerminalLocalLinks", () => {
  it("detects VS Code-style filename and line suffixes", () => {
    expect(detectTerminalLocalLinks("file.ts:42")).toMatchObject([
      {
        path: { index: 0, text: "file.ts" },
        suffix: { row: 42, col: undefined, rowEnd: undefined },
      },
    ]);
  });

  it("detects line and column suffixes", () => {
    expect(detectTerminalLocalLinks("src/file.ts:42:7")).toMatchObject([
      {
        path: { index: 0, text: "src/file.ts" },
        suffix: { row: 42, col: 7, rowEnd: undefined },
      },
    ]);
  });

  it("detects quoted Python traceback paths", () => {
    expect(detectTerminalLocalLinks('  File "pkg/file.py", line 12')).toMatchObject([
      {
        path: { index: 8, text: "pkg/file.py" },
        suffix: { row: 12 },
      },
    ]);
  });

  it("detects paths without suffixes", () => {
    expect(detectTerminalLocalLinks("changed packages/app/src/file.ts")).toMatchObject([
      {
        path: { index: 8, text: "packages/app/src/file.ts" },
        suffix: undefined,
      },
    ]);
  });

  it.each(["k@omen:/tmp/agent/v/repo$ ", "k@omen:~/git/paseo$", "root@box:/var/log# "])(
    "does not link the folder in a shell prompt: %s",
    (line) => {
      expect(detectTerminalLocalLinks(line)).toEqual([]);
    },
  );

  it("still links a file named after the prompt", () => {
    expect(detectTerminalLocalLinks("k@omen:~/repo$ cat src/main.ts")).toMatchObject([
      { path: { text: "src/main.ts" } },
    ]);
  });
});
