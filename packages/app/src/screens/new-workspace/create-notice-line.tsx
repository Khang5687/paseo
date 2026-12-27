import { useMemo, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "@/components/ui/alert";
import type { CreateNotice } from "./create-notice";

/** `CreateNotice` in words, above the message box. */
export function CreateNoticeLine({
  notice,
  host,
  onCancel,
}: {
  notice: CreateNotice;
  host: string;
  /** Takes back a chat that waits for the host; null when there is none to take back. */
  onCancel: (() => void) | null;
}): ReactElement {
  const { t } = useTranslation();
  const isWaiting = notice.kind === "waitsForHost";
  const cancel = useMemo(
    () =>
      isWaiting && onCancel
        ? { label: t("common.actions.cancel"), onPress: onCancel, testID: "create-notice-cancel" }
        : null,
    [isWaiting, onCancel, t],
  );
  return (
    <Alert
      variant={notice.kind === "modelGone" ? "info" : "warning"}
      size="sm"
      description={t(`newWorkspace.createNotice.${notice.kind}`, { ...notice, host })}
      testID={`create-notice-${notice.kind}`}
      role="status"
      action={cancel}
    />
  );
}
