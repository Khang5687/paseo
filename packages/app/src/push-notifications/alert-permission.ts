/**
 * Whether this device lets Paseo show alerts. `unsupported` has no way to show any; `unknown` is
 * a device that has not been asked yet or does not say.
 */
export type AlertPermission = "granted" | "blocked" | "unsupported" | "unknown";

export async function readAlertPermission(): Promise<AlertPermission> {
  const notifications = (globalThis as { Notification?: { permission: string } }).Notification;
  if (!notifications) return "unsupported";
  if (notifications.permission === "denied") return "blocked";
  return notifications.permission === "granted" ? "granted" : "unknown";
}

/** A browser has no page of settings a site may open. */
export const openAlertSettings: (() => Promise<void>) | null = null;
