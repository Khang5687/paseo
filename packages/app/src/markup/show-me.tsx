import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { withUnistyles } from "react-native-unistyles";
import Camera from "lucide-react-native/icons/camera";
import type { ActiveTurnBehavior } from "@getpaseo/protocol/messages";
import { dispatchComposerAgentMessage } from "@/composer/actions";
import type { AttachmentMenuItem } from "@/composer/input/input";
import { photoEditorAvailable } from "@/composer/photo-editor/photo-editor";
import { createMessageSubmissionWriter } from "@/composer/submission/writer";
import { useToast } from "@/contexts/toast-context";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useSessionStreamStore } from "@/stores/session-store";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import { recentShots } from "./pair";
import { forgetShowMe, noteShowMeAsked } from "./session";
import { useMarkupStore } from "./store";

/**
 * What Show me sends. The second sentence is for the app: only a Markdown image in the reply shows
 * as a picture the editor can open.
 */
export const SHOW_ME_MESSAGE =
  "Take a screenshot of what you built and send it. Show it in your reply as a Markdown image.";

/**
 * Added when you sent this chat a marked shot in the last day: only a picture of the same shape can
 * be compared with it.
 */
export const SAME_SCREEN_MESSAGE =
  "I marked a screenshot for you, so show that same screen at the same size. Then I can compare the two.";

/** Sends Show me to a chat; its answer's first picture then opens in the editor by itself. */
export async function askShowMe(input: {
  serverId: string;
  agentId: string;
  activeTurnBehavior: ActiveTurnBehavior;
}): Promise<void> {
  const client = getHostRuntimeStore().getClient(input.serverId);
  if (!client) throw new Error("The host is not connected.");
  const at = Date.now();
  const shots = recentShots(useMarkupStore.getState().photos, { ...input, at });
  noteShowMeAsked(input.serverId, input.agentId, at);
  try {
    await dispatchComposerAgentMessage({
      client,
      agentId: input.agentId,
      text: shots.length > 0 ? `${SHOW_ME_MESSAGE} ${SAME_SCREEN_MESSAGE}` : SHOW_ME_MESSAGE,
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
  state: ReturnType<typeof useSessionStreamStore.getState>,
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

const ThemedCamera = withUnistyles(Camera);
const iconMutedMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const SHOW_ME_ICON = <ThemedCamera size={ICON_SIZE.md} uniProps={iconMutedMapping} />;

/**
 * Show me in the message box's `+` menu: there while the agent is done with a reply, gone once you
 * send anything. Only where the photo editor exists. It sends at once, so it stays behind the menu:
 * one stray tap must not send. What you typed stays in the box.
 */
export function useShowMeMenuItem({
  serverId,
  agentId,
  activeTurnBehavior,
}: {
  serverId: string;
  agentId: string;
  activeTurnBehavior: ActiveTurnBehavior;
}): AttachmentMenuItem | null {
  const { t } = useTranslation();
  const toast = useToast();
  const done = useSessionStreamStore((state) => selectAgentDone(state, serverId, agentId));
  const shown = photoEditorAvailable && done;
  return useMemo(() => {
    if (!shown) return null;
    return {
      id: "show-me",
      label: t("markup.showMe"),
      description: t("markup.showMeHint"),
      icon: SHOW_ME_ICON,
      onSelect: () => {
        askShowMe({ serverId, agentId, activeTurnBehavior }).catch((error: unknown) => {
          console.warn("[markup] Show me failed", error);
          toast.error(t("markup.showMeFailed"));
        });
      },
    };
  }, [activeTurnBehavior, agentId, serverId, shown, t, toast]);
}
