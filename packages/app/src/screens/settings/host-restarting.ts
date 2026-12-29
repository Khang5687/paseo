import { create } from "zustand";
import type { HostRuntimeConnectionStatus, HostRuntimeSnapshot } from "@/runtime/host-runtime";

interface HostRestartState {
  /** How many restarts this app asked each host for and still waits on. */
  pendingByServerId: Readonly<Record<string, number>>;
}

export const useHostRestartStore = create<HostRestartState>(() => ({ pendingByServerId: {} }));

function addPending(serverId: string, change: 1 | -1): void {
  useHostRestartStore.setState(({ pendingByServerId }) => ({
    pendingByServerId: {
      ...pendingByServerId,
      [serverId]: (pendingByServerId[serverId] ?? 0) + change,
    },
  }));
}

/** Marks the host as restarting until `restart` settles, on every page that shows its connection. */
export async function whileHostRestarts<T>(
  serverId: string,
  restart: () => Promise<T>,
): Promise<T> {
  addPending(serverId, 1);
  try {
    return await restart();
  } finally {
    addPending(serverId, -1);
  }
}

export function isHostRestarting(state: HostRestartState, serverId: string): boolean {
  return (state.pendingByServerId[serverId] ?? 0) > 0;
}

export type HostConnectionNotice =
  | { kind: "none" }
  | { kind: "refused"; rejection: NonNullable<HostRuntimeSnapshot["helloRejection"]> }
  | { kind: "restarting" }
  | { kind: "error"; message: string }
  /** Nothing of its own to say: the page shows its own offline notice in the same slot. */
  | { kind: "fallback" };

/**
 * What a host page says about its connection. A restart the user asked for drops the connection for
 * a while, which is no error. A host that refuses this app needs the user, restarting or not.
 * There is one notice at a time; the page's own (`hasFallback`) comes last.
 */
export function describeHostConnection(
  snapshot: Pick<HostRuntimeSnapshot, "connectionStatus" | "lastError" | "helloRejection"> | null,
  restarting: boolean,
  hasFallback = false,
): { status: HostRuntimeConnectionStatus; notice: HostConnectionNotice } {
  const status = snapshot?.connectionStatus ?? "connecting";
  if (snapshot?.helloRejection) {
    return { status, notice: { kind: "refused", rejection: snapshot.helloRejection } };
  }
  if (restarting) {
    return status === "online"
      ? { status, notice: { kind: "none" } }
      : { status: "connecting", notice: { kind: "restarting" } };
  }
  const message = snapshot?.lastError?.trim();
  if (message) return { status, notice: { kind: "error", message } };
  return { status, notice: { kind: hasFallback ? "fallback" : "none" } };
}
