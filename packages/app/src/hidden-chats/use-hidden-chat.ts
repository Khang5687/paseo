import { useCallback } from "react";
import { useTranslation } from "react-i18next";
import { useToast } from "@/contexts/toast-context";
import { useHostFeature } from "@/runtime/host-features";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { confirmDialog } from "@/utils/confirm-dialog";

/** One chat, as the hidden-chats controls talk about it. */
export interface HiddenChatTarget {
  serverId: string;
  agentId: string;
}

/**
 * Whether the owner hid this chat from every agent (docs/hidden-chats.md). False on hosts without
 * `features.hiddenChats`, so nothing marks a chat there.
 */
export function useIsChatHiddenFromAgents(
  serverId: string | null | undefined,
  agentId: string | null | undefined,
): boolean {
  const supported = useHostFeature(serverId, "hiddenChats");
  const hidden = useSessionStore((state) =>
    serverId && agentId
      ? state.sessions[serverId]?.agents.get(agentId)?.hiddenFromAgents === true
      : false,
  );
  return supported && hidden;
}

export interface HiddenChatToggle {
  hidden: boolean;
  /** Asks first, then hides the chat from agents or shows it to them again. */
  toggle: () => void;
}

/**
 * "Hide from agents" / "Show to agents" for one chat's menus. Null when there is no chat or its
 * host has no `features.hiddenChats`, so the menu has no item. `displayName` is what the confirm
 * calls the chat, the name the menu's surface shows; the chat's title when absent.
 */
export function useHiddenChatToggle(
  target: HiddenChatTarget | null,
  displayName?: string | null,
): HiddenChatToggle | null {
  const { t } = useTranslation();
  const toast = useToast();
  const serverId = target?.serverId ?? null;
  const agentId = target?.agentId ?? null;
  const hidden = useIsChatHiddenFromAgents(serverId, agentId);
  const supported = useHostFeature(serverId, "hiddenChats");
  const title = useSessionStore((state) =>
    serverId && agentId ? (state.sessions[serverId]?.agents.get(agentId)?.title ?? null) : null,
  );

  const toggle = useCallback(() => {
    if (!serverId || !agentId) return;
    const next = !hidden;
    const name = displayName?.trim() || title?.trim() || t("hiddenChats.thisChat");
    void (async () => {
      const confirmed = await confirmDialog(
        next
          ? {
              title: t("hiddenChats.hideTitle", { name }),
              message: t("hiddenChats.hideMessage"),
              confirmLabel: t("hiddenChats.hideConfirm"),
              cancelLabel: t("common.actions.cancel"),
            }
          : {
              title: t("hiddenChats.showTitle", { name }),
              message: t("hiddenChats.showMessage"),
              confirmLabel: t("hiddenChats.showConfirm"),
              cancelLabel: t("common.actions.cancel"),
            },
      );
      if (!confirmed) return;
      const client = getHostRuntimeStore().getClient(serverId);
      if (!client) {
        toast.error(t("workspace.terminal.hostDisconnected"));
        return;
      }
      await client.setAgentHiddenFromAgents(agentId, next);
      toast.show(next ? t("hiddenChats.hiddenToast") : t("hiddenChats.shownToast"));
    })().catch((error: unknown) => {
      toast.error(error instanceof Error ? error.message : String(error));
    });
  }, [agentId, displayName, hidden, serverId, t, title, toast]);

  if (!serverId || !agentId || !supported) return null;
  return { hidden, toggle };
}
