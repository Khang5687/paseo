import { describe, expect, test } from "vitest";
import type { AgentOwnerTodo } from "@getpaseo/protocol/messages";
import { shellFenceCommand } from "@/code-run/command";
import { findTodoForRun, runnableCommands } from "./todo-runs";

const PAY: AgentOwnerTodo = { id: "t-pay", text: "pay", listedAt: "2026-01-01T00:00:00Z" };
const RUN: AgentOwnerTodo = {
  id: "t-run",
  text: "run C35 and C36",
  commands: [
    { label: "C35", code: "\nrm -rf ~/tmp/old\n", info: "bash host=srv_mac" },
    { label: "C36", code: "systemctl --user restart bridge", info: "" },
  ],
  listedAt: "2026-01-01T00:00:00Z",
};

describe("findTodoForRun", () => {
  test("matches a run from the to-do row and from the chat's own Run on the same block", () => {
    const fromRow = runnableCommands(RUN.commands)[0]?.shell ?? "";
    // The chat's Run button reads the same fence through the markdown renderer.
    const fromChat = shellFenceCommand("bash", "rm -rf ~/tmp/old\n") ?? "";
    expect(findTodoForRun([PAY, RUN], fromRow)).toEqual({ todo: RUN, label: "C35" });
    expect(findTodoForRun([PAY, RUN], fromChat)).toEqual({ todo: RUN, label: "C35" });
    expect(findTodoForRun([PAY, RUN], "systemctl --user restart bridge")).toEqual({
      todo: RUN,
      label: "C36",
    });
  });

  test("a command edited in the Run card, or no to-dos, matches nothing", () => {
    expect(findTodoForRun([PAY, RUN], "rm -rf ~/tmp/old --verbose")).toBeNull();
    expect(findTodoForRun(undefined, "rm -rf ~/tmp/old")).toBeNull();
  });
});
