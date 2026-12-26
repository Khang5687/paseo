import { subscribeToAppVisible } from "@/hooks/use-app-visible";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { getIsAppVisible } from "@/utils/app-visibility";
import { AWAY_AFTER_MS } from "./host-reach";

// The hosts that were here and dropped less than `AWAY_AFTER_MS` ago. One clock per host for the
// whole app, so a page he opens just after the drop counts from the drop too. Time in the
// background does not count: the app is only trying again once he is back.

let isWatching = false;
const here = new Set<string>();
/** By host; no timer while the app is in the background. */
const clocks = new Map<string, ReturnType<typeof setTimeout> | null>();
let dropped: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

function publish(): void {
  dropped = new Set(clocks.keys());
  for (const listener of listeners) listener();
}

function stopClock(serverId: string): boolean {
  clearTimeout(clocks.get(serverId) ?? undefined);
  return clocks.delete(serverId);
}

function startClock(serverId: string): void {
  const end = () => {
    clocks.delete(serverId);
    publish();
  };
  clocks.set(serverId, getIsAppVisible() ? setTimeout(end, AWAY_AFTER_MS) : null);
}

function readHosts(): void {
  const runtime = getHostRuntimeStore();
  const known = new Set(runtime.getHosts().map((host) => host.serverId));
  let hasChanged = false;
  for (const serverId of known) {
    if (runtime.getSnapshot(serverId)?.connectionStatus === "online") {
      here.add(serverId);
      if (stopClock(serverId)) hasChanged = true;
    } else if (here.delete(serverId)) {
      startClock(serverId);
      hasChanged = true;
    }
  }
  for (const serverId of [...here, ...clocks.keys()]) {
    if (known.has(serverId)) continue;
    here.delete(serverId);
    if (stopClock(serverId)) hasChanged = true;
  }
  if (hasChanged) publish();
}

function readVisibility(): void {
  for (const [serverId, timer] of clocks) {
    clearTimeout(timer ?? undefined);
    startClock(serverId);
  }
}

/** Starts the clocks, for as long as the app is open. */
export function watchDroppedHosts(): void {
  if (isWatching) return;
  isWatching = true;
  getHostRuntimeStore().subscribeAll(readHosts);
  subscribeToAppVisible(readVisibility);
  readHosts();
}

export function subscribeToDroppedHosts(listener: () => void): () => void {
  watchDroppedHosts();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The same set until another host is in it. */
export function getDroppedHosts(): ReadonlySet<string> {
  return dropped;
}
