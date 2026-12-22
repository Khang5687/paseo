import { useCallback, useMemo, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { withUnistyles } from "react-native-unistyles";
import Camera from "lucide-react-native/icons/camera";
import type { ActiveTurnBehavior } from "@getpaseo/protocol/messages";
import { dispatchComposerAgentMessage } from "@/composer/actions";
import { resolveSendNowBehavior } from "@/composer/input/state";
import { useComposerPillBody } from "@/composer/pill-styles";
import { photoEditorAvailable } from "@/composer/photo-editor/photo-editor";
import { createMessageSubmissionWriter } from "@/composer/submission/writer";
import { PILL_ICON_SIZE, Pill } from "@/components/ui/pill";
import { useToast } from "@/contexts/toast-context";
import { useAppSettings } from "@/hooks/use-settings";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import type { Theme } from "@/styles/theme";
import { forgetShowMe, noteShowMeAsked } from "./session";

/**
 * What Show me sends. The second sentence is for the app: only a Markdown image in the reply shows
 * as a picture the editor can open.
 */
export const SHOW_ME_MESSAGE =
  "Take a screenshot of what you built and send it. Show it in your reply as a Markdown image.";

/** Sends Show me to a chat; its answer's first picture then opens in the editor by itself. */
export async function askShowMe(input: {
  serverId: string;
  agentId: string;
  activeTurnBehavior: ActiveTurnBehavior;
}): Promise<void> {
  const client = getHostRuntimeStore().getClient(input.serverId);
  if (!client) throw new Error("The host is not connected.");
  noteShowMeAsked(input.serverId, input.agentId, Date.now());
  try {
    await dispatchComposerAgentMessage({
      client,
      agentId: input.agentId,
      text: SHOW_ME_MESSAGE,
      attachments: [],
      submission: createMessageSubmissionWriter(input.serverId),
      activeTurnBehavior: input.activeTurnBehavior,
    });
  } catch (error) {
    forgetShowMe(input.serverId, input.agentId);
    throw error;
  }
}

/** True when the agent has stopped and its last word is a reply, not your message or a tool. */
function selectAgentDone(
  state: ReturnType<typeof useSessionStore.getState>,
  serverId: string,
  agentId: string,
): boolean {
  const session = state.sessions[serverId];
  if (!session) return false;
  if (session.agents.get(agentId)?.status !== "idle") return false;
  const head = session.agentStreamHead.get(agentId);
  const items = head && head.length > 0 ? head : session.agentStreamTail.get(agentId);
  return items?.[items.length - 1]?.kind === "assistant_message";
}

/**
 * The Show me chip for a chat's message box: there while the agent is done with a reply, gone once
 * you send anything. Only where the photo editor exists.
 */
export function useShowMeChip(input: {
  serverId: string;
  agentId: string;
  enabled: boolean;
}): ReactElement | null {
  const { serverId, agentId } = input;
  const done = useSessionStore((state) => selectAgentDone(state, serverId, agentId));
  const shown = photoEditorAvailable && input.enabled && done;
  return useMemo(
    () => (shown ? <ShowMeChip serverId={serverId} agentId={agentId} /> : null),
    [agentId, serverId, shown],
  );
}

const ThemedCamera = withUnistyles(Camera);
const iconMutedMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const SHOW_ME_ICON = <ThemedCamera size={PILL_ICON_SIZE} uniProps={iconMutedMapping} />;

export function ShowMeChip({
  serverId,
  agentId,
}: {
  serverId: string;
  agentId: string;
}): ReactElement {
  const { t } = useTranslation();
  const toast = useToast();
  const { settings } = useAppSettings();
  const pillBody = useComposerPillBody();
  const [sending, setSending] = useState(false);
  const handlePress = useCallback(() => {
    setSending(true);
    askShowMe({ serverId, agentId, activeTurnBehavior: resolveSendNowBehavior(settings) })
      .catch((error: unknown) => {
        console.warn("[markup] Show me failed", error);
        toast.error(t("markup.showMeFailed"));
      })
      .finally(() => setSending(false));
  }, [agentId, serverId, settings, t, toast]);
  return (
    <Pill
      icon={SHOW_ME_ICON}
      label={t("markup.showMe")}
      accessibilityRole="button"
      accessibilityLabel={t("markup.showMeHint")}
      disabled={sending}
      onPress={handlePress}
      style={pillBody}
      testID="show-me-chip"
    />
  );
}
