import type { AlertPermission } from "./alert-permission";

export type { AlertPermission };

export async function readAlertPermission(): Promise<AlertPermission> {
  return "unknown";
}

export const openAlertSettings: (() => Promise<void>) | null = null;
