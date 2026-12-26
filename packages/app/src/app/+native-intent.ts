import { getLinkingURL } from "expo-linking";
import { Platform } from "react-native";
import { redirectSystemPath as redirectConnectionLink } from "@/hosts/native-intent";
import { createStartLink } from "@/navigation/start-link";

const startLink = createStartLink(() => (Platform.OS === "android" ? getLinkingURL() : null));

export function redirectSystemPath(event: { path: string; initial: boolean }): string | null {
  return redirectConnectionLink(event.initial ? { ...event, path: startLink(event.path) } : event);
}
