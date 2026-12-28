import { invokeDesktopCommand } from "./invoke";

const DESKTOP_SYSTEM_IDLE_COMMAND = "desktop_get_system_idle_time";
/** How late a host can learn that someone is back at the computer. */
export const DESKTOP_IDLE_POLL_INTERVAL_MS = 15_000;

export type DesktopIpcInvoker = <T>(command: string) => Promise<T>;

function isValidIdleTimeMs(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

export async function readDesktopSystemIdleTimeMs(
  invoke: DesktopIpcInvoker,
): Promise<number | null> {
  try {
    const idleTimeMs = await invoke<unknown>(DESKTOP_SYSTEM_IDLE_COMMAND);
    if (!isValidIdleTimeMs(idleTimeMs)) {
      console.warn("[DesktopIdle] Invalid system idle time", idleTimeMs);
      return null;
    }
    return idleTimeMs;
  } catch (error) {
    console.warn("[DesktopIdle] Failed to read system idle time", error);
    return null;
  }
}

type SystemIdleListener = (idleMs: number | null) => void;

const listeners = new Set<SystemIdleListener>();
let interval: ReturnType<typeof setInterval> | null = null;

/** One question to the desktop for all listeners: every connected host has one. */
export function subscribeDesktopSystemIdle(
  listener: SystemIdleListener,
  invoke: DesktopIpcInvoker = invokeDesktopCommand,
): () => void {
  listeners.add(listener);
  const poll = async () => {
    const idleMs = await readDesktopSystemIdleTimeMs(invoke);
    for (const notify of listeners) notify(idleMs);
  };
  interval ??= setInterval(() => void poll(), DESKTOP_IDLE_POLL_INTERVAL_MS);
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0 || interval === null) return;
    clearInterval(interval);
    interval = null;
  };
}
