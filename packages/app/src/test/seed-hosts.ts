import { act } from "react";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { defaultHostAppearance } from "@/hosts/appearance";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useSessionStore, type DaemonServerInfo } from "@/stores/session-store";
import type { HostProfile } from "@/types/host-connection";

export function makeHost(serverId: string, label: string): HostProfile {
  const now = "2026-12-10T00:00:00.000Z";
  return {
    serverId,
    label,
    appearance: defaultHostAppearance(),
    lifecycle: {},
    connections: [],
    preferredConnectionId: null,
    createdAt: now,
    updatedAt: now,
  };
}

const UNREACHED = {
  "gave up": { connectionStatus: "offline", hasEverSettledConnection: true },
  /** The app tries again and again, as it does for as long as there is no signal. */
  "tries again": { connectionStatus: "connecting", hasEverSettledConnection: true },
  "first try": { connectionStatus: "connecting", hasEverSettledConnection: false },
} as const;

export interface SeededHost {
  serverId: string;
  label: string;
  /** Null for a computer this device knows but has not reached. */
  online: { client: Partial<DaemonClient>; features: DaemonServerInfo["features"] } | null;
  /** For a computer that is not reached: how that stands. It gave up unless this says otherwise. */
  unreached?: keyof typeof UNREACHED;
}

interface RuntimeInternals {
  setHostsAndSync: (hosts: HostProfile[]) => void;
  markHostRegistryLoaded: () => void;
  controllers: Map<string, { updateSnapshot: (patch: Record<string, unknown>) => void }>;
}

/** Replaces the computers this device knows. */
export function seedHosts(hosts: readonly SeededHost[]): void {
  const runtime = getHostRuntimeStore() as unknown as RuntimeInternals;
  act(() => {
    for (const serverId of Object.keys(useSessionStore.getState().sessions)) {
      useSessionStore.getState().clearSession(serverId);
    }
    // A computer that stays in the list keeps its old connection work, which ends after ours.
    runtime.setHostsAndSync([]);
    runtime.setHostsAndSync(hosts.map(({ serverId, label }) => makeHost(serverId, label)));
    runtime.markHostRegistryLoaded();
    for (const { serverId, online, unreached = "gave up" } of hosts) {
      if (!online) {
        runtime.controllers.get(serverId)?.updateSnapshot(UNREACHED[unreached]);
        continue;
      }
      const client = {
        isConnected: true,
        getLastServerInfoMessage: () => null,
        on: () => () => {},
        subscribeRawMessages: () => () => {},
        observeEvents: () => ({ subscribe: () => () => {}, release: async () => {} }),
        ...online.client,
      } as unknown as DaemonClient;
      runtime.controllers.get(serverId)?.updateSnapshot({
        connectionStatus: "online",
        hasEverSettledConnection: true,
        client,
      });
      useSessionStore.getState().initializeSession(serverId, client, 1);
      useSessionStore.getState().updateSessionServerInfo(serverId, {
        serverId,
        hostname: serverId,
        version: "0.22.0",
        features: online.features,
      });
    }
  });
}

/** The connection to a computer drops, a moment before the app shows it as away. */
export function loseHostClient(serverId: string): void {
  const runtime = getHostRuntimeStore() as unknown as RuntimeInternals;
  act(() => runtime.controllers.get(serverId)?.updateSnapshot({ client: null }));
}

/** This device has read which computers it knows, as it has a moment after the app opens. */
export function markHostListLoaded(): void {
  (getHostRuntimeStore() as unknown as RuntimeInternals).markHostRegistryLoaded();
}

/** A computer that was reached drops off, or is back. */
export function setHostReached(serverId: string, reached: "online" | keyof typeof UNREACHED): void {
  const runtime = getHostRuntimeStore() as unknown as RuntimeInternals;
  const patch =
    reached === "online"
      ? { connectionStatus: "online", hasEverSettledConnection: true }
      : UNREACHED[reached];
  act(() => runtime.controllers.get(serverId)?.updateSnapshot(patch));
}
