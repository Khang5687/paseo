import { commandHash } from "@getpaseo/protocol/command-run";
import { useEffect, useMemo } from "react";
import { findTodoForRun } from "@/needs-you/todo-runs";
import { useSessionStore } from "@/stores/session-store";
import {
  adoptHostRun,
  pickHostRun,
  readHostRuns,
  type HostRun,
  type HostRunClient,
  type WantedRun,
} from "./host-runs";
import { codeRunChatKey, fenceHashOfKey } from "./run-key";
import type { CodeRunScope } from "./scope";
import { useCodeRunStore } from "./store";
import type { RunPlace } from "./target";

const NO_RUNS: readonly HostRun[] = [];

type Chat = Pick<CodeRunScope, "serverId" | "agentId">;

/** What to look for on the host, to find a run of this block that another device started. */
export function useWantedRun(chat: Chat, runKey: string, command: string): WantedRun {
  const todos = useSessionStore(
    (state) => state.sessions[chat.serverId]?.agents.get(chat.agentId)?.ownerTodos,
  );
  const asked = useMemo(() => findTodoForRun(todos, command)?.todo.listedAt, [command, todos]);
  return useMemo(
    () => ({
      fenceHash: fenceHashOfKey(runKey),
      commandHash: commandHash(command),
      askedAt: asked === undefined ? null : Date.parse(asked),
    }),
    [asked, command, runKey],
  );
}

/**
 * Shows a run of this block from the open chat's terminal list, whichever device started it. A run
 * on another host than the chat's is not in that list: its Run card looks for it (`findHostRun`).
 */
export function useAdoptHostRun(chat: Chat, runKey: string, command: string): void {
  const wanted = useWantedRun(chat, runKey, command);
  const run = useCodeRunStore((state) =>
    pickHostRun(state.hostRuns[codeRunChatKey(chat.serverId, chat.agentId)] ?? NO_RUNS, wanted),
  );
  useEffect(() => {
    if (run && runKey.startsWith(`${chat.serverId}\u0000`)) adoptHostRun(runKey, run, command);
  }, [chat.serverId, command, run, runKey]);
}

/** Asks the host itself, for a place whose terminals no open chat lists. */
export async function findHostRun(
  client: HostRunClient,
  place: Pick<RunPlace, "cwd" | "workspaceId">,
  wanted: WantedRun,
): Promise<HostRun | null> {
  const { cwd, workspaceId } = place;
  if (workspaceId === null) return null;
  const { terminals } = await client.listTerminals(cwd, undefined, { workspaceId });
  return pickHostRun(readHostRuns(terminals, workspaceId), wanted);
}
