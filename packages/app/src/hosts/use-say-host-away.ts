import type { TFunction } from "i18next";
import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "@/contexts/toast-context";
import { getHostRuntimeStore } from "@/runtime/host-runtime";

/** "omen is not connected". */
export function hostAwayText(t: TFunction, serverId: string): string {
  const host = getHostRuntimeStore()
    .getHosts()
    .find((candidate) => candidate.serverId === serverId);
  return t("common.hostNotConnected", { host: host?.label ?? serverId });
}

/** Says "omen is not connected", for a press on a button that needs the host. */
export function useSayHostAway(serverId: string): () => void {
  const { t } = useTranslation();
  const toast = useToast();
  return useCallback(() => toast.error(hostAwayText(t, serverId)), [serverId, t, toast]);
}
