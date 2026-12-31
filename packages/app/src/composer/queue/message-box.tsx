import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
  type ReactNode,
  type RefObject,
} from "react";
import type { View } from "react-native";
import type { RestoredQueuedMessage } from "./actions";
import { QueueFlights, QueueFlightsContext } from "./flights";

/** What the queue asks of the message box beside it. */
export interface QueueMessageBox {
  onMessageSent?: () => void;
  onRestore: (message: RestoredQueuedMessage) => void;
  onAlreadySending: () => void;
  onError: (error: unknown) => void;
  /** The open list went away by itself, with the last message in it. */
  onListLeft: () => void;
  /** Where a message leaves from. */
  readSendButton: () => View | null;
}

const QueueMessageBoxContext = createContext<RefObject<QueueMessageBox | null> | null>(null);

/**
 * Lets the queue's pill reach the message box of its chat. The row of pills stands inside the
 * composer on a phone and beside it on a wide screen, so neither can hand the other its props.
 */
export function QueueMessageBoxProvider({ children }: { children: ReactNode }): ReactElement {
  const box = useRef<QueueMessageBox | null>(null);
  const [flights] = useState(() => new QueueFlights());
  return (
    <QueueMessageBoxContext value={box}>
      <QueueFlightsContext value={flights}>{children}</QueueFlightsContext>
    </QueueMessageBoxContext>
  );
}

/** Called by the message box; the queue reads it at the press, so a new callback draws nothing. */
export function useOfferMessageBox(offered: QueueMessageBox): void {
  const box = useContext(QueueMessageBoxContext);
  useLayoutEffect(() => {
    if (!box) return undefined;
    box.current = offered;
    return () => {
      if (box.current === offered) box.current = null;
    };
  }, [box, offered]);
}

export function useQueueMessageBox(): RefObject<QueueMessageBox | null> {
  const box = useContext(QueueMessageBoxContext);
  if (!box) throw new Error("The queue must be drawn within <QueueMessageBoxProvider />");
  return box;
}

export function useQueueFlights(): QueueFlights {
  const flights = useContext(QueueFlightsContext);
  if (!flights) throw new Error("The queue must be drawn within <QueueMessageBoxProvider />");
  return flights;
}
