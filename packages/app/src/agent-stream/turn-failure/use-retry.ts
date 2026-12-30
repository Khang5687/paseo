import { useCallback, useState } from "react";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { acquireUserMessageImage } from "@/attachments/daemon-uploaded-image";
import { composeRewoundAttachments } from "@/components/rewind/composer-restore";
import { dispatchComposerAgentMessage } from "@/composer/actions";
import { resolveComposerAttachmentSubmitFormat } from "@/composer/attachments/submit";
import { createComposerOutbox } from "@/composer/outbox";
import {
  createMessageDeliveryCheck,
  getResendClient,
} from "@/composer/submission/host-delivery-check";
import { createMessageSubmissionWriter } from "@/composer/submission/writer";
import { useToast } from "@/contexts/toast-context";
import { hostSupportsFeature } from "@/runtime/host-features";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { useSessionStore, useSessionStreamStore } from "@/stores/session-store";
import type { StreamItem, UserMessageItem } from "@/types/stream";
import { findRetryMessage, sendFromQueue } from "./retry";

const NO_ITEMS: readonly StreamItem[] = [];

/**
 * Messages that were sent again. The to-send list has the second try from then on: it goes out, or
 * its words go back to the box. A second button here would send them twice.
 */
const useSentAgain = create<{ ids: ReadonlySet<string>; add: (id: string) => void }>()((set) => ({
  ids: new Set(),
  add: (id) => set((state) => ({ ids: new Set(state.ids).add(id) })),
}));

interface RetryTarget {
  serverId: string;
  agentId: string;
  failureId: string;
}

async function sendAgain(
  client: DaemonClient,
  target: RetryTarget,
  message: UserMessageItem,
): Promise<void> {
  const { serverId, agentId } = target;
  const { serverInfo } = useSessionStore.getState().sessions[serverId] ?? {};
  if (
    hostSupportsFeature(serverInfo, "agentMessageQueue") &&
    (await sendFromQueue(client, agentId, message))
  ) {
    return;
  }
  const images = await Promise.all(
    (message.images ?? []).map((image) => acquireUserMessageImage({ image, client, serverId })),
  );
  await dispatchComposerAgentMessage({
    client,
    agentId,
    text: message.text,
    attachments: composeRewoundAttachments({ ...message, images }),
    attachmentSubmitFormat: resolveComposerAttachmentSubmitFormat({
      supportsForgeAttachments: hostSupportsFeature(serverInfo, "forgeSearch"),
    }),
    submission: createMessageSubmissionWriter(serverId),
    outbox: createComposerOutbox(serverId, agentId, {
      onListed: () => useSentAgain.getState().add(message.id),
      // The chat or the line above the box says why.
      onReturned: () => {},
    }),
    checkDelivery: createMessageDeliveryCheck(serverId, agentId),
    resendClient: () => getResendClient(serverId),
  });
}

/** Sends the message a failed turn answered again. `retry` is null when there is none to send. */
export function useTurnRetry(target: RetryTarget): {
  retry: (() => void) | null;
  isSending: boolean;
} {
  const { serverId, agentId, failureId } = target;
  const { t } = useTranslation();
  const toast = useToast();
  const [isSending, setIsSending] = useState(false);
  const message = useSessionStreamStore((state) => {
    const session = state.sessions[serverId];
    return findRetryMessage({
      tail: session?.agentStreamTail.get(agentId) ?? NO_ITEMS,
      head: session?.agentStreamHead.get(agentId) ?? NO_ITEMS,
      failureId,
    });
  });
  const isSentAgain = useSentAgain((state) => message !== null && state.ids.has(message.id));
  const retry = useCallback(async () => {
    if (!message) return;
    const client = getHostRuntimeStore().getClient(serverId);
    if (!client) {
      toast.error(t("agentStream.failure.retryFailed"));
      return;
    }
    setIsSending(true);
    try {
      await sendAgain(client, { serverId, agentId, failureId }, message);
    } catch {
      toast.error(t("agentStream.failure.retryFailed"));
    } finally {
      setIsSending(false);
    }
  }, [agentId, failureId, message, serverId, t, toast]);
  return { retry: message && !isSentAgain ? retry : null, isSending };
}
