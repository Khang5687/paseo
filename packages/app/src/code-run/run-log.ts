import { hostSupportsFeature } from "@/runtime/host-features";
import { useSessionStore } from "@/stores/session-store";

/**
 * Saves a run's full output on the host it ran on. Returns the log's place, or null when that host
 * cannot save one; the end of the output still goes to the chat.
 */
export async function saveRunLog(
  run: { serverId: string; terminalId: string },
  name: string,
  nonce: string,
): Promise<{ path: string; host: string } | null> {
  const session = useSessionStore.getState().sessions[run.serverId];
  if (!session?.client || !hostSupportsFeature(session.serverInfo, "commandRunLogs")) return null;
  try {
    return await session.client.saveTerminalRunLog({ terminalId: run.terminalId, nonce, name });
  } catch (error) {
    console.error("Unable to save run log", error);
    return null;
  }
}
