import * as Linking from "expo-linking";
import { Platform } from "react-native";
import { createStartLink } from "@/navigation/start-link";

const startLink = createStartLink(() =>
  Platform.OS === "android" ? Linking.getLinkingURL() : null,
);

/** Calls `open` with the link the app was launched with, then with every link opened after it. */
export function onLinkOpened(open: (url: string) => void): () => void {
  void Linking.getInitialURL()
    .then(startLink)
    .then((url) => (url ? open(url) : undefined))
    .catch(() => undefined);
  const subscription = Linking.addEventListener("url", (event) => open(event.url));
  return () => subscription.remove();
}
