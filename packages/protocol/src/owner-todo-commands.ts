/**
 * A to-do from the end of an agent's reply that names a C-number command (`run C19`) has a Run
 * button. Each one waits on the owner like an open question: it puts the chat in `needs_input`
 * and adds to the purple count (`features.ownerTodoCommands`). A to-do with no command stays
 * quiet. A Run that ends with exit 0 ticks it off.
 */
export function waitingCommandTodos<T extends { commands?: readonly unknown[] }>(
  todos: readonly T[] | null | undefined,
): T[] {
  return (todos ?? []).filter((todo) => (todo.commands?.length ?? 0) > 0);
}

/** How many of a chat's to-dos wait on the owner: the host's `needs_input` input. */
export function countWaitingCommandTodos(
  todos: readonly { commands?: readonly unknown[] }[] | null | undefined,
): number {
  return waitingCommandTodos(todos).length;
}
