import { useSyncExternalStore } from "react";
import { AppRegistry, AppState } from "react-native";
import { nativeReadyAtPush, READY_AT_PUSH_TASK } from "../../modules/paseo-ready-at-push";
import { announcedNews } from "@/timeline/news";
import { createReadyAtPush, type ReadyChat } from "./model";

/** React draws the last news in this time before the app is put to rest. */
const DRAW_MS = 300;
/** A little before Android's own end of the work, so that the links are closed in any case. */
const MOST_MS = 18_000;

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
  setTimeout(readyAtPush.endWork, MOST_MS);
  announcedNews.add(chat.serverId, chat.agentId);
  announcedNews.onceTaken(chat.serverId, chat.agentId, () => {
    setTimeout(() => {
      readyAtPush.endWork();
      nativeReadyAtPush?.ready();
    }, DRAW_MS);
  });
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
