import type { AgentOwnerTodo, AgentOwnerTodoCommand } from "@getpaseo/protocol/messages";
import { TODO_RUN_TAIL_LINES } from "@getpaseo/protocol/owner-todo-commands";
import { shellFenceCommand } from "@/code-run/command";
import { saveRunLog } from "@/code-run/run-log";
import { parseFenceInfo, type FenceRunRequest } from "@/code-run/target";
import { hostSupportsFeature } from "@/runtime/host-features";
import { useSessionStore } from "@/stores/session-store";

export interface RunnableCommand {
  command: AgentOwnerTodoCommand;
  /** What the Run card starts, as the chat's Run button reads the same block. */
  shell: string;
  /** The block's `host=`/`cwd=`; none runs where the chat runs. */
  request: FenceRunRequest;
  /** The block's `tell=agent`. */
  tell: boolean;
}

/** The commands Run can start: a shell block, as the chat's Run button needs. Inline ones are shell. */
export function runnableCommands(
  commands: readonly AgentOwnerTodoCommand[] | undefined,
): RunnableCommand[] {
  return (commands ?? []).flatMap((command) => {
    const info = parseFenceInfo(command.info || "bash", null);
    const shell = shellFenceCommand(info.language, command.code);
    return shell === null ? [] : [{ command, shell, request: info.request, tell: info.tell }];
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
 * Whether a run this device found on the host, and did not start, may still answer the to-do: it
 * started after the to-do was asked and after the last end the host heard of. An older one was
 * told then, or belongs to an earlier to-do with the same command.
 */
export function answersTodo(
  todo: AgentOwnerTodo,
  label: string,
  /** The host's clock. */
  startedAt: number,
): boolean {
  const ranAt = todo.commands?.find((command) => command.label === label)?.ranAt;
  const failedAt = todo.lastRun?.label === label ? todo.lastRun.at : null;
  return [todo.listedAt, ranAt, failedAt].every((at) => !at || startedAt >= Date.parse(at));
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
  /** When a run another device started began; null for this device's own. */
  adoptedAt: number | null;
  /** He pressed Ctrl-C on this device's card. Only a host too old to say how it ended needs it. */
  stopped: boolean;
  /** Where the command ran and the output the Run card last read (`runId` marks its lines). */
  run: { serverId: string; terminalId: string; lines: readonly string[] };
}): void {
  const session = useSessionStore.getState().sessions[input.serverId];
  const client = session?.client;
  if (!client || !hostSupportsFeature(session.serverInfo, "ownerTodoCommands")) return;
  const match = findTodoForRun(session.agents.get(input.agentId)?.ownerTodos, input.command);
  if (!match) return;
  if (input.adoptedAt !== null && !answersTodo(match.todo, match.label, input.adoptedAt)) return;
  const report = async () => {
    // He stopped it, so it says nothing about the to-do, whatever code the program gave then.
    if (await wasStopped(input)) return;
    const log = await saveRunLog(input.run, match.label, input.runId);
    await client.reportAgentTodoRun({
      agentId: input.agentId,
      todoId: match.todo.id,
      label: match.label,
      exitCode: input.exitCode,
      runId: input.runId,
      output: {
        lines: input.run.lines.slice(-TODO_RUN_TAIL_LINES),
        ...(log ? { log } : {}),
      },
    });
  };
  void report().catch((error) => console.error("Unable to report to-do run", error));
}

/** The host the command ran on saw every Ctrl-C, also one from another device or its terminal. */
async function wasStopped(input: {
  runId: string;
  stopped: boolean;
  run: { serverId: string; terminalId: string };
}): Promise<boolean> {
  const { serverId, terminalId } = input.run;
  const session = useSessionStore.getState().sessions[serverId];
  if (!session?.client || !hostSupportsFeature(session.serverInfo, "runTells"))
    return input.stopped;
  try {
    const end = await session.client.waitForRunEnd({ terminalId, runId: input.runId });
    return end.interrupted ?? input.stopped;
  } catch (error) {
    console.error("Unable to ask how a run ended", error);
    return input.stopped;
  }
}
