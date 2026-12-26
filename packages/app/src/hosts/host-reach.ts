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

/**
 * How long a host that was here may be gone before a page calls it away. A phone closes its
 * connection in the background, so each return to the app starts without one for a moment; a line
 * that came and went there would move the keys under his thumb.
 */
export const AWAY_AFTER_MS = 2_000;
