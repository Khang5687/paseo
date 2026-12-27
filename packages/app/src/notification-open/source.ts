export interface NotificationTap {
  id: string;
  data: Record<string, unknown> | undefined;
  /** The action button the user pressed; absent for a plain tap on the notification. */
  action?: string;
}

export interface NotificationOpenSource {
  subscribe(onTap: (tap: NotificationTap) => void): () => void;
  takeLaunchTap(): Promise<NotificationTap | null>;
  acknowledge(tap: NotificationTap): void;
}

export { createNotificationOpenSource } from "./source.native";
