import { useFindBarRoom } from "../match-placement";

/** Whether the find bar is open, for a control that would lie over a found message. */
export function useIsChatFindOpen(): boolean {
  return useFindBarRoom() > 0;
}
