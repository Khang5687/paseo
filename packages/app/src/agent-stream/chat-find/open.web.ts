import { createContext, useContext } from "react";

const IsOpen = createContext(false);

export const ChatFindOpenProvider = IsOpen.Provider;

/** Whether the find bar is open, for a control that would lie over a found message. */
export function useIsChatFindOpen(): boolean {
  return useContext(IsOpen);
}
