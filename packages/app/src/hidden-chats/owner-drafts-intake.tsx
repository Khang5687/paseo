import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { agentComposer } from "@/composer/agent-composer";
import { useToast } from "@/contexts/toast-context";
import { useHostFeature } from "@/runtime/host-features";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { buildDraftStoreKey } from "@/stores/draft-keys";
import { useDraftStore } from "@/stores/draft-store";
import { useSessionStore } from "@/stores/session-store";
import type { AgentOwnerDraft } from "@getpaseo/protocol/hidden-chats/schemas";
import { appendOwnerDrafts, OwnerDraftIntake } from "./owner-drafts";

// One per device: a chat's composer can mount in more than one pane, and remount.
const intake = new OwnerDraftIntake();

/**
 * Puts the drafts hidden chats left for this chat into its message box, after any text already
 * there, then tells the daemon they were taken (docs/hidden-chats.md). Nothing is sent: the owner
 * reads them and taps Send. Mounted with the chat's composer; renders nothing.
 *
 * `ready` is the composer's draft having been read in: the composer shows the saved draft once it
 * is, and text put in before that is overwritten on screen.
 *
 * COMPAT(ownerDrafts): hosts no longer write drafts since 2026-12-23, remove after 2027-06-23.
 */
export function OwnerDraftsIntake({
  serverId,
  agentId,
  ready,
}: {
  serverId: string;
  agentId: string;
  ready: boolean;
}): null {
  const { t } = useTranslation();
  const toast = useToast();
  const supported = useHostFeature(serverId, "hiddenChats");
  const drafts = useSessionStore(
    (state) => state.sessions[serverId]?.agents.get(agentId)?.ownerDrafts,
  );

  useEffect(() => {
    if (!supported || !ready) return;
    const chatKey = `${serverId}:${agentId}`;
    const fresh = intake.claim(chatKey, drafts);
    if (fresh.length === 0) return;
    putInMessageBox({ serverId, agentId, drafts: fresh })
      .then(
        () => takeFromHost({ serverId, agentId, drafts: fresh }),
        (error: unknown) => {
          intake.release(
            chatKey,
            fresh.map((draft) => draft.id),
          );
          throw error;
        },
      )
      .catch((error: unknown) => {
        toast.error(
          t("hiddenChats.draftsFailed", {
            message: error instanceof Error ? error.message : String(error),
          }),
        );
      });
  }, [agentId, drafts, ready, serverId, supported, t, toast]);

  return null;
}

async function putInMessageBox(input: {
  serverId: string;
  agentId: string;
  drafts: readonly AgentOwnerDraft[];
}): Promise<void> {
  const draftKey = buildDraftStoreKey({ serverId: input.serverId, agentId: input.agentId });
  const store = useDraftStore.getState();
  // A saved draft in an older format is read in first, so the box keeps its text.
  await store.hydrateDraftInput({ draftKey });
  // Typing reaches the draft store a frame late; take what is in the box right now.
  store.flushDraftText(draftKey);
  const composer = agentComposer(input.serverId, input.agentId);
  composer.setPrompt(appendOwnerDrafts(composer.getState().prompt, input.drafts));
}

async function takeFromHost(input: {
  serverId: string;
  agentId: string;
  drafts: readonly AgentOwnerDraft[];
}): Promise<void> {
  const client = getHostRuntimeStore().getClient(input.serverId);
  if (!client) throw new Error("The host is not connected.");
  await client.takeAgentOwnerDrafts(
    input.agentId,
    input.drafts.map((draft) => draft.id),
  );
}
