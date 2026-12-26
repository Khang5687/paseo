import { requireOptionalNativeModule } from "expo-modules-core";

/** Android: builds a chat's screen when a push says that it needs him. See docs/ready-at-push.md. */
export interface NativeReadyAtPush {
  /** The chat to build, or null when this is a start like any other. */
  chat(): { serverId: string; agentId: string } | null;
  /** What opened the window: a tap for that chat, a tap for something else, or no tap. */
  opening(): "same" | "other" | "icon" | null;
  /** The chat is built and has its news: Android may put the app to rest. */
  ready(): void;
  setEnabled(enabled: boolean): void;
  /** What the host does not know yet of the work done so far, as JSON. */
  unsentLog(): string;
  /** `entries` as `unsentLog` gave them. */
  logSent(entries: string): void;
}

/** The task that keeps JavaScript's timers on while the chat is built. */
export const READY_AT_PUSH_TASK = "PaseoReadyAtPush";

/** Null on iOS and web, and in a native app built before the module. */
export const nativeReadyAtPush = requireOptionalNativeModule<NativeReadyAtPush>("PaseoReadyAtPush");
