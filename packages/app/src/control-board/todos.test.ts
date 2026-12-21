import { describe, expect, it } from "vitest";
import type { AgentOwnerTodo } from "@getpaseo/protocol/messages";
import type { OwnerTodoRow } from "@/needs-you/model";
import { buildBoardTodos, commandPreview } from "./todos";

function row(todo: Partial<AgentOwnerTodo> & { id: string }, serverId = "host-a"): OwnerTodoRow {
  return {
    key: `${serverId}:agent-${todo.id}:${todo.id}`,
    serverId,
    workspaceId: `ws-${todo.id}`,
    agentId: `agent-${todo.id}`,
    projectName: "paseo",
    title: "Chat",
    cwd: "/repo",
    todo: { text: `Do ${todo.id}`, listedAt: "2026-01-01T00:00:00.000Z", ...todo },
  };
}

const allHosts = () => true;

describe("buildBoardTodos", () => {
  it("puts the to-dos with a command first, each group in listed order", () => {
    const todos = buildBoardTodos(
      [
        row({ id: "plain-1" }),
        row({ id: "cmd-1", commands: [{ label: "C1", code: "echo one", info: "bash" }] }),
        row({ id: "plain-2" }),
        row({ id: "cmd-2", commands: [{ label: "C2", code: "echo two", info: "bash" }] }),
      ],
      allHosts,
    );
    expect(todos.map((todo) => todo.row.todo.id)).toEqual(["cmd-1", "cmd-2", "plain-1", "plain-2"]);
    expect(todos[0]?.commands.map((entry) => [entry.command.label, entry.shell])).toEqual([
      ["C1", "echo one"],
    ]);
  });

  it("shows a failed run from lastRun", () => {
    const [todo] = buildBoardTodos(
      [
        row({
          id: "failed",
          commands: [{ label: "C35", code: "exit 1", info: "bash" }],
          lastRun: { label: "C35", exitCode: 1, runId: "run-1", at: "2026-01-01T00:01:00.000Z" },
        }),
      ],
      allHosts,
    );
    expect(todo?.failed).toEqual({ label: "C35", exitCode: 1 });
    expect(todo?.commands).toHaveLength(1);
  });

  it("has no Run keys for a host that cannot take run reports", () => {
    const [todo] = buildBoardTodos(
      [row({ id: "old", commands: [{ label: "C3", code: "ls", info: "bash" }] }, "old-host")],
      (serverId) => serverId !== "old-host",
    );
    expect(todo?.commands).toEqual([]);
    expect(todo?.failed).toBeNull();
  });

  it("leaves out a command Run cannot start, such as a non-shell block", () => {
    const [todo] = buildBoardTodos(
      [row({ id: "py", commands: [{ label: "C4", code: "print(1)", info: "python" }] })],
      allHosts,
    );
    expect(todo?.commands).toEqual([]);
  });
});

describe("commandPreview", () => {
  it("shows the first line that is not blank", () => {
    expect(commandPreview("\n  \nnpm run build\nnpm test")).toBe("npm run build");
  });
});
