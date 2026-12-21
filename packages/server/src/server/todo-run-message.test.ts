import { describe, expect, it } from "vitest";
import { todoRunMessageText } from "./todo-run-message.js";

describe("todoRunMessageText", () => {
  it("keeps today's short line when the report has no output", () => {
    expect(todoRunMessageText({ label: "c41", exitCode: 0 })).toBe("ran C41, exit 0");
  });

  it("adds the last 30 lines, without colour codes, and the full log's place", () => {
    const lines = Array.from(
      { length: 45 },
      (_, index) => `\u001b[32mline ${index + 1}\u001b[0m\r`,
    );
    const text = todoRunMessageText({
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
    const text = todoRunMessageText({ label: "C7", exitCode: 1, output: { lines } });
    const body = text.split("\n").slice(2, -1);
    expect(body.join("\n").length).toBeLessThanOrEqual(4096);
    expect(body.at(-1)).toBe(lines.at(-1));
    expect(body).toHaveLength(13);
    expect(text.startsWith("ran C7, exit 1, last 13 lines:\n")).toBe(true);
  });

  it("cuts a single line longer than 4 KB from its front", () => {
    const line = `start${"y".repeat(5000)}end`;
    const text = todoRunMessageText({ label: "C7", exitCode: 0, output: { lines: [line] } });
    const body = text.split("\n")[2];
    expect(body).toHaveLength(4096);
    expect(body.endsWith("end")).toBe(true);
  });

  it("sends the short line and the log when the run printed nothing", () => {
    expect(
      todoRunMessageText({
        label: "C3",
        exitCode: 0,
        output: { lines: ["", "  "], log: { path: "/tmp/C3.log", host: "mac" } },
      }),
    ).toBe("ran C3, exit 0\nfull log on mac: /tmp/C3.log");
  });
});
