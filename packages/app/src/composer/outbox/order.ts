interface Send {
  createdAt: number;
  /** It came from the chat's message box, which gets it back when the host refuses it. */
  isFromBox: boolean;
  /** The next one may follow behind it. */
  hasLeft: boolean;
}

/** One send's place among the sends of its chat. */
export interface SendPlace {
  /**
   * Resolves with true once every earlier message of the chat left the device or came off the
   * list, or with false when it stops waiting for that. Between two messages from the box the
   * earlier one has to come off the list: a refused one goes back, and must find the later one
   * still here.
   */
  myTurn: (stop: AbortSignal) => Promise<boolean>;
  setLeft: (hasLeft: boolean) => void;
  /** The send ended. */
  leave: () => void;
}

/** Keeps the messages of one chat in the order he sent them, whichever connection they go over. */
export function createSendOrder(): (
  chatKey: string,
  sent: Pick<Send, "createdAt" | "isFromBox">,
) => SendPlace {
  const chats = new Map<string, Send[]>();
  let waiters: Array<() => void> = [];
  const changed = () => {
    const wake = waiters;
    waiters = [];
    for (const resolve of wake) resolve();
  };
  return (chatKey, { createdAt, isFromBox }) => {
    const sends = chats.get(chatKey) ?? [];
    chats.set(chatKey, sends);
    const send: Send = { createdAt, isFromBox, hasLeft: false };
    const holdsUp = (earlier: Send) => !earlier.hasLeft || (earlier.isFromBox && isFromBox);
    // What an earlier run of the app left on the list was sent before anything of this run.
    const later = sends.findIndex((other) => other.createdAt > createdAt);
    sends.splice(later === -1 ? sends.length : later, 0, send);
    return {
      myTurn: async (stop) => {
        while (sends.slice(0, sends.indexOf(send)).some(holdsUp)) {
          if (stop.aborted) return false;
          // Executor form: no shipped app code relies on Promise.withResolvers under Hermes.
          await new Promise<void>((resolve) => {
            waiters.push(resolve);
            stop.addEventListener("abort", () => resolve());
          });
        }
        return true;
      },
      setLeft: (hasLeft) => {
        send.hasLeft = hasLeft;
        changed();
      },
      leave: () => {
        sends.splice(sends.indexOf(send), 1);
        changed();
      },
    };
  };
}
