import type { HostRuntimeConnectionStatus } from "@/runtime/host-runtime";

/**
 * Whether a page can have what a host holds. `opening` is the host's first try since the app
 * opened; a host that tries again after that try ended is `away`, however long it keeps trying.
 */
export type HostReach = "here" | "opening" | "away";

export function hostReach(host: {
  status: HostRuntimeConnectionStatus;
  connectingFirst: boolean;
}): HostReach {
  if (host.status === "online") return "here";
  return host.connectingFirst ? "opening" : "away";
}
