import { useCallback, useEffect, useRef, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import type { GestureResponderEvent } from "react-native";
import { useStore } from "zustand";
import type { ComposerAttachment } from "@/attachments/types";
import { isWorkspaceAttachment } from "@/attachments/workspace-attachment-utils";
import { buildWorkspaceAttachmentScopeKey } from "@/attachments/workspace-attachments-store";
import type { DismissToast, ToastApi } from "@/components/toast-host";
import { ActionUndoToast } from "@/components/ui/action-undo-toast";
import { agentComposer } from "@/composer/agent-composer";
import { holdsFilesOfItsHost, moveDraft, type WorkspaceQuotes } from "@/composer/draft/move-draft";
import { useToast } from "@/contexts/toast-context";
import { dictationStore, selectDictation } from "@/dictation";
import { hostAwayText } from "@/hosts/use-say-host-away";
import { useKeyedState } from "@/hooks/use-keyed-state";
import { useStableEvent } from "@/hooks/use-stable-event";
import { getHostRuntimeStore, isHostRuntimeConnected } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { toErrorMessage } from "@/utils/error-messages";
import type { SubagentRecipient } from "./use-recipient";

const UNDO_WINDOW_MS = 8_000;

/** Behind the last word: an offset is clamped to the text the box shows by then. */
const AT_THE_END = { start: Number.MAX_SAFE_INTEGER, end: Number.MAX_SAFE_INTEGER };

/** Opens a chat with the cursor in its box. The words are there even when the cursor is not. */
function openBox(serverId: string, agentId: string): void {
  agentComposer(serverId, agentId)
    .focus({ selection: AT_THE_END })
    .catch(() => undefined);
}

function isArchived(serverId: string, agentId: string): boolean {
  const session = useSessionStore.getState().sessions[serverId];
  const agent = session?.agents.get(agentId) ?? session?.agentDetails.get(agentId);
  return agent?.archivedAt != null;
}

function MovedToast({ name, onUndo }: { name: string; onUndo: () => void }) {
  const { t } = useTranslation();
  return (
    <ActionUndoToast
      message={t("subagents.recipient.moved", { name })}
      undoLabel={t("btw.undoClose")}
      undoTestID="move-to-parent-undo"
      onUndo={onUndo}
    />
  );
}

function showMovedToast(toast: ToastApi, name: string, onUndo: () => void): DismissToast {
  return toast.show(<MovedToast name={name} onUndo={onUndo} />, {
    layout: "action",
    durationMs: UNDO_WINDOW_MS,
    testID: "move-to-parent-toast",
  });
}

/**
 * The way out for a message that was meant for the main agent: `move` takes the unsent message to
 * the parent's box and opens that chat. A photo still loading and a voice text still being written
 * are part of the message, so the move waits for them, and stays off when one of them fails.
 * `move` is null while a failed recording asks what to do with it.
 */
export function useMoveToParent({
  serverId,
  agentId,
  workspaceId,
  cwd,
  recipient,
  attachments,
  isAttaching,
  attachFailures,
  dictationKey,
  finishWord,
  onMoved,
}: {
  serverId: string;
  agentId: string;
  workspaceId: string | null;
  cwd: string;
  recipient: SubagentRecipient | null;
  /** What the box shows, with the quotes of its workspace he did not take out. */
  attachments: readonly ComposerAttachment[];
  /** A photo or file of this message is still on its way into the box. */
  isAttaching: boolean;
  /** How many photos and files did not make it into the box so far. */
  attachFailures: RefObject<number>;
  dictationKey: string;
  /** Resolves when the letter his keyboard still held is in the box. */
  finishWord: (pressedAt: number) => Promise<void>;
  onMoved: () => void;
}): { move: ((event: GestureResponderEvent) => void) | null; isWaiting: boolean } {
  const { t } = useTranslation();
  const toast = useToast();
  // Leaving the chat forgets the press.
  const [isWaiting, setIsWaiting] = useKeyedState(`${serverId}:${agentId}`, false);
  const voice = useStore(
    dictationStore,
    (state) => selectDictation(state, recipient ? dictationKey : null).status.kind,
  );
  const isWriting = voice === "recording" || voice === "paused" || voice === "uploading";
  const needsHim = voice === "failed" || voice === "empty";
  const press = useRef({ failures: 0, lastWord: Promise.resolve(), parent: recipient?.parent });

  const run = useStableEvent(async () => {
    const parent = recipient?.parent;
    if (!parent || attachFailures.current !== press.current.failures) return;
    await press.current.lastWord;
    const name = parent.name ?? t("subagents.recipient.parent");
    if (!isHostRuntimeConnected(getHostRuntimeStore().getSnapshot(parent.serverId))) {
      toast.error(hostAwayText(t, parent.serverId));
      return;
    }
    const from = { serverId, agentId };
    if (parent.serverId !== serverId && holdsFilesOfItsHost(from)) {
      toast.error(t("subagents.recipient.filesStay", { name }));
      return;
    }
    const quoted = attachments.filter(isWorkspaceAttachment);
    const quotes: WorkspaceQuotes = {
      attachments: quoted,
      fromScopeKey: buildWorkspaceAttachmentScopeKey({ serverId, workspaceId, cwd }),
      toScopeKey: buildWorkspaceAttachmentScopeKey(parent),
    };
    const quotesMove = quoted.length > 0 && quotes.fromScopeKey !== quotes.toScopeKey;
    // Review comments are a view of the changes in their own workspace.
    if (quotesMove && quoted.some(({ kind }) => kind === "review")) {
      toast.error(t("subagents.recipient.reviewStays", { name }));
      return;
    }
    const undo = await moveDraft({
      from,
      to: parent,
      fromCwd: parent.cwd === cwd ? null : cwd,
      quotes: quotesMove ? quotes : null,
    });
    openBox(parent.serverId, parent.agentId);
    if (!undo) return;
    onMoved();
    const dismiss = showMovedToast(toast, name, () => {
      dismiss();
      if (isArchived(serverId, agentId)) {
        toast.error(t("subagents.recipient.undoArchived", { name }));
        return;
      }
      undo();
      openBox(serverId, agentId);
    });
  });

  const sayParentGone = useStableEvent(() => {
    const { parent } = press.current;
    if (!parent) return;
    if (!isHostRuntimeConnected(getHostRuntimeStore().getSnapshot(parent.serverId))) {
      toast.error(hostAwayText(t, parent.serverId));
      return;
    }
    // Otherwise he made the subagent an agent of its own, and its line is gone too.
    if (!isArchived(parent.serverId, parent.agentId)) return;
    const name = parent.name ?? t("subagents.recipient.parent");
    toast.error(t("subagents.recipient.parentArchived", { name }));
  });

  const hasParent = recipient?.parent != null;
  useEffect(() => {
    if (!isWaiting) return;
    // A recording that failed asks him what to do with it, and a parent that went away has no box.
    if (!needsHim && hasParent && (isWriting || isAttaching)) return;
    setIsWaiting(false);
    if (!hasParent) sayParentGone();
    if (needsHim || !hasParent) return;
    run().catch((error: unknown) => toast.error(toErrorMessage(error)));
  }, [
    hasParent,
    isAttaching,
    isWaiting,
    isWriting,
    needsHim,
    run,
    sayParentGone,
    setIsWaiting,
    toast,
  ]);

  const move = useCallback(
    (event: GestureResponderEvent) => {
      press.current = {
        failures: attachFailures.current,
        lastWord: finishWord(event.timeStamp),
        parent: recipient?.parent,
      };
      if (voice === "recording" || voice === "paused") {
        void dictationStore.confirm(dictationKey, { autoSend: false });
      } else {
        dictationStore.keepInBox(dictationKey);
      }
      setIsWaiting(true);
    },
    [attachFailures, dictationKey, finishWord, recipient, setIsWaiting, voice],
  );

  return { move: needsHim ? null : move, isWaiting };
}
