import { useCallback } from "react";
import { getFileNameFromPath } from "@/attachments/utils";
import { useSaveDestination } from "@/hooks/use-save-destination";
import { useDownloadStore } from "@/stores/download-store";
import type { OfflineFile } from "./store";

/** Download for a saved copy: puts it where downloads go, with every host asleep too. */
export function useDownloadSaved(entry: OfflineFile | null): () => void {
  const destination = useSaveDestination();
  const deliverSaved = useDownloadStore((state) => state.deliverSaved);
  return useCallback(() => {
    if (!entry) return;
    const fileName = getFileNameFromPath(entry.path) ?? entry.path;
    void deliverSaved({ file: entry, fileName, destination });
  }, [deliverSaved, destination, entry]);
}
