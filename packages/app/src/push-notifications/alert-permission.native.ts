import * as Notifications from "expo-notifications";
import { Linking } from "react-native";
import { isFdroidBuild } from "@/constants/build-profile";
import type { AlertPermission } from "./alert-permission";

export type { AlertPermission };

export async function readAlertPermission(): Promise<AlertPermission> {
  // An F-Droid build has no notification module to ask.
  if (isFdroidBuild) return "unknown";
  const { status } = await Notifications.getPermissionsAsync();
  if (status === Notifications.PermissionStatus.GRANTED) return "granted";
  return status === Notifications.PermissionStatus.DENIED ? "blocked" : "unknown";
}

export const openAlertSettings: (() => Promise<void>) | null = () => Linking.openSettings();
