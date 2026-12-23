import type { AgentOwnerTodo, AgentOwnerTodoCommand } from "@getpaseo/protocol/messages";
import { describe, expect, test } from "vitest";
import { commandName, commandSteps, pendingCommands } from "./command-steps";

const command = (
  label: string,
  code: string,
  extra: Partial<AgentOwnerTodoCommand> = {},
): AgentOwnerTodoCommand => ({ label, code, info: "bash", ...extra });

const todo = (id: string, commands?: AgentOwnerTodoCommand[]): AgentOwnerTodo => ({
  id,
  text: id,
  listedAt: "2026-01-01T00:00:00Z",
  ...(commands ? { commands } : {}),
});

const RAN = "2026-01-01T00:05:00Z";

describe("commandSteps", () => {
  test("only the first step he has not run is the current one", () => {
    const steps = commandSteps([
      command("C4", "echo a", { ranAt: RAN }),
      command("C5", "echo b"),
      command("C6", "echo c"),
    ]);
    expect(steps.map((step) => [step.ran, step.current])).toEqual([
      [true, false],
      [false, true],
      [false, false],
    ]);
  });

  test("a block Run cannot start is never the current step", () => {
    const steps = commandSteps([command("C4", "x = 1", { info: "python" }), command("C5", "ls")]);
    expect(steps.map((step) => [step.run !== null, step.current])).toEqual([
      [false, false],
      [true, true],
    ]);
  });

  test("tells an agent that did not say from a host or ask older than titles", () => {
    const kinds = commandSteps([
      command("C4", "ls", { title: "lists the files" }),
      command("C5", "ls", { title: "" }),
      command("C6", "ls"),
    ]).map((step) => step.title.kind);
    expect(kinds).toEqual(["said", "unsaid", "unknown"]);
  });

  test("needs his password when a command word is sudo", () => {
    const needs = (code: string) => commandSteps([command("C4", code)])[0].needsPassword;
    expect(needs("sudo ./install.sh")).toBe(true);
    expect(needs("cd /tmp && LANG=C sudo ./install.sh")).toBe(true);
    expect(needs("echo sudo ./install.sh")).toBe(false);
    expect(needs("./sudo-notes.sh")).toBe(false);
  });
});

describe("pendingCommands", () => {
  test("lists each C-number once, in order, without the steps he ran", () => {
    const pending = pendingCommands([
      todo("pay"),
      todo("both", [command("C4", "echo a", { ranAt: RAN }), command("C5", "echo b")]),
      todo("again", [command("C5", "echo b"), command("C6", "echo c", { title: "says c" })]),
    ]);
    expect(pending.map((entry) => entry.label)).toEqual(["C5", "C6"]);
    expect(pending.map(commandName)).toEqual(["C5", "says c"]);
  });
});
