import { array, assert as assertProperty, property, subarray } from "fast-check";
import { describe, expect, it } from "vitest";
import type { AgentOwnerTodo } from "@getpaseo/protocol/messages";
import type { NeedsYouChat, OwnerTodoRow } from "@/needs-you/model";
import {
  bigCommandTodos,
  buildBoardTodos,
  commandPreview,
  shownTodoRun,
  type BoardTodoRun,
} from "./todos";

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

describe("shownTodoRun", () => {
  const rows = ["one", "two", "three"].map((id) =>
    row({ id, commands: [{ label: "C1", code: `echo ${id}`, info: "bash" }] }),
  );
  const opened = { key: rows[0].key, label: "C1" };

  it("rule: a run he opened on the board stays there until he closes it, ticked off or not", () => {
    assertProperty(
      property(array(subarray(rows), { maxLength: 6 }), (updates) => {
        let shown: BoardTodoRun | null = null;
        for (const listed of [rows, ...updates]) {
          shown = shownTodoRun(opened, buildBoardTodos(listed, allHosts), shown);
          expect(shown?.todo.row.key).toBe(opened.key);
          expect(shown?.todo.steps[0]?.run?.shell).toBe("echo one");
        }
      }),
    );
  });

  it("shows nothing for a to-do it never showed, and never another one's run", () => {
    const [one, two] = buildBoardTodos(rows, allHosts);
    expect(shownTodoRun(opened, [two], null)).toBeNull();
    expect(
      shownTodoRun({ key: two.row.key, label: "C1" }, [], { todo: one, label: "C1" }),
    ).toBeNull();
  });

  it("keeps the same run while its row does not change, and follows it when it does", () => {
    const todos = buildBoardTodos(rows, allHosts);
    const shown = shownTodoRun(opened, todos, null);
    expect(shownTodoRun(opened, todos, shown)).toBe(shown);
    const [fresh] = buildBoardTodos(rows, allHosts);
    expect(shownTodoRun(opened, [fresh], shown)?.todo).toBe(fresh);
  });
});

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
    expect(todos[0]?.steps.map((step) => [step.command.label, step.run?.shell])).toEqual([
      ["C1", "echo one"],
    ]);
  });

  it("puts old ones last, even one with a command", () => {
    const todos = buildBoardTodos(
      [
        row({ id: "old", old: true, commands: [{ label: "C1", code: "ls", info: "bash" }] }),
        row({ id: "plain" }),
        row({ id: "cmd", commands: [{ label: "C2", code: "ls", info: "bash" }] }),
      ],
      allHosts,
    );
    expect(todos.map((todo) => todo.row.todo.id)).toEqual(["cmd", "plain", "old"]);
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
    expect(todo?.steps).toHaveLength(1);
  });

  it("has no Run keys for a host that cannot take run reports", () => {
    const [todo] = buildBoardTodos(
      [row({ id: "old", commands: [{ label: "C3", code: "ls", info: "bash" }] }, "old-host")],
      (serverId) => serverId !== "old-host",
    );
    expect(todo?.steps).toEqual([]);
    expect(todo?.failed).toBeNull();
  });

  it("lists a command Run cannot start, such as a non-shell block, behind those it can", () => {
    const todos = buildBoardTodos(
      [
        row({ id: "py", commands: [{ label: "C4", code: "print(1)", info: "python" }] }),
        row({ id: "sh", commands: [{ label: "C5", code: "ls", info: "bash" }] }),
      ],
      allHosts,
    );
    expect(todos.map((todo) => todo.row.todo.id)).toEqual(["sh", "py"]);
    expect(todos[1]?.steps[0]?.run).toBeNull();
  });
});

describe("bigCommandTodos", () => {
  /** A to-do of the focused chat. */
  function mine(todo: Partial<AgentOwnerTodo> & { id: string }): OwnerTodoRow {
    return { ...row(todo), workspaceId: "ws-chat" };
  }
  const todosOf = (...rows: OwnerTodoRow[]) =>
    buildBoardTodos([...rows, row({ id: "elsewhere", commands: [C9] })], allHosts);
  const C4 = { label: "C4", code: "agent-broker token new", info: "bash", title: "make the token" };
  const C5 = {
    label: "C5",
    code: "sudo systemctl restart link",
    info: "bash",
    title: "restart it",
  };
  const C6 = { label: "C6", code: "curl -s localhost", info: "bash", title: "" };
  const C9 = { label: "C9", code: "ls", info: "bash" };
  const ranAt = "2026-01-01T00:01:00.000Z";

  function chat(overrides: Partial<NeedsYouChat> = {}): NeedsYouChat {
    return {
      key: "host-a:ws-chat",
      serverId: "host-a",
      workspaceId: "ws-chat",
      projectId: "paseo",
      projectName: "paseo",
      title: "Chat",
      waitingSince: 0,
      questionGroups: [],
      permissions: [],
      waitingCommands: ["C4", "C5", "C6"],
      ...overrides,
    };
  }
  const shown = (todos: ReturnType<typeof todosOf>, overrides?: Partial<NeedsYouChat>) =>
    bigCommandTodos(chat(overrides), todos).map((big) => [big.todo.row.todo.id, big.lit]);

  it("groups the commands by their to-do and lights only the first step", () => {
    const todos = todosOf(
      mine({ id: "token", commands: [C4, C5] }),
      mine({ id: "check", commands: [C6] }),
    );
    expect(shown(todos)).toEqual([
      ["token", "C4"],
      ["check", null],
    ]);
  });

  it("moves the lit key past what ran, also into the next to-do, and leaves a failed step lit", () => {
    const ran = todosOf(
      mine({ id: "token", commands: [{ ...C4, ranAt }, C5] }),
      mine({ id: "check", commands: [C6] }),
    );
    expect(shown(ran)).toEqual([
      ["token", "C5"],
      ["check", null],
    ]);
    const allRan = todosOf(
      mine({ id: "token", commands: [{ ...C4, ranAt }] }),
      mine({ id: "check", commands: [C6] }),
    );
    expect(shown(allRan)).toEqual([
      ["token", null],
      ["check", "C6"],
    ]);
    const failed = todosOf(
      mine({
        id: "token",
        commands: [C4, C5],
        lastRun: { label: "C4", exitCode: 1, runId: "run-1", at: ranAt },
      }),
    );
    expect(shown(failed)).toEqual([["token", "C4"]]);
  });

  it("keeps old ones, plain ones and other chats' ones off the card", () => {
    const todos = todosOf(
      mine({ id: "old", old: true, commands: [C4] }),
      mine({ id: "plain" }),
      mine({ id: "now", commands: [C5] }),
    );
    expect(shown(todos)).toEqual([["now", "C5"]]);
  });

  it("shows nothing big while the chat also asks a question or a permission, or waits on no command", () => {
    const todos = todosOf(mine({ id: "token", commands: [C4] }));
    const question = {
      id: "Q1",
      label: "Q1",
      title: "Which?",
      body: "",
      pick: null,
      askedAt: "2026-01-01",
    };
    expect(
      shown(todos, { questionGroups: [{ agentId: "agent-token", questions: [question] }] }),
    ).toEqual([]);
    expect(
      shown(todos, { permissions: [{ key: "p" } as NeedsYouChat["permissions"][number]] }),
    ).toEqual([]);
    expect(shown(todos, { waitingCommands: [] })).toEqual([]);
  });
});

describe("commandPreview", () => {
  it("shows the first line that is not blank", () => {
    expect(commandPreview("\n  \nnpm run build\nnpm test")).toBe("npm run build");
  });
});
