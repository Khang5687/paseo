import { useCallback, useMemo, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import Pause from "lucide-react-native/icons/pause";
import Play from "lucide-react-native/icons/play";
import { withUnistyles } from "react-native-unistyles";
import { isMainAgentLabels } from "@getpaseo/protocol/agent-labels";
import { formatUsd } from "@getpaseo/protocol/spend/schemas";
import { DropdownMenuHint, DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { useToast } from "@/contexts/toast-context";
import { useHostFeature } from "@/runtime/host-features";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import type { WorkspaceTabDescriptor } from "@/screens/workspace/workspace-tabs-types";
import { useSessionStore } from "@/stores/session-store";
import type { Theme } from "@/styles/theme";
import { selectSubagentsForParent } from "@/subagents";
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

/** Whether the chat menu offers Pause: only on hosts with `features.spend`. */
export function useChatSpendMenuSupported(chat: SpendMenuChat | null): boolean {
  return useHostFeature(chat?.serverId, "spend") && chat !== null;
}

const NO_PENDING_ARCHIVES: ReadonlySet<string> = new Set();

/** A hold reaches the subagents on the chat's own host only (docs/pause.md). */
function hasSubagentsOnOtherHosts({ serverId, agentId }: SpendMenuChat): boolean {
  return selectSubagentsForParent(
    useSessionStore.getState(),
    { serverId, parentAgentId: agentId },
    NO_PENDING_ARCHIVES,
  ).some((row) => row.kind === "paseo" && row.address.serverId !== serverId);
}

/**
 * The top of a chat menu (owner decision Q282, Q283): what the chat spent today and this week,
 * and Pause after this turn / Resume. A main agent's Pause reads "On hold", because it takes its
 * subagents with it (docs/pause.md). Render it only when `useChatSpendMenuSupported` says so.
 */
export function ChatSpendMenuItems({
  chat,
  testID,
}: {
  chat: SpendMenuChat;
  testID: (slug: string) => string;
}): ReactElement {
  const { t } = useTranslation();
  const toast = useToast();
  const { reports } = useSpendReports([chat.serverId]);
  const spend = findChatSpend(reports[0], chat.agentId);
  const paused = useSessionStore((state) =>
    Boolean(state.sessions[chat.serverId]?.agents.get(chat.agentId)?.pausedAt),
  );
  const isMainAgent = useSessionStore((state) =>
    isMainAgentLabels(state.sessions[chat.serverId]?.agents.get(chat.agentId)?.labels),
  );
  // COMPAT(chatHold): fork. An older host pauses this one chat only, and the menu says so.
  const holds = useHostFeature(chat.serverId, "chatHold") && isMainAgent;

  const handleTogglePause = useCallback(() => {
    const client = getHostRuntimeStore().getClient(chat.serverId);
    if (!client) {
      toast.error(t("workspace.terminal.hostDisconnected"));
      return;
    }
    const next = !paused;
    let message = next ? t("spend.pausedToast") : t("spend.resumedToast");
    if (next && holds) {
      message = hasSubagentsOnOtherHosts(chat)
        ? t("spend.onHoldRemoteToast")
        : t("spend.onHoldToast");
    }
    client.setAgentPaused(chat.agentId, next).then(
      () => toast.show(message),
      (error: unknown) => toast.error(error instanceof Error ? error.message : String(error)),
    );
  }, [chat, holds, paused, t, toast]);

  let label = t("spend.pause");
  if (paused) label = t("spend.resume");
  else if (holds) label = t("spend.onHold");

  const line = reports[0]
    ? t("spend.menuLine", {
        today: formatUsd(spend?.todayUsd ?? 0),
        week: formatUsd(spend?.weekUsd ?? 0),
      })
    : t("spend.menuLoading");

  return (
    <>
      <DropdownMenuHint testID={testID("spend")}>{line}</DropdownMenuHint>
      <DropdownMenuItem
        testID={testID(paused ? "resume-chat" : "pause-chat")}
        leading={paused ? RESUME_ICON : PAUSE_ICON}
        onSelect={handleTogglePause}
      >
        {label}
      </DropdownMenuItem>
    </>
  );
}
