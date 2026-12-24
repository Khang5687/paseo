import { useTranslation } from "react-i18next";
import type { DismissToast, ToastApi } from "@/components/toast-host";
import { ActionUndoToast } from "@/components/ui/action-undo-toast";

const DETACHED_TOAST_DURATION_MS = 8_000;

function AgentDetachedToast({ onOpen }: { onOpen: () => void }) {
  const { t } = useTranslation();
  return (
    <ActionUndoToast
      message={t("consequences.detached")}
      undoLabel={t("consequences.openChat")}
      undoTestID="agent-detached-toast-open"
      onUndo={onOpen}
    />
  );
}

export function showAgentDetachedToast(toast: ToastApi, onOpen: () => void): DismissToast {
  return toast.show(<AgentDetachedToast onOpen={onOpen} />, {
    variant: "default",
    layout: "action",
    durationMs: DETACHED_TOAST_DURATION_MS,
    testID: "agent-detached-toast",
  });
}
