import type { NeedsYouChat, OwnerTodoRow } from "@/needs-you/model";
import { runnableCommands, type RunnableCommand } from "@/needs-you/todo-runs";

// The board's To do block (docs/control-board.md, docs/owner-todos.md): the owner's to-dos from
// every chat, the ones with a command first. Run keys show only where the chat's host takes run
// reports (`features.ownerTodoCommands`), so a clean run can tick the row off.

export interface BoardTodo {
  row: OwnerTodoRow;
  /** What Run can start; empty when the item names none or its host cannot take run reports. */
  commands: RunnableCommand[];
  /** The last run that did not end with exit 0, as "C35 ran, exit 1" shows it. */
  failed: { label: string; exitCode: number } | null;
}

export function buildBoardTodos(
  rows: readonly OwnerTodoRow[],
  hostRunsCommands: (serverId: string) => boolean,
): BoardTodo[] {
  const todos = rows.map((row) => ({
    row,
    commands: hostRunsCommands(row.serverId) ? runnableCommands(row.todo.commands) : [],
    failed: row.todo.lastRun
      ? { label: row.todo.lastRun.label, exitCode: row.todo.lastRun.exitCode }
      : null,
  }));
  // Stable: each group keeps the order the rows came in, the one listed longest ago first. Old ones
  // go last, commands or not, so an old command is never the first thing on the board.
  const current = todos.filter((todo) => !todo.row.todo.old);
  return [
    ...current.filter((todo) => todo.commands.length > 0),
    ...current.filter((todo) => todo.commands.length === 0),
    ...todos.filter((todo) => todo.row.todo.old),
  ];
}

/** A command the big area offers as one big Run key. */
export interface BigRun {
  todo: BoardTodo;
  label: string;
  /** Its last run failed: the key reads Run again. */
  failed: boolean;
}

/**
 * The Run keys a focused chat shows big: only when the chat waits on a command and nothing else
 * (no card, no permission box), and only for commands this board can run.
 */
export function bigRunCommands(chat: NeedsYouChat, todos: readonly BoardTodo[]): BigRun[] {
  if (chat.waitingCommands.length === 0 || chat.permissions.length > 0) return [];
  if (chat.questionGroups.some((group) => group.questions.length > 0)) return [];
  return todos
    .filter(
      (todo) =>
        !todo.row.todo.old &&
        todo.row.serverId === chat.serverId &&
        todo.row.workspaceId === chat.workspaceId,
    )
    .flatMap((todo) =>
      todo.commands.map((entry) => ({
        todo,
        label: entry.command.label,
        failed: todo.failed?.label === entry.command.label,
      })),
    );
}

/** The first line of a command, for the row's mono line. */
export function commandPreview(code: string): string {
  return code.split("\n").find((line) => line.trim().length > 0) ?? "";
}
