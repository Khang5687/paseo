import * as Notifications from "expo-notifications";
import { i18n } from "@/i18n/i18next";
import { letHostsIn } from "@/native-splash";
import {
  SPEND_WARNING_CATEGORY,
  SPEND_WARNING_MAIN_CATEGORY,
  SPEND_WARNING_PAUSE_ACTION,
} from "./model";
import type { NotificationOpenSource, NotificationTap } from "./source";

function toTap(response: Notifications.NotificationResponse): NotificationTap {
  const action =
    response.actionIdentifier === Notifications.DEFAULT_ACTION_IDENTIFIER
      ? undefined
      : response.actionIdentifier;
  return {
    id: response.notification.request.identifier,
    data: response.notification.request.content.data,
    ...(action ? { action } : {}),
  };
}

/**
 * The spend warning's Open and Pause it (or Put on hold) buttons (docs/spend.md). Both bring the
 * app forward: the pause needs the host connection, which only the running app has.
 */
function registerSpendWarningCategory(category: string, pauseTitle: string): void {
  void Notifications.setNotificationCategoryAsync(category, [
    {
      identifier: "open",
      buttonTitle: i18n.t("spend.push.open", { defaultValue: "Open" }),
      options: { opensAppToForeground: true },
    },
    {
      identifier: SPEND_WARNING_PAUSE_ACTION,
      buttonTitle: pauseTitle,
      options: { opensAppToForeground: true },
    },
  ]).catch(() => {});
}

export function createNotificationOpenSource(): NotificationOpenSource {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowAlert: false,
      shouldShowBanner: false,
      shouldShowList: true,
      shouldPlaySound: false,
      shouldSetBadge: false,
    }),
  });
  registerSpendWarningCategory(
    SPEND_WARNING_CATEGORY,
    i18n.t("spend.push.pause", { defaultValue: "Pause it" }),
  );
  registerSpendWarningCategory(
    SPEND_WARNING_MAIN_CATEGORY,
    i18n.t("spend.push.hold", { defaultValue: "Put on hold" }),
  );
  return {
    subscribe(onTap) {
      const subscription = Notifications.addNotificationResponseReceivedListener((response) =>
        onTap(toTap(response)),
      );
      return () => subscription.remove();
    },
    async takeLaunchTap() {
      const response = await Notifications.getLastNotificationResponseAsync();
      if (!response) return null;
      // The reply he tapped is on the host, not on this phone.
      letHostsIn();
      return toTap(response);
    },
    acknowledge() {
      Notifications.clearLastNotificationResponse();
    },
  };
}
