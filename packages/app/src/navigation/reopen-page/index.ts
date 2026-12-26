import AsyncStorage from "@react-native-async-storage/async-storage";
import { AppState } from "react-native";
import { useVisitStore } from "@/navigation/visit-history/store";
import { readyAtPush } from "@/ready-at-push";
import { createReopenPage, pageToReopen, type ReopenPage } from "./model";

export type { ReopenPage } from "./model";

const STORAGE_KEY = "paseo:left-on-page";

const reopenPage = createReopenPage({
  read: () => AsyncStorage.getItem(STORAGE_KEY),
  write: (value) => AsyncStorage.setItem(STORAGE_KEY, value),
  // Not used up while nobody sees the app (docs/ready-at-push.md).
  clear: async () =>
    readyAtPush.whenOpen(() => void AsyncStorage.removeItem(STORAGE_KEY).catch(() => {})),
});

/** Reads the page he left the app on, and from now on remembers it each time he leaves. */
export function startReopenPage(): () => void {
  void reopenPage.read();
  const appState = AppState.addEventListener("change", (state) => {
    if (state === "background") reopenPage.leave(useVisitStore.getState().current, Date.now());
  });
  const stopVisits = useVisitStore.subscribe((visits) => {
    if (visits.current) reopenPage.forget();
  });
  return () => {
    appState.remove();
    stopVisits();
  };
}

/** The page this start opens instead of the last chat, or null; "reading" until storage answers. */
export function usePageToReopen(): ReopenPage | null | "reading" {
  return reopenPage.store((state) => (state.isRead ? pageToReopen(state, Date.now()) : "reading"));
}
