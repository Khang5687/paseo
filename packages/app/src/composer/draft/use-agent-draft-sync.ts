import { useCallback, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { AgentDraftSnapshotSummary } from "@getpaseo/protocol/messages";
import { base64ToUint8Array } from "@/attachments/selected-file";
import { encodeAttachmentsForSend, persistAttachmentFromBytes } from "@/attachments/service";
import { useAppVisible } from "@/hooks/use-app-visible";
import { useHostFeatureAvailability } from "@/runtime/host-features";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { useDraftStore } from "@/stores/draft-store";
import {
  AgentDraftSyncController,
  createDraftBase,
  type DraftBase,
  type AgentDraftSyncLocal,
  type AgentDraftSyncMedia,
} from "@/composer/draft/agent-draft-sync";
import { lastSeenKey, useLastSeenStore } from "@/composer/last-seen/store";

const EMPTY_HISTORY: AgentDraftSnapshotSummary[] = [];

const draftSyncMedia: AgentDraftSyncMedia = {
  readImageBytes: async (metadata) => {
    const [encoded] = (await encodeAttachmentsForSend([metadata])) ?? [];
    if (!encoded) throw new Error("Image bytes are missing.");
    return base64ToUint8Array(encoded.data);
  },
  saveImage: ({ base64, mimeType, fileName }) =>
    persistAttachmentFromBytes({ bytes: base64ToUint8Array(base64), mimeType, fileName }),
};

// Per draft, for as long as the app is open: the sync stops each time the app leaves the screen.
const draftBases = new Map<string, DraftBase>();

function draftBaseOf(draftKey: string): DraftBase {
  const known = draftBases.get(draftKey);
  if (known) return known;
  const base = createDraftBase();
  draftBases.set(draftKey, base);
  return base;
}

export function createDraftStoreLocal(
  draftKey: string,
  showRemoteText: (text: string) => void,
): AgentDraftSyncLocal {
  const store = useDraftStore;
  return {
    read: () => {
      // On web, typed text reaches the store a frame later. Without it here, another device's
      // draft would look newer than the words just typed and replace them.
      store.getState().flushDraftText(draftKey);
      const record = store.getState().drafts[draftKey];
      if (!record) return null;
      return {
        input: record.input,
        lifecycle: record.lifecycle,
        version: record.version,
        updatedAt: record.updatedAt,
        synced: record.syncedVersion === record.version,
      };
    },
    subscribe: (listener) =>
      store.subscribe((state, previous) => {
        if (state.drafts[draftKey] !== previous.drafts[draftKey]) listener();
      }),
    apply: (input, updatedAt) => {
      store.getState().applySyncedDraftInput({ draftKey, draft: input, updatedAt });
      showRemoteText(input.text);
    },
    replace: (input) => {
      store.getState().saveDraftInput({ draftKey, draft: input });
      showRemoteText(input.text);
    },
    base: draftBaseOf(draftKey),
    markSynced: (version) => store.getState().markDraftSynced({ draftKey, version }),
    setImageUploadId: (imageId, uploadId) => {
      const current = store.getState().getDraftInput(draftKey);
      if (!current) return;
      store.getState().saveDraftInput({
        draftKey,
        draft: {
          ...current,
          attachments: current.attachments.map((attachment) =>
            attachment.kind === "image" && attachment.metadata.id === imageId
              ? { kind: "image", metadata: { ...attachment.metadata, uploadId } }
              : attachment,
          ),
        },
      });
    },
  };
}

export interface AgentDraftSync {
  /**
   * Earlier drafts this agent's composer lost, newest first. The ones last seen on this device
   * until the host answers, so its button is there when the chat is drawn.
   */
  history: AgentDraftSnapshotSummary[];
  /** Rejects while the host is away, since the words of a draft are only there. */
  restore: (snapshotId: string) => Promise<void>;
}

/**
 * Syncs an agent chat draft with the daemon while `enabled` (the chat is on screen)
 * and the app is visible. Hosts without `agentDraftSync` keep the draft on the device.
 */
export function useAgentDraftSync(input: {
  serverId: string;
  agentId: string;
  draftKey: string;
  enabled: boolean;
  showRemoteText: (text: string) => void;
}): AgentDraftSync {
  const { serverId, agentId, draftKey, enabled, showRemoteText } = input;
  const { t } = useTranslation();
  const client = useHostRuntimeClient(serverId);
  // Null until the host says what it can.
  const isSupported = useHostFeatureAvailability(serverId, "agentDraftSync");
  const isAppVisible = useAppVisible();
  const isActive = enabled && isSupported === true && isAppVisible && client !== null;
  const chatKey = lastSeenKey(serverId, agentId);
  const history = useLastSeenStore((state) => state.chats[chatKey]?.drafts) ?? EMPTY_HISTORY;
  const controllerRef = useRef<AgentDraftSyncController | null>(null);

  useEffect(() => {
    if (!isActive || !client) return;
    const controller = new AgentDraftSyncController({
      agentId,
      client,
      local: createDraftStoreLocal(draftKey, showRemoteText),
      media: draftSyncMedia,
      onHistory: (drafts) => useLastSeenStore.getState().save(chatKey, { drafts }),
    });
    controllerRef.current = controller;
    controller.start();
    return () => {
      controller.stop();
      if (controllerRef.current === controller) controllerRef.current = null;
    };
  }, [agentId, chatKey, client, draftKey, isActive, showRemoteText]);

  const restore = useCallback(
    async (snapshotId: string) => {
      const controller = controllerRef.current;
      if (!controller) throw new Error(t("workspace.terminal.hostDisconnected"));
      await controller.restore(snapshotId);
    },
    [t],
  );

  return { history: isSupported === false ? EMPTY_HISTORY : history, restore };
}
