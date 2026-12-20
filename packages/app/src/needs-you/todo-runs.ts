import type { AgentOwnerTodo, AgentOwnerTodoCommand } from "@getpaseo/protocol/messages";
import { shellFenceCommand } from "@/code-run/command";
import { parseFenceInfo, type FenceRunRequest } from "@/code-run/target";
import { hostSupportsFeature } from "@/runtime/host-features";
import { useSessionStore } from "@/stores/session-store";

export interface RunnableCommand {
  command: AgentOwnerTodoCommand;
  /** What the Run card starts, as the chat's Run button reads the same block. */
  shell: string;
  /** The block's `host=`/`cwd=`; none runs where the chat runs. */
  request: FenceRunRequest;
}

/** The commands Run can start: a shell block, as the chat's Run button needs. Inline ones are shell. */
export function runnableCommands(
  commands: readonly AgentOwnerTodoCommand[] | undefined,
): RunnableCommand[] {
  return (commands ?? []).flatMap((command) => {
    const info = parseFenceInfo(command.info || "bash", null);
    const shell = shellFenceCommand(info.language, command.code);
    return shell === null ? [] : [{ command, shell, request: info.request }];
  });
}

/**
 * The listed to-do and C-number whose command is the one that ran. The to-do row's Run and the
 * chat's own Run button on the same block start the same shell text, so both match. A command
 * edited in the Run card before it ran matches nothing.
 */
export function findTodoForRun(
  todos: readonly AgentOwnerTodo[] | undefined,
  ranCommand: string,
): { todo: AgentOwnerTodo; label: string } | null {
  for (const todo of todos ?? []) {
    const match = runnableCommands(todo.commands).find((entry) => entry.shell === ranCommand);
    if (match) return { todo, label: match.command.label };
  }
  return null;
}

/**
 * Tells the chat's host that a Run ended, when the command is one of the chat's to-dos (owner
 * decision Q533). Exit 0 ticks it off on every device; another code stays on its row. The host
 * sends the chat `ran C19, exit <n>` and ignores a second report of the same run.
 */
export function reportTodoRun(input: {
  /** The chat's host, which may not be the host the command ran on. */
  serverId: string;
  agentId: string;
  command: string;
  exitCode: number;
  runId: string;
}): void {
  const session = useSessionStore.getState().sessions[input.serverId];
  if (!session?.client || !hostSupportsFeature(session.serverInfo, "ownerTodoCommands")) return;
  const match = findTodoForRun(session.agents.get(input.agentId)?.ownerTodos, input.command);
  if (!match) return;
  session.client
    .reportAgentTodoRun({
      agentId: input.agentId,
      todoId: match.todo.id,
      label: match.label,
      exitCode: input.exitCode,
      runId: input.runId,
    })
    .catch((error) => console.error("Unable to report to-do run", error));
}
