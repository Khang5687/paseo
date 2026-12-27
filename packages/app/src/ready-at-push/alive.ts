import type { ReadyChat } from "./model";

export type AliveOutcome = "ready" | "too long" | "opened" | "failed";

interface NewsWhileAliveDeps {
  /** Opens the link of one host. The returned function closes it, unless the app is on screen or someone needs it. */
  openHost: (serverId: string) => () => Promise<void>;
  /** He left the app on this chat. */
  isOnScreen: (chat: ReadyChat) => boolean;
  /** Settles once the chat he left the app on has its news. It takes them while `isCatchingUp`. */
  newsTaken: (chat: ReadyChat) => Promise<void>;
  /** Brings a chat up to date that is not on the screen. */
  readNews: (chat: ReadyChat) => Promise<void>;
  /** Calls back once he opens the app. Returns the end of that. */
  onOpened: (callback: () => void) => () => void;
  mostMs: number;
  /** React draws the last news in this time before the app is put to rest. */
  drawMs: number;
}

/**
 * The work at a push while the app is alive in the background: one chat gets its news, so that they
 * are there when he taps. See docs/ready-at-push.md.
 */
export function createNewsWhileAlive(deps: NewsWhileAliveDeps) {
  let current: { serverId: string; isOnScreen: boolean } | null = null;
  const listeners = new Set<() => void>();

  function setCurrent(next: typeof current): void {
    current = next;
    for (const listener of listeners) listener();
  }

  return {
    /** Nobody looks, and the link to this host is there for the news only. */
    isLoading: (serverId: string) => current?.serverId === serverId,
    /** The chat he left the app on takes its news as if the app were on screen. */
    isCatchingUp: (serverId: string) => current?.serverId === serverId && current.isOnScreen,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    async load(chat: ReadyChat): Promise<AliveOutcome> {
      // Before anything else: JavaScript's timers go on from here, and one may close the links.
      const closeHost = deps.openHost(chat.serverId);
      const isOnScreen = deps.isOnScreen(chat);
      let finish: (outcome: AliveOutcome) => void = () => {};
      const over = new Promise<AliveOutcome>((resolve) => {
        finish = resolve;
      });
      const tooLong = setTimeout(() => finish("too long"), deps.mostMs);
      const stopWaiting = deps.onOpened(() => {
        setCurrent(null);
        finish("opened");
      });
      const news = isOnScreen ? deps.newsTaken(chat) : deps.readNews(chat);
      setCurrent({ serverId: chat.serverId, isOnScreen });
      news.then(
        () => setTimeout(() => finish("ready"), deps.drawMs),
        (error: unknown) => {
          console.warn("[ReadyAtPush] the news of the chat were not loaded", error);
          finish("failed");
        },
      );
      const outcome = await over;
      clearTimeout(tooLong);
      stopWaiting();
      setCurrent(null);
      await closeHost();
      return outcome;
    },
  };
}
