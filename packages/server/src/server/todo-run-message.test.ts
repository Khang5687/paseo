import { describe, expect, it } from "vitest";
import type { AgentTodoRanRequest } from "@getpaseo/protocol/messages";
import { splitTodoRunResults } from "@getpaseo/protocol/owner-todo-commands";
import {
  commandRunResult,
  promptWithRunResults,
  todoRunResult,
  withRunResults,
} from "./todo-run-message.js";

const AT = "2026-12-22T00:00:00.000Z";

/** What the chat gets for one run carried by a message with no words of its own. */
function runText(request: Pick<AgentTodoRanRequest, "label" | "exitCode" | "output">): string {
  return withRunResults("", [todoRunResult({ ...request, runId: "paseo-run-ab" }, AT)]);
}

describe("todoRunResult", () => {
  it("keeps the short line when the report has no output", () => {
    expect(runText({ label: "c41", exitCode: 0 })).toBe("ran C41, exit 0");
  });

  it("adds the last 30 lines, without colour codes, and the full log's place", () => {
    const lines = Array.from(
      { length: 45 },
      (_, index) => `\u001b[32mline ${index + 1}\u001b[0m\r`,
    );
    const text = runText({
      label: "C41",
      exitCode: 2,
      output: {
        lines,
        log: { path: "/home/k/.paseo/command-runs/C41-paseo-run-ab.log", host: "omen" },
      },
    });
    const expectedTail = Array.from({ length: 30 }, (_, index) => `line ${index + 16}`).join("\n");
    expect(text).toBe(
      [
        "ran C41, exit 2, last 30 lines:",
        "```text",
        expectedTail,
        "```",
        "full log on omen: /home/k/.paseo/command-runs/C41-paseo-run-ab.log",
      ].join("\n"),
    );
    expect(text).not.toContain("\u001b");
  });

  it("caps the output at 4 KB and keeps its end", () => {
    const lines = Array.from(
      { length: 30 },
      (_, index) => `${String(index).padStart(2, "0")}${"x".repeat(298)}`,
    );
    const text = runText({ label: "C7", exitCode: 1, output: { lines } });
    const body = text.split("\n").slice(2, -1);
    expect(body.join("\n").length).toBeLessThanOrEqual(4096);
    expect(body.at(-1)).toBe(lines.at(-1));
    expect(body).toHaveLength(13);
    expect(text.startsWith("ran C7, exit 1, last 13 lines:\n")).toBe(true);
  });

  it("cuts a single line longer than 4 KB from its front", () => {
    const line = `start${"y".repeat(5000)}end`;
    const text = runText({ label: "C7", exitCode: 0, output: { lines: [line] } });
    const body = text.split("\n")[2];
    expect(body).toHaveLength(4096);
    expect(body.endsWith("end")).toBe(true);
  });

  it("keeps the short line and the log when the run printed nothing", () => {
    expect(
      runText({
        label: "C3",
        exitCode: 0,
        output: { lines: ["", "  "], log: { path: "/tmp/C3.log", host: "mac" } },
      }),
    ).toBe("ran C3, exit 0\nfull log on mac: /tmp/C3.log");
  });
});

describe("commandRunResult", () => {
  const command = { text: "/opt/type-login shop --code", cNumber: null };

  it("names a command without a C-number by its program and cleans its output", () => {
    const result = commandRunResult(
      { runId: "r", exitCode: 1, lines: ["\u001b[31mno login\u001b[0m\r", ""] },
      command,
      AT,
    );
    expect(result).toEqual({
      id: "r",
      label: "type-login shop",
      command: "/opt/type-login shop --code",
      exitCode: 1,
      lines: ["no login"],
      at: AT,
    });
  });

  it("goes by the C-number alone when the chat gave the command one", () => {
    const result = commandRunResult(
      { runId: "r", exitCode: 0, lines: [] },
      { ...command, cNumber: "C7" },
      AT,
    );
    expect(result).toEqual({ id: "r", label: "C7", exitCode: 0, lines: [], at: AT });
  });

  it("tells the agent a stopped run was stopped, not that it failed", () => {
    const result = commandRunResult({ runId: "r", lines: [] }, command, AT);
    expect(result.stopped).toBe(true);
    const text = withRunResults("", [result]);
    expect(text).toContain("ran this command, stopped:");
    expect(text).not.toContain("exit");
    expect(splitTodoRunResults(text).runs[0]?.exitCode).toBeNull();
  });
});

describe("withRunResults", () => {
  const ok = todoRunResult(
    { label: "C41", exitCode: 0, runId: "a", output: { lines: ["freed 1.6 GB"] } },
    AT,
  );
  const failed = todoRunResult(
    {
      label: "C42",
      exitCode: 1,
      runId: "b",
      output: { lines: ["FAIL x.test.ts"], log: { path: "/tmp/C42.log", host: "omen" } },
    },
    AT,
  );

  it("puts every result under the owner's words, and the app reads them back", () => {
    const text = withRunResults("C42 failed, can you fix it?", [ok, failed]);
    expect(splitTodoRunResults(text)).toEqual({
      text: "C42 failed, can you fix it?",
      runs: [
        { label: "C41", exitCode: 0, lines: ["freed 1.6 GB"] },
        {
          label: "C42",
          exitCode: 1,
          lines: ["FAIL x.test.ts"],
          log: { path: "/tmp/C42.log", host: "omen" },
        },
      ],
    });
  });

  it("adds the same text to the owner's words in a prompt with images", () => {
    const note = { type: "text", mimeType: "text/plain", text: "[Image #1]: /tmp/x.png" } as const;
    const image = { type: "image", data: "x", mimeType: "image/png" } as const;
    const words = { type: "text", text: "[Image #1]", placeholders: ["[Image #1]"] } as const;
    expect(
      promptWithRunResults([{ ...words, placeholders: ["[Image #1]"] }, note, image], [ok]),
    ).toEqual([{ ...words, text: withRunResults("[Image #1]", [ok]) }, note, image]);
    // A picture sent without a word: the results are the only text.
    expect(promptWithRunResults([note, image], [ok])).toEqual([
      note,
      image,
      { type: "text", text: withRunResults("", [ok]) },
    ]);
  });
});
