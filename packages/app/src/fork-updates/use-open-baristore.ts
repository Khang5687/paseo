import { useCallback } from "react";
import { Linking } from "react-native";
import { useTranslation } from "react-i18next";
import { useToast } from "@/contexts/toast-context";
import { BARISTORE_PASEO_LINK } from "./ios-update";

/**
 * "Open BariStore": Paseo's page there, where Update installs the build. iOS answers
 * `canOpenURL` only for schemes in the app's plist, so this tries, and says when nothing opened.
 */
export function useOpenBariStore(): () => void {
  const { t } = useTranslation();
  const toast = useToast();
  return useCallback(() => {
    Linking.openURL(BARISTORE_PASEO_LINK).catch((error: unknown) => {
      console.warn("[fork-updates] BariStore did not open", error);
      toast.error(t("forkUpdates.openBariStoreFailed"));
    });
  }, [t, toast]);
}
