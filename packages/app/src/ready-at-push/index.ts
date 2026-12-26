import { useSyncExternalStore } from "react";
import { AppRegistry, AppState } from "react-native";
import { nativeReadyAtPush, READY_AT_PUSH_TASK } from "../../modules/paseo-ready-at-push";
import { announcedNews } from "@/timeline/news";
import { createReadyAtPush, type ReadyChat } from "./model";

/** React draws the last news in this time before the app is put to rest. */
const DRAW_MS = 300;
/**
 * Well before Android ends the work at 20 s, which JavaScript does not hear of: that count starts
 * before the engine does. So the links are closed in any case.
 */
const MOST_MS = 14_000;

interface Links {
  holdSocketsOpen(): () => void;
  closeSocketsNow(): void;
}

export const readyAtPush = createReadyAtPush({
  chat: nativeReadyAtPush?.chat() ?? null,
  opening: () => nativeReadyAtPush?.opening() ?? null,
  onWindow: (callback) => {
    if (AppState.currentState === "active") {
      callback();
      return;
    }
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") return;
      subscription.remove();
      callback();
    });
  },
});

/** Call once at the JS entry. */
export function startReadyAtPush(links: Links): void {
  if (!nativeReadyAtPush) return;
  // Android stops JavaScript's timers without a window, except while a task runs.
  AppRegistry.registerHeadlessTask(READY_AT_PUSH_TASK, () => () => readyAtPush.untilSettled);
  const chat = readyAtPush.chat();
  if (!chat) return;
  void holdLinks(links);
  setTimeout(() => endWork("too long"), MOST_MS);
  announcedNews.add(chat.serverId, chat.agentId);
  announcedNews.onceTaken(chat.serverId, chat.agentId, () => {
    setTimeout(() => endWork("ready"), DRAW_MS);
  });
}

function endWork(outcome: "ready" | "too long"): void {
  if (!readyAtPush.isGettingReady()) return;
  readyAtPush.endWork();
  nativeReadyAtPush?.workEnded(outcome);
}

/** An open link would bring each new word of every chat to a phone nobody looks at. */
async function holdLinks(links: Links): Promise<void> {
  const release = links.holdSocketsOpen();
  await readyAtPush.untilSettled;
  release();
  links.closeSocketsNow();
}

/** The chat to show, until the app has a window. */
export function useReadyChat(): ReadyChat | null {
  return useSyncExternalStore(readyAtPush.subscribe, readyAtPush.chat, readyAtPush.chat);
}

export function useIsGettingReady(): boolean {
  return useSyncExternalStore(
    readyAtPush.subscribe,
    readyAtPush.isGettingReady,
    readyAtPush.isGettingReady,
  );
}
