import { Platform } from "react-native";

/** The device line in the scene test's copied numbers. */
export function describeSceneDevice(): string {
  if (Platform.OS === "android") {
    const constants = Platform.constants as { Brand?: string; Model?: string; Release?: string };
    const name = [constants.Brand, constants.Model].filter(Boolean).join(" ");
    return `${name || "Android device"}, Android ${constants.Release ?? String(Platform.Version)}`;
  }
  const constants = Platform.constants as { interfaceIdiom?: string; osVersion?: string };
  const kind = constants.interfaceIdiom === "pad" ? "iPad" : "iPhone";
  return `${kind}, iOS ${constants.osVersion ?? String(Platform.Version)}`;
}
