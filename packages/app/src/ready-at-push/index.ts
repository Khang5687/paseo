import { useSyncExternalStore } from "react";
import { AppRegistry, AppState } from "react-native";
import { nativeReadyAtPush, READY_AT_PUSH_TASK } from "../../modules/paseo-ready-at-push";
import { useSessionStore } from "@/stores/session-store";
import { announcedNews } from "@/timeline/news";
import { createNewsWhileAlive } from "./alive";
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
  openWhileHidden(serverId: string): () => Promise<void>;
  readAgentNews(serverId: string, agentId: string, signal: AbortSignal): Promise<void>;
}

/** Calls back once the app is on the screen. Returns the end of that. */
function onAppOpened(callback: () => void): () => void {
  if (AppState.currentState === "active") {
    callback();
    return () => {};
  }
  const subscription = AppState.addEventListener("change", (state) => {
    if (state !== "active") return;
    subscription.remove();
    callback();
  });
  return () => subscription.remove();
}

export const readyAtPush = createReadyAtPush({
  chat: nativeReadyAtPush?.chat() ?? null,
  opening: () => nativeReadyAtPush?.opening() ?? null,
  onWindow: (callback) => void onAppOpened(callback),
});

let links: Links | null = null;

const newsWhileAlive = createNewsWhileAlive({
  openHost: (serverId) => links?.openWhileHidden(serverId) ?? (async () => {}),
  isOnScreen: ({ serverId, agentId }) =>
    useSessionStore.getState().sessions[serverId]?.viewedTimelineSync?.isVisible(agentId) === true,
  newsTaken: async ({ serverId, agentId }) => {
    await new Promise<void>((resolve) => {
      announcedNews.add(serverId, agentId);
      announcedNews.onceTaken(serverId, agentId, resolve);
    });
    const timelines = useSessionStore.getState().sessions[serverId]?.viewedTimelineSync;
    const error = timelines?.getAgentTimelineError(agentId);
    if (error) throw new Error(error);
  },
  readNews: async ({ serverId, agentId }, signal) =>
    links?.readAgentNews(serverId, agentId, signal),
  onOpened: onAppOpened,
  mostMs: MOST_MS,
  drawMs: DRAW_MS,
});

/** Call once at the JS entry. */
export function startReadyAtPush(appLinks: Links): void {
  if (!nativeReadyAtPush) return;
  links = appLinks;
  // Android stops JavaScript's timers without a window, except while a task runs.
  AppRegistry.registerHeadlessTask(
    READY_AT_PUSH_TASK,
    () => (data: { chat?: ReadyChat }) =>
      data.chat ? loadWhileAlive(data.chat) : readyAtPush.untilSettled,
  );
  const chat = readyAtPush.chat();
  if (!chat) return;
  void holdLinks(appLinks);
  setTimeout(() => endWork("too long"), MOST_MS);
  announcedNews.add(chat.serverId, chat.agentId);
  announcedNews.onceTaken(chat.serverId, chat.agentId, () => {
    setTimeout(() => endWork("ready"), DRAW_MS);
  });
}

async function loadWhileAlive(chat: ReadyChat): Promise<void> {
  const outcome = await newsWhileAlive.load(chat);
  // Android has noted an opening by itself.
  if (outcome !== "opened") nativeReadyAtPush?.workEnded(outcome);
}

function endWork(outcome: "ready" | "too long"): void {
  if (!readyAtPush.isGettingReady()) return;
  readyAtPush.endWork();
  nativeReadyAtPush?.workEnded(outcome);
}

/** An open link would bring each new word of every chat to a phone nobody looks at. */
async function holdLinks(appLinks: Links): Promise<void> {
  const release = appLinks.holdSocketsOpen();
  await readyAtPush.untilSettled;
  release();
  appLinks.closeSocketsNow();
}

/** The chat to show, until the app has a window. */
export function useReadyChat(): ReadyChat | null {
  return useSyncExternalStore(readyAtPush.subscribe, readyAtPush.chat, readyAtPush.chat);
}

/** The chat on this host's screen takes its news although the app is not visible. */
export function isGettingReady(serverId: string): boolean {
  return readyAtPush.isGettingReady() || newsWhileAlive.isCatchingUp(serverId);
}

/**
 * Work at a push runs, and nobody looks. No host may hear of him then: it would take him for present
 * and send the next notification into the app, where nobody sees it.
 */
export function isUnattended(): boolean {
  return readyAtPush.isGettingReady() || newsWhileAlive.isLoading();
}

function subscribeGettingReady(listener: () => void): () => void {
  const stops = [readyAtPush.subscribe(listener), newsWhileAlive.subscribe(listener)];
  return () => {
    for (const stop of stops) stop();
  };
}

export function useIsGettingReady(serverId: string): boolean {
  const isReady = () => isGettingReady(serverId);
  return useSyncExternalStore(subscribeGettingReady, isReady, isReady);
}
