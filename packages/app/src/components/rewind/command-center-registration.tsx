import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import Undo2 from "lucide-react-native/icons/undo-2";
import type { AgentCapabilityFlags } from "@getpaseo/protocol/agent-types";
import type { CommandCenterContribution } from "@/command-center/contributions";
import { getCommandCenterIcon } from "@/command-center/icon";
import { useCommandCenterActions } from "@/command-center/provider";
import { hasActiveMessageSubmission } from "@/composer/submission/model";
import { useToast } from "@/contexts/toast-context";
import type { AgentScreenReadySyncState } from "@/hooks/use-agent-screen-state-machine";
import {
  selectAgentTimelineState,
  useSessionStore,
  useSessionStreamStore,
} from "@/stores/session-store";
import { useRewindAgentMutation } from "./use-rewind-agent-mutation";
import {
  getRewindCommandItems,
  isPromptInActiveSegment,
  isRewindableMessage,
} from "./use-rewind-capabilities";

export function RewindCommandCenterRegistration({
  serverId,
  agentId,
  capabilities,
  timelineSync,
  enabled,
}: {
  serverId: string;
  agentId: string;
  capabilities: AgentCapabilityFlags | null | undefined;
  timelineSync: AgentScreenReadySyncState | null;
  enabled: boolean;
}) {
  const { t } = useTranslation();
  const toast = useToast();
  const canSelectLatestMessage = enabled && timelineSync?.status === "idle";
  const client = useSessionStore((state) => state.sessions[serverId]?.client);
  const message = useSessionStreamStore((state) => {
    const session = state.sessions[serverId];
    if (
      !canSelectLatestMessage ||
      !session ||
      hasActiveMessageSubmission(session.messageSubmissions.get(agentId))
    ) {
      return undefined;
    }
    const timeline = selectAgentTimelineState(session, agentId);
    if (timeline.status !== "synced" || timeline.newer === "available") {
      return undefined;
    }
    const candidate =
      session.agentStreamHead.get(agentId)?.findLast((item) => item.kind === "user_message") ??
      timeline.items.findLast((item) => item.kind === "user_message");
    if (
      !candidate ||
      !isPromptInActiveSegment(candidate.timelineCursor, timeline.range?.activeSegmentStartSeq)
    ) {
      return undefined;
    }
    return candidate;
  });
  const { rewindAgent, isPending } = useRewindAgentMutation({
    serverId,
    agentId,
    client,
    messageId: message?.messageId,
    images: message?.images,
    attachments: message?.attachments,
  });
  const actions = useMemo<CommandCenterContribution[]>(() => {
    if (!message || !isRewindableMessage(message.messageId, message.text.trim().length > 0))
      return [];
    return getRewindCommandItems(capabilities, t).map((item, rank) => ({
      id: `rewind:${item.mode}`,
      group: "rewind",
      groupRank: 1.5,
      rank,
      visibility: "query",
      // Everyday words such as "last", "chat" or "answer" look for a chat, not for this. The
      // explaining line holds them, so it is not searched either.
      keywords: ["rewind"],
      presentation: {
        kind: "action",
        title: item.label,
        subtitle: item.description,
        searchSubtitle: false,
        icon: getCommandCenterIcon(Undo2),
      },
      run: async () => {
        let dismiss: (() => void) | undefined;
        try {
          await rewindAgent({
            mode: item.mode,
            rewoundText: message.text,
            description: item.description,
            onStart: () => {
              dismiss = toast.show(`${item.label}…`, { durationMs: null });
            },
          });
        } catch {
          // The mutation reports the failure through the app toast.
        } finally {
          dismiss?.();
        }
      },
    }));
  }, [capabilities, message, rewindAgent, t, toast]);

  useCommandCenterActions({
    sourceId: `rewind:${serverId}:${agentId}`,
    enabled: canSelectLatestMessage && Boolean(client) && !isPending,
    actions,
  });
  return null;
}
