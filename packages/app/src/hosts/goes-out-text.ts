import type { TFunction } from "i18next";
import { useTranslation } from "react-i18next";
import { getHostRuntimeStore, useHosts } from "@/runtime/host-runtime";

/** "Goes out when omen is back.", for what waits on this device for its host. */
export function useGoesOutText(serverId: string): string {
  const { t } = useTranslation();
  return textFor(t, serverId, useHosts());
}

/** The same words outside a render, for a toast. */
export function goesOutText(t: TFunction, serverId: string): string {
  return textFor(t, serverId, getHostRuntimeStore().getHosts());
}

function textFor(
  t: TFunction,
  serverId: string,
  hosts: readonly { serverId: string; label: string }[],
): string {
  const host = hosts.find((candidate) => candidate.serverId === serverId)?.label ?? serverId;
  return t("common.states.goesOutWhenBack", { host });
}
