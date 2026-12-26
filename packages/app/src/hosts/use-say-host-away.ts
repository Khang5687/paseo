import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "@/contexts/toast-context";
import { getHostRuntimeStore } from "@/runtime/host-runtime";

/** Says "omen is not connected", for a press on a button that needs the host. */
export function useSayHostAway(serverId: string): () => void {
  const { t } = useTranslation();
  const toast = useToast();
  return useCallback(() => {
    const host = getHostRuntimeStore()
      .getHosts()
      .find((candidate) => candidate.serverId === serverId);
    toast.error(t("common.hostNotConnected", { host: host?.label ?? serverId }));
  }, [serverId, t, toast]);
}
