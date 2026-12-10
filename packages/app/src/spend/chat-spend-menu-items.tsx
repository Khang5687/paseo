import { useCallback, useMemo, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import Pause from "lucide-react-native/icons/pause";
import Play from "lucide-react-native/icons/play";
import { withUnistyles } from "react-native-unistyles";
import { formatUsd } from "@getpaseo/protocol/spend/schemas";
import {
  DropdownMenuHint,
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { useToast } from "@/contexts/toast-context";
import { useHostFeature } from "@/runtime/host-features";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import { useSessionStore } from "@/stores/session-store";
import type { Theme } from "@/styles/theme";
import { findChatSpend } from "./model";
import { useSpendReports } from "./use-spend-reports";

const ThemedPause = withUnistyles(Pause);
const ThemedPlay = withUnistyles(Play);
const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const PAUSE_ICON = <ThemedPause size={16} uniProps={mutedColorMapping} />;
const RESUME_ICON = <ThemedPlay size={16} uniProps={mutedColorMapping} />;

export interface SpendMenuChat {
  serverId: string;
  agentId: string;
}

/** The chat a workspace's ⋯ menu talks about: its active agent tab, or none. */
export function useSpendMenuChat(
  serverId: string,
  descriptor: WorkspaceTabDescriptor | null,
): SpendMenuChat | null {
  const agentId = descriptor?.target.kind === "agent" ? descriptor.target.agentId : null;
  return useMemo(() => (agentId ? { serverId, agentId } : null), [agentId, serverId]);
}

/**
 * The top of a chat's ⋯ menu (owner decision Q282, Q283): what the chat spent today and this
 * week, and Pause after this turn / Resume. Nothing on hosts without `features.spend`.
 */
export function ChatSpendMenuItems({ chat }: { chat: SpendMenuChat | null }): ReactElement | null {
  const supported = useHostFeature(chat?.serverId, "spend");
  if (!chat || !supported) return null;
  return <ChatSpendMenuItemsContent chat={chat} />;
}

function ChatSpendMenuItemsContent({ chat }: { chat: SpendMenuChat }): ReactElement {
  const { t } = useTranslation();
  const toast = useToast();
  const { reports } = useSpendReports([chat.serverId]);
  const spend = findChatSpend(reports[0], chat.agentId);
  const paused = useSessionStore((state) =>
    Boolean(state.sessions[chat.serverId]?.agents.get(chat.agentId)?.pausedAt),
  );

  const handleTogglePause = useCallback(() => {
    const client = getHostRuntimeStore().getClient(chat.serverId);
    if (!client) {
      toast.error(t("workspace.terminal.hostDisconnected"));
      return;
    }
    const next = !paused;
    client.setAgentPaused(chat.agentId, next).then(
      () => toast.show(next ? t("spend.pausedToast") : t("spend.resumedToast")),
      (error: unknown) => toast.error(error instanceof Error ? error.message : String(error)),
    );
  }, [chat.agentId, chat.serverId, paused, t, toast]);

  const line = reports[0]
    ? t("spend.menuLine", {
        today: formatUsd(spend?.todayUsd ?? 0),
        week: formatUsd(spend?.weekUsd ?? 0),
      })
    : t("spend.menuLoading");

  return (
    <>
      <DropdownMenuHint testID="workspace-header-spend">{line}</DropdownMenuHint>
      <DropdownMenuItem
        testID={paused ? "workspace-header-resume-chat" : "workspace-header-pause-chat"}
        leading={paused ? RESUME_ICON : PAUSE_ICON}
        onSelect={handleTogglePause}
      >
        {paused ? t("spend.resume") : t("spend.pause")}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
    </>
  );
}
