import { useCallback, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { resolveFocusedChatTarget } from "@/composer/focused-chat-target";
import { useToast } from "@/contexts/toast-context";
import { useDraftStore } from "@/stores/draft-store";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { revealWorkspaceTab } from "@/workspace-tabs/navigation";
import type { WorkspaceRef } from "@/workspace/ref";
import { appendCodeNote, formatCodeNote, type CodeCircle, type CodeNoteTarget } from "./model";

/**
 * Puts the note at the end of the message box of the chat a file would attach to, and shows that
 * chat. Not sent: notes stack in the draft until the person sends. False when no chat is open.
 */
function addCodeNoteToChat(input: { workspace: WorkspaceRef; text: string }): boolean {
  const layout = useWorkspaceLayoutStore.getState().layoutByWorkspace[input.workspace.key];
  const chat = resolveFocusedChatTarget({ serverId: input.workspace.serverId, layout });
  if (!chat) return false;
  const drafts = useDraftStore.getState();
  // Text typed in the last frame may still be staged; the note goes after it.
  drafts.flushDraftText(chat.draftKey);
  const draft = drafts.getDraftInput(chat.draftKey)?.text ?? "";
  drafts.replaceDraftText({ draftKey: chat.draftKey, text: appendCodeNote(draft, input.text) });
  revealWorkspaceTab(input.workspace.key, chat.tabId);
  return true;
}

export interface CodeNoteFlow {
  /** The circled lines whose note box is open. */
  target: CodeNoteTarget | null;
  open: (target: CodeNoteTarget) => void;
  close: () => void;
  add: (note: string) => void;
  /** For the code view the lines are circled in. */
  circle: CodeCircle;
}

export function useCodeNote(workspace: WorkspaceRef): CodeNoteFlow {
  const { t } = useTranslation();
  const toast = useToast();
  const [target, setTarget] = useState<CodeNoteTarget | null>(null);
  const close = useCallback(() => setTarget(null), []);
  const add = useCallback(
    (note: string) => {
      if (!target) return;
      const text = formatCodeNote({ target, note });
      if (!addCodeNoteToChat({ workspace, text })) {
        toast.error(t("review.codeNote.noChat"));
        return;
      }
      setTarget(null);
    },
    [t, target, toast, workspace],
  );
  const open = target !== null;
  const circle = useMemo(() => ({ onCircle: setTarget, open }), [open]);
  return { target, open: setTarget, close, add, circle };
}
