import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";
import { useEditorUnsavedChanges } from "@/components/settings/unsaved-changes";
import { useToast } from "@/contexts/toast-context";
import { i18n } from "@/i18n/i18next";
import { confirmDialog } from "@/utils/confirm-dialog";
import { createSettingsEdits } from "./model";

const discardQuestion = (t: (key: string) => string) => ({
  title: t("settingsHelp.unsaved.title"),
  message: t("settingsHelp.unsaved.message"),
  confirmLabel: t("settingsHelp.unsaved.discard"),
  cancelLabel: t("settingsHelp.unsaved.keep"),
});

/** Asks before typed words are thrown away. */
export function askToDiscard(): Promise<boolean> {
  return confirmDialog({ ...discardQuestion((key) => i18n.t(key)), destructive: true });
}

const edits = createSettingsEdits(askToDiscard);

export const peekSettingsEdit = edits.peek;
export const dropSettingsEdit = edits.drop;

/** An open settings editor: its value, and the question asked before the value can be lost. */
export function useSettingsEdit<Value>(key: string, saved: Value) {
  const [edit] = useState(() => edits.open(key, saved));
  const [value, setValue] = useState(edit.read);
  const hasChanges = useSyncExternalStore(edit.subscribeDirty, edit.isDirty, edit.isDirty);
  const wouldLoseWords = useSyncExternalStore(
    edit.subscribeDirty,
    edit.wouldLoseWords,
    edit.wouldLoseWords,
  );
  const { t } = useTranslation();
  const toast = useToast();

  const discard = useCallback(() => {
    edit.discard();
    setValue(edit.read());
  }, [edit]);
  useEditorUnsavedChanges({ isDirty: wouldLoseWords, ...discardQuestion(t), onDiscard: discard });

  const isOpen = useRef(true);
  useEffect(() => {
    isOpen.current = true;
    return () => {
      isOpen.current = false;
    };
  }, []);

  /** An open editor shows the reason itself. Once he has left it, `message` reaches him here. */
  const saveFailed = useCallback(
    (message: string) => {
      edit.saveFailed();
      if (!isOpen.current) toast.error(message);
    },
    [edit, toast],
  );

  const change = useCallback(
    (next: Value) => {
      edit.change(next);
      setValue(next);
    },
    [edit],
  );

  const settle = useCallback(
    (stored: Value, draft?: Value) => {
      edit.settle(stored, draft);
      setValue(edit.read());
    },
    [edit],
  );

  const confirmDiscard = useCallback(async () => {
    const discarded = await edit.confirmDiscard();
    if (discarded) setValue(edit.read());
    return discarded;
  }, [edit]);

  return {
    value,
    hasChanges,
    read: edit.read,
    change,
    saveStarted: edit.saveStarted,
    saveFailed,
    settle,
    confirmDiscard,
  };
}
