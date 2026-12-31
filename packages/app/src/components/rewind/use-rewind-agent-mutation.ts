import type { AttachmentMetadata } from "@/attachments/types";
import { acquireUserMessageImage } from "@/attachments/daemon-uploaded-image";
import type { UserMessageImageAttachment, UserMessageItem } from "@/types/stream";
import { planTimelineTailFetch } from "@/timeline/timeline-sync-plan";
import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useIsMutating, useMutation, useQueryClient } from "@tanstack/react-query";
import { useToast } from "@/contexts/toast-context";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import type { RewindMode } from "./use-rewind-capabilities";
import { useRewindComposerRestore } from "./composer-restore";
import { confirmRewind } from "./rewind-confirm";
import { useSessionStore } from "@/stores/session-store";
import { shouldRestoreComposerForRewindMode } from "./rewind-mode";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useSentMessageImagesStore } from "@/stores/sent-message-images-store";
import { hostSupportsFeature } from "@/runtime/host-features";

interface UseRewindAgentMutationInput {
  serverId?: string;
  agentId?: string;
  messageId?: string;
  clientMessageId?: string;
  client?: DaemonClient | null;
  images: readonly UserMessageImageAttachment[] | undefined;
  attachments: UserMessageItem["attachments"];
}

interface RewindAgentInput {
  mode: RewindMode;
  rewoundText: string;
  /**
   * What the rewind does, for a caller that does not show the message it goes back to. The rewind
   * then always asks first, in these words.
   */
  description?: string;
  /** Runs once the user agreed to what the rewind stops, just before it starts. */
  onStart?: () => void;
}

function rewindKey(serverId?: string, agentId?: string) {
  return ["agent-rewind", serverId, agentId];
}

export function useIsRewinding(serverId?: string, agentId?: string) {
  return useIsMutating({ mutationKey: rewindKey(serverId, agentId), exact: true }) > 0;
}

export function useRewindAgentMutation(input: UseRewindAgentMutationInput): {
  rewindAgent: (input: RewindAgentInput) => Promise<void>;
  isPending: boolean;
} {
  const toast = useToast();
  const { t } = useTranslation();
  const composerRestore = useRewindComposerRestore();
  const queryClient = useQueryClient();
  const mutationKey = useMemo(
    () => rewindKey(input.serverId, input.agentId),
    [input.serverId, input.agentId],
  );
  const isPending = useIsRewinding(input.serverId, input.agentId);
  const { mutateAsync } = useMutation({
    mutationKey,
    mutationFn: async ({ mode, rewoundText }: RewindAgentInput) => {
      if (!input.client || !input.agentId || !input.messageId) {
        throw new Error(t("common.errors.daemonClientUnavailable"));
      }
      const client = input.client;
      const restore = composerRestore && shouldRestoreComposerForRewindMode(mode);
      let images: PromiseSettledResult<AttachmentMetadata>[] = [];
      if (restore) {
        const reads = (input.images ?? []).map((image) =>
          acquireUserMessageImage({ image, client, serverId: input.serverId }),
        );
        images = await Promise.allSettled(reads);
      }
      await client.rewindAgent(input.agentId, input.messageId, mode);
      // COMPAT(timelineRewindOperations): added in v0.18.0, remove after 2027-05-25. A daemon with
      // the feature delivers the rewind on the live timeline; an older one replaced the timeline
      // and this client has to read it again.
      const appliesLive =
        input.serverId !== undefined &&
        hostSupportsFeature(
          useSessionStore.getState().sessions[input.serverId]?.serverInfo,
          "timelineRewindOperations",
        );
      if (mode !== "files" && !appliesLive) {
        const cursor = input.serverId
          ? useSessionStore
              .getState()
              .sessions[input.serverId]?.agentTimelineCursor.get(input.agentId)
          : undefined;
        if (!input.serverId) throw new Error(t("common.errors.daemonClientUnavailable"));
        await getHostRuntimeStore().fetchAgentTimeline(input.serverId, input.agentId, {
          ...planTimelineTailFetch(),
          ...(cursor ? { cursor: { epoch: cursor.epoch, seq: cursor.endSeq } } : {}),
        });
      }
      if (!restore) return null;
      return { text: rewoundText, images, attachments: input.attachments };
    },
    onSuccess: (draft) => {
      if (!draft) return;
      const images = draft.images.flatMap((result) =>
        result.status === "fulfilled" ? [result.value] : [],
      );
      const restored = composerRestore?.completeRewind({ ...draft, images }) ?? false;
      if (images.length < draft.images.length) toast.show(t("rewind.errors.missingImages"));
      // The composer draft owns the images now; drop the sent-message entry so GC can free
      // them if the draft is discarded. A composer that kept its own draft did not take them,
      // so the entry stays and GC keeps the only copy.
      if (restored && input.serverId && input.agentId) {
        const store = useSentMessageImagesStore.getState();
        for (const messageId of [input.messageId, input.clientMessageId]) {
          if (!messageId) continue;
          store.remove({ serverId: input.serverId, agentId: input.agentId, messageId });
        }
      }
    },
    onError: (error) => {
      toast.error(error instanceof Error ? error.message : t("rewind.errors.failed"));
    },
  });

  const { serverId, agentId } = input;
  const rewindAgent = useCallback(
    async (rewindInput: RewindAgentInput) => {
      const isRewinding = () => queryClient.isMutating({ mutationKey, exact: true }) > 0;
      if (isRewinding()) return;
      const { mode, description } = rewindInput;
      if (!(await confirmRewind({ serverId, agentId, mode, description }))) return;
      // Another rewind of this chat may have started while the question was open.
      if (isRewinding()) return;
      rewindInput.onStart?.();
      await mutateAsync(rewindInput);
    },
    [agentId, mutateAsync, mutationKey, queryClient, serverId],
  );

  return {
    rewindAgent,
    isPending,
  };
}
