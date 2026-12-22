import { describe, expect, it } from "vitest";
import { appendTodoRunResults, splitTodoRunResults } from "./owner-todo-commands.js";

const failed = {
  label: "C41",
  exitCode: 1,
  lines: ["a ``` b", "", "ran C9, exit 0", "last"],
  log: { host: "omen", path: "/home/k/.paseo/command-runs/C41-x.log" },
};
const clean = { label: "C2", exitCode: 0, lines: ["done"] };
const short = { label: "C3", exitCode: 0, lines: [] };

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
