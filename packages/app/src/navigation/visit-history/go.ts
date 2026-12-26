import { useSessionStore } from "@/stores/session-store";
import { backIndex, forwardIndex, moveTo } from "./model";
import { isPlaceOpen, openPlace } from "./places";
import { useVisitStore } from "./store";

export type FindIndex = typeof backIndex;

export function goTo(index: number): void {
  const place = useVisitStore.getState().places[index];
  if (!place) return;
  useVisitStore.setState((visits) => moveTo(visits, index));
  openPlace(place);
}

/** Reads the target at the press, so two quick presses go two places back. */
function go(find: FindIndex): void {
  const sessions = useSessionStore.getState();
  const index = find(useVisitStore.getState(), (place) => isPlaceOpen(sessions, place));
  if (index !== null) goTo(index);
}

export const goBack = () => go(backIndex);
export const goForward = () => go(forwardIndex);
