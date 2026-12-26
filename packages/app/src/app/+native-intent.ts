import { getLinkingURL } from "expo-linking";
import { Platform } from "react-native";
import { redirectSystemPath as redirectConnectionLink } from "@/hosts/native-intent";
import { createStartLink } from "@/navigation/start-link";

const startLink = createStartLink(getLinkingURL);

export function redirectSystemPath(event: { path: string; initial: boolean }): string | null {
  const path = event.initial && Platform.OS === "android" ? startLink(event.path) : event.path;
  return redirectConnectionLink({ ...event, path });
}
