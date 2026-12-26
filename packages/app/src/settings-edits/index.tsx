import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useToast } from "@/contexts/toast-context";
import { i18n } from "@/i18n/i18next";
import { confirmDialog } from "@/utils/confirm-dialog";
import { createSettingsEdits, type SettingsEdit } from "./model";

/** Asks before typed words are thrown away. */
export function askToDiscard(): Promise<boolean> {
  return confirmDialog({
    title: i18n.t("settingsHelp.unsaved.title"),
    message: i18n.t("settingsHelp.unsaved.message"),
    confirmLabel: i18n.t("settingsHelp.unsaved.discard"),
    cancelLabel: i18n.t("settingsHelp.unsaved.keep"),
    destructive: true,
  });
}

const edits = createSettingsEdits(askToDiscard);

export const peekSettingsEdit = edits.peek;
export const dropSettingsEdit = edits.drop;

/** What the Settings screen asks before it leaves a page with an open editor. */
export type SettingsLeaveGuard = Pick<
  SettingsEdit<unknown>,
  "isDirty" | "confirmDiscard" | "subscribeDirty"
>;

type RegisterSettingsLeaveGuard = (guard: SettingsLeaveGuard | null) => void;

const LeaveGuardContext = createContext<RegisterSettingsLeaveGuard>(() => {});

export function SettingsLeaveGuardProvider({
  register,
  children,
}: {
  register: RegisterSettingsLeaveGuard;
  children: ReactNode;
}) {
  return <LeaveGuardContext.Provider value={register}>{children}</LeaveGuardContext.Provider>;
}

/** An open settings editor: its value, and the question asked before the value can be lost. */
export function useSettingsEdit<Value>(key: string, saved: Value) {
  const [edit] = useState(() => edits.open(key, saved));
  const [value, setValue] = useState(edit.read);
  const hasChanges = useSyncExternalStore(edit.subscribeDirty, edit.isDirty, edit.isDirty);
  const register = useContext(LeaveGuardContext);
  const toast = useToast();

  useEffect(() => {
    register(edit);
    return () => register(null);
  }, [edit, register]);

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
    settle: edit.settle,
    confirmDiscard,
  };
}
