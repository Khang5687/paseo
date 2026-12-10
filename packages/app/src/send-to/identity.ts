import { getIsElectron } from "@/constants/platform";
import { i18n } from "@/i18n/i18next";

export interface FileDeviceIdentity {
  /** `phone` (a mobile app, reached by push), `desktop` or `web`. */
  kind: "phone" | "desktop" | "web";
  name: string;
}

function desktopName(): string {
  const platform = typeof navigator === "undefined" ? "" : navigator.platform;
  if (/mac/i.test(platform)) return i18n.t("sendTo.deviceNames.mac");
  if (/win/i.test(platform)) return i18n.t("sendTo.deviceNames.windows");
  if (/linux/i.test(platform)) return i18n.t("sendTo.deviceNames.linux");
  return i18n.t("sendTo.deviceNames.desktop");
}

/** What this device calls itself in another host's "Send to" list. Web and desktop. */
export function getFileDeviceIdentity(): FileDeviceIdentity {
  return getIsElectron()
    ? { kind: "desktop", name: desktopName() }
    : { kind: "web", name: i18n.t("sendTo.deviceNames.web") };
}
