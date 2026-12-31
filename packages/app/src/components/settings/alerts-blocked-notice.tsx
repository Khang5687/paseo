import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { getIsElectron } from "@/constants/platform";
import { useAppActivelyVisible } from "@/hooks/use-app-visible";
import {
  openAlertSettings,
  readAlertPermission,
  type AlertPermission,
} from "@/push-notifications/alert-permission";

/** Says so when alerts are on in Paseo but this device lets none through. */
export function AlertsBlockedNotice() {
  const { t } = useTranslation();
  const [permission, setPermission] = useState<AlertPermission>("unknown");
  const visible = useAppActivelyVisible();
  // He may change it in the device's settings and come back.
  useEffect(() => {
    let current = true;
    const read = async () => {
      const next = await readAlertPermission().catch((): AlertPermission => "unknown");
      if (current) setPermission(next);
    };
    void read();
    return () => {
      current = false;
    };
  }, [visible]);
  const handleOpenSettings = useCallback(() => void openAlertSettings?.(), []);

  // The Mac and PC app shows its own permission row.
  if (getIsElectron()) return null;
  if (permission === "unsupported") {
    return (
      <Alert
        size="sm"
        variant="warning"
        title={t("settingsHelp.alerts.unsupported")}
        description={t("settingsHelp.alerts.unsupportedHint")}
        testID="notifications-unsupported-alert"
      />
    );
  }
  if (permission !== "blocked") return null;
  return (
    <Alert
      size="sm"
      variant="warning"
      title={t("settingsHelp.alerts.blocked")}
      description={t(
        openAlertSettings
          ? "settingsHelp.alerts.blockedOnPhone"
          : "settingsHelp.alerts.blockedInBrowser",
      )}
      testID="notifications-blocked-alert"
    >
      {openAlertSettings ? (
        <Button
          variant="outline"
          size="sm"
          onPress={handleOpenSettings}
          testID="notifications-open-device-settings"
        >
          {t("settingsHelp.alerts.openPhoneSettings")}
        </Button>
      ) : null}
    </Alert>
  );
}
