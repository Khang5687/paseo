import type { AgentOwnerTodo, AgentOwnerTodoCommand } from "@getpaseo/protocol/messages";
import { waitingCommandTodos } from "@getpaseo/protocol/owner-todo-commands";
import type { TFunction } from "i18next";
import { commandRisk } from "@/code-run/command";
import { runnableCommands, type RunnableCommand } from "./todo-runs";

// What a command he is asked to run is for, for every place that offers one (docs/owner-todos.md,
// "What a command is for").

/**
 * What the agent said a command does. `unsaid`: it gave no words after `C19:`. `unknown`: the host
 * or the ask is older than titles, so nobody knows whether it did.
 */
export type CommandTitle =
  | { kind: "said"; text: string }
  | { kind: "unsaid" }
  | { kind: "unknown" };

export function commandTitle(command: AgentOwnerTodoCommand): CommandTitle {
  if (command.title === undefined) return { kind: "unknown" };
  return command.title === "" ? { kind: "unsaid" } : { kind: "said", text: command.title };
}

/** A command in one line of text: what it does, else its C-number. */
export function commandName(command: AgentOwnerTodoCommand): string {
  return command.title || command.label;
}

/** "install the updated broker +2 more": the first name, and how many wait after it. */
export function firstAndMore(t: TFunction, names: readonly string[]): string {
  if (names.length < 2) return names.join("");
  return `${names[0]} ${t("needsYou.todos.more", { total: names.length - 1 })}`;
}

/** One command of a to-do, in the order the item names them. */
export interface CommandStep {
  command: AgentOwnerTodoCommand;
  /** What Run starts; null when the block is not shell. */
  run: RunnableCommand | null;
  title: CommandTitle;
  /** It runs something as admin, so the terminal asks for his password. */
  needsPassword: boolean;
  /** A run of it ended with exit 0. */
  ran: boolean;
  /** The first step not yet run: the one with the strong button. */
  current: boolean;
}

export function commandSteps(
  commands: readonly AgentOwnerTodoCommand[] | undefined,
): CommandStep[] {
  let found = false;
  return (commands ?? []).map((command) => {
    const run = runnableCommands([command])[0] ?? null;
    const ran = command.ranAt !== undefined;
    const current = !found && !ran && run !== null;
    found ||= current;
    return {
      command,
      run,
      title: commandTitle(command),
      needsPassword: commandRisk(command.code) === "admin",
      ran,
      current,
    };
  });
}

/** The commands these to-dos still wait on, each C-number once, in list order. */
export function pendingCommands(
  todos: readonly AgentOwnerTodo[] | null | undefined,
): AgentOwnerTodoCommand[] {
  const byLabel = new Map<string, AgentOwnerTodoCommand>();
  for (const todo of waitingCommandTodos(todos)) {
    for (const command of todo.commands ?? []) {
      if (!command.ranAt && !byLabel.has(command.label)) byLabel.set(command.label, command);
    }
  }
  return [...byLabel.values()];
}
