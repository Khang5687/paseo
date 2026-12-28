import { useMemo } from "react";
import type { SavePreferences } from "@/downloads/types";
import { useAppSettings } from "@/hooks/use-settings";

/** Where a Download goes on this device, as the owner set it. */
export function useSaveDestination(): SavePreferences {
  const { settings, updateSettings } = useAppSettings();
  const { downloadAskWhere, downloadFolderUri } = settings;
  return useMemo(
    () => ({
      askWhere: downloadAskWhere,
      folderUri: downloadFolderUri,
      onFolderPicked: (folderUri) => void updateSettings({ downloadFolderUri: folderUri }),
      // By then the owner may have picked another folder.
      onFolderGone: () =>
        void updateSettings((current) =>
          current.downloadFolderUri === downloadFolderUri ? { downloadFolderUri: null } : {},
        ),
    }),
    [downloadAskWhere, downloadFolderUri, updateSettings],
  );
}
