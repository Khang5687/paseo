/** Android: gets a chat ready when a push says that it needs him. See docs/ready-at-push.md. */
export interface NativeReadyAtPush {
  /** The chat to build, or null when this is a start like any other. */
  chat(): { serverId: string; agentId: string } | null;
  /** What opened the window: a tap for that chat, a tap for something else, or no tap. */
  opening(): "same" | "other" | "icon" | null;
  /** The chat has its news, or the host did not answer in time: Android may put the app to rest. */
  workEnded(outcome: "ready" | "too long" | "failed"): void;
  setEnabled(enabled: boolean): void;
  /** What no host knows yet of the work done so far, as a JSON list. */
  unsentLog(): string;
  /** `entries` as `unsentLog` gave them. */
  logSent(entries: string): void;
}

/**
 * The task that keeps JavaScript's timers on during the work. Its data holds the chat when the app
 * was open in the background.
 */
export const READY_AT_PUSH_TASK = "PaseoReadyAtPush";
