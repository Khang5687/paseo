export interface ReadyChat {
  serverId: string;
  agentId: string;
}

/** A tap for the chat that was built, a tap for something else, or no tap: the icon. */
export type Opening = "same" | "other" | "icon";

interface ReadyAtPushDeps {
  /** The chat Android started the app for, or null when this is a start like any other. */
  chat: ReadyChat | null;
  opening: () => Opening | null;
  /** Calls back once the app has a window. */
  onWindow: (callback: () => void) => void;
}

/**
 * The time without a window, in which a push has the chat built that needs him. Nobody has seen
 * anything yet, so what a visit changes waits for the window. See docs/ready-at-push.md.
 */
export function createReadyAtPush(deps: ReadyAtPushDeps) {
  let chat = deps.chat;
  let isGettingReady = chat !== null;
  let waiting: (() => void)[] = [];
  const openListeners = new Set<(opening: Opening) => void>();
  const listeners = new Set<() => void>();
  let settle = () => {};
  const untilSettled = new Promise<void>((resolve) => {
    settle = resolve;
  });

  function change(): void {
    for (const listener of listeners) listener();
  }

  function endWork(): void {
    if (!isGettingReady) return;
    isGettingReady = false;
    settle();
    change();
  }

  if (chat) {
    deps.onWindow(() => {
      const opening = deps.opening() ?? "icon";
      const visits = waiting;
      waiting = [];
      chat = null;
      endWork();
      change();
      if (opening === "same") for (const visit of visits) visit();
      for (const listener of openListeners) listener(opening);
      openListeners.clear();
    });
  }

  return {
    /** The chat to show, until there is a window. */
    chat: () => chat,
    /** The host is still being asked. Afterwards the app rests until he opens it. */
    isGettingReady: () => isGettingReady,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /**
     * Runs what a visit to a page changes. Without a window it waits, and is dropped when he opens
     * something else than the chat that was built.
     */
    whenSeen(visit: () => void): void {
      if (chat) waiting.push(visit);
      else visit();
    },
    /** Runs once the app has a window, however he opened it: at once at a start like any other. */
    whenOpen(action: () => void): void {
      if (chat) openListeners.add(action);
      else action();
    },
    /** Never called at a start like any other. */
    onOpened(listener: (opening: Opening) => void): void {
      if (chat) openListeners.add(listener);
    },
    endWork,
    /** Settles when the work is over: the chat has its news, it took too long, or he opened the app. */
    untilSettled,
  };
}

export type ReadyAtPush = ReturnType<typeof createReadyAtPush>;
