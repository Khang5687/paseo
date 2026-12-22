import type { AgentOwnerTodo, AgentOwnerTodoCommand } from "@getpaseo/protocol/messages";
import { TODO_RUN_TAIL_LINES } from "@getpaseo/protocol/owner-todo-commands";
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
 * decisions Q533, Q585, Q606). Exit 0 ticks it off on every device; another code stays on its row.
 * The host keeps `ran C19, exit <n>` with the end of the output as a chip in the chat's composer
 * for the owner's next message, and ignores a second report of the same run. The full output goes
 * to a `.log` file on the host the command ran on, first.
 */
export function reportTodoRun(input: {
  /** The chat's host, which may not be the host the command ran on. */
  serverId: string;
  agentId: string;
  command: string;
  exitCode: number;
  runId: string;
  /** Where the command ran and the output the Run card last read (`runId` marks its lines). */
  run: { serverId: string; terminalId: string; lines: readonly string[] };
}): void {
  const session = useSessionStore.getState().sessions[input.serverId];
  const client = session?.client;
  if (!client || !hostSupportsFeature(session.serverInfo, "ownerTodoCommands")) return;
  const match = findTodoForRun(session.agents.get(input.agentId)?.ownerTodos, input.command);
  if (!match) return;
  void saveRunLog(input.run, match.label, input.runId)
    .then((log) =>
      client.reportAgentTodoRun({
        agentId: input.agentId,
        todoId: match.todo.id,
        label: match.label,
        exitCode: input.exitCode,
        runId: input.runId,
        output: {
          lines: input.run.lines.slice(-TODO_RUN_TAIL_LINES),
          ...(log ? { log } : {}),
        },
      }),
    )
    .catch((error) => console.error("Unable to report to-do run", error));
}

/** The full log's place, or null when the run's host cannot save one; the tail still goes. */
async function saveRunLog(
  run: { serverId: string; terminalId: string },
  label: string,
  nonce: string,
): Promise<{ path: string; host: string } | null> {
  const session = useSessionStore.getState().sessions[run.serverId];
  if (!session?.client || !hostSupportsFeature(session.serverInfo, "commandRunLogs")) return null;
  try {
    return await session.client.saveTerminalRunLog({
      terminalId: run.terminalId,
      nonce,
      name: label,
    });
  } catch (error) {
    console.error("Unable to save run log", error);
    return null;
  }
}
