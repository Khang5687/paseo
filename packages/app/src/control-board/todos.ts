import type { NeedsYouChat, OwnerTodoRow } from "@/needs-you/model";
import { commandSteps, type CommandStep } from "@/needs-you/command-steps";

// The board's To do block (docs/control-board.md, docs/owner-todos.md): the owner's to-dos from
// every chat, the ones with a command first. Run keys show only where the chat's host takes run
// reports (`features.ownerTodoCommands`), so a clean run can tick the row off.

export interface BoardTodo {
  row: OwnerTodoRow;
  /** The commands it names, in order; empty when its host cannot take run reports. */
  steps: CommandStep[];
  /** The last run that did not end with exit 0, as "C35 ran, exit 1" shows it. */
  failed: { label: string; exitCode: number } | null;
}

/** Run can start something in it. */
function hasRun(todo: BoardTodo): boolean {
  return todo.steps.some((step) => step.run !== null);
}

export function buildBoardTodos(
  rows: readonly OwnerTodoRow[],
  hostRunsCommands: (serverId: string) => boolean,
): BoardTodo[] {
  const todos = rows.map((row) => ({
    row,
    steps: hostRunsCommands(row.serverId) ? commandSteps(row.todo.commands) : [],
    failed: row.todo.lastRun
      ? { label: row.todo.lastRun.label, exitCode: row.todo.lastRun.exitCode }
      : null,
  }));
  // Stable: each group keeps the order the rows came in, the one listed longest ago first. Old ones
  // go last, commands or not, so an old command is never the first thing on the board.
  const current = todos.filter((todo) => !todo.row.todo.old);
  return [
    ...current.filter(hasRun),
    ...current.filter((todo) => !hasRun(todo)),
    ...todos.filter((todo) => todo.row.todo.old),
  ];
}

/** One command of a to-do whose Run card takes the big area. */
export interface BoardTodoRun {
  todo: BoardTodo;
  label: string;
}

/**
 * The run the big area shows, following the live row. A clean run ticks its to-do off, which takes
 * the row off the board; the run then stays as it was last shown, so he can read what it printed.
 */
export function shownTodoRun(
  /** The to-do he opened. */
  opened: { key: string; label: string },
  todos: readonly BoardTodo[],
  last: BoardTodoRun | null,
): BoardTodoRun | null {
  const { key, label } = opened;
  const shown = last?.todo.row.key === key && last.label === label ? last : null;
  const todo = todos.find(
    (entry) =>
      entry.row.key === key && entry.steps.some((step) => step.run && step.command.label === label),
  );
  return !todo || todo === shown?.todo ? shown : { todo, label };
}

/** A to-do the big area shows with its steps. */
export interface BigTodo {
  todo: BoardTodo;
  /** The C-number of the one step with the lit key; null when that is in another to-do. */
  lit: string | null;
}

/**
 * The to-dos a focused chat shows big: only when the chat waits on a command and nothing else (no
 * card, no permission box), and only those this board can run. One key in all of them is lit: that
 * of the first step not run yet.
 */
export function bigCommandTodos(chat: NeedsYouChat, todos: readonly BoardTodo[]): BigTodo[] {
  if (chat.waitingCommands.length === 0 || chat.permissions.length > 0) return [];
  if (chat.questionGroups.some((group) => group.questions.length > 0)) return [];
  let found = false;
  return todos
    .filter(
      (todo) =>
        !todo.row.todo.old &&
        todo.row.serverId === chat.serverId &&
        todo.row.workspaceId === chat.workspaceId &&
        hasRun(todo),
    )
    .map((todo) => {
      const next = found ? undefined : todo.steps.find((step) => step.current);
      found ||= next !== undefined;
      return { todo, lit: next?.command.label ?? null };
    });
}

/** The first line of a command, for the row's mono line. */
export function commandPreview(code: string): string {
  return code.split("\n").find((line) => line.trim().length > 0) ?? "";
}
