import { useCallback, useEffect, useRef, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import type { GestureResponderEvent } from "react-native";
import { useStore } from "zustand";
import type { DismissToast, ToastApi } from "@/components/toast-host";
import { ActionUndoToast } from "@/components/ui/action-undo-toast";
import { agentComposer } from "@/composer/agent-composer";
import { holdsFilesOfItsHost, moveDraft } from "@/composer/draft/move-draft";
import { useToast } from "@/contexts/toast-context";
import { dictationStore, selectDictation } from "@/dictation";
import { hostAwayText } from "@/hosts/use-say-host-away";
import { useKeyedState } from "@/hooks/use-keyed-state";
import { useStableEvent } from "@/hooks/use-stable-event";
import { getHostRuntimeStore, isHostRuntimeConnected } from "@/runtime/host-runtime";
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
  cwd,
  recipient,
  isAttaching,
  attachFailures,
  dictationKey,
  finishWord,
}: {
  serverId: string;
  agentId: string;
  cwd: string;
  recipient: SubagentRecipient | null;
  /** A photo or file of this message is still on its way into the box. */
  isAttaching: boolean;
  /** How many photos and files did not make it into the box so far. */
  attachFailures: RefObject<number>;
  dictationKey: string;
  /** Resolves when the letter his keyboard still held is in the box. */
  finishWord: (pressedAt: number) => Promise<void>;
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
  const press = useRef({ failures: 0, lastWord: Promise.resolve() });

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
    const undo = await moveDraft({ from, to: parent, fromCwd: parent.worksElsewhere ? cwd : null });
    openBox(parent.serverId, parent.agentId);
    if (!undo) return;
    const dismiss = showMovedToast(toast, name, () => {
      dismiss();
      undo();
      openBox(serverId, agentId);
    });
  });

  const hasParent = recipient?.parent != null;
  useEffect(() => {
    if (!isWaiting) return;
    // A recording that failed asks him what to do with it, and a parent that went away has no box.
    if (needsHim || !hasParent) setIsWaiting(false);
    if (needsHim || !hasParent || isWriting || isAttaching) return;
    setIsWaiting(false);
    run().catch((error: unknown) => toast.error(toErrorMessage(error)));
  }, [hasParent, isAttaching, isWaiting, isWriting, needsHim, run, setIsWaiting, toast]);

  const move = useCallback(
    (event: GestureResponderEvent) => {
      press.current = {
        failures: attachFailures.current,
        lastWord: finishWord(event.timeStamp),
      };
      if (voice === "recording" || voice === "paused") {
        void dictationStore.confirm(dictationKey, { autoSend: false });
      }
      setIsWaiting(true);
    },
    [attachFailures, dictationKey, finishWord, setIsWaiting, voice],
  );

  return { move: needsHim ? null : move, isWaiting };
}
