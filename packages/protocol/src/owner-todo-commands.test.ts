import { describe, expect, it } from "vitest";
import { formatTodoRunMessage, parseTodoRunMessage } from "./owner-todo-commands.js";

describe("parseTodoRunMessage", () => {
  it("reads back a message with output and a log", () => {
    const message = {
      label: "C41",
      exitCode: 1,
      lines: ["a ``` b", "", "last"],
      log: { host: "omen", path: "/home/k/.paseo/command-runs/C41-x.log" },
    };
    expect(parseTodoRunMessage(formatTodoRunMessage(message))).toEqual(message);
  });

  it("reads back a message without a log", () => {
    const message = { label: "C2", exitCode: 0, lines: ["done"] };
    expect(parseTodoRunMessage(formatTodoRunMessage(message))).toEqual(message);
  });

  it("leaves the short line and other text alone", () => {
    expect(parseTodoRunMessage("ran C41, exit 0")).toBeNull();
    expect(
      parseTodoRunMessage("ran C41, exit 0, last 2 lines:\n```text\nonly one\n```"),
    ).toBeNull();
    expect(parseTodoRunMessage("please run C41")).toBeNull();
  });
});
