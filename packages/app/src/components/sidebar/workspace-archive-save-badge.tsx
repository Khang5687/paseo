import { memo } from "react";
import { useTranslation } from "react-i18next";
import { WorkspaceRowBadgeView } from "@/components/sidebar/workspace-row-badge";

/**
 * Save before archive on a row (docs/save-before-archive.md): "Saving…" while the host waits for
 * the chats' RETIRE replies, "Not saved" when it kept the workspace. A main agent's handover reads
 * "Handing over…", "Not handed over", or "Handed over" while other chats still work there. Nothing
 * when idle.
 */
export const WorkspaceArchiveSaveBadge = memo(function WorkspaceArchiveSaveBadge({
  status,
  handoverDone,
  reason,
  testID,
}: {
  status: "saving" | "failed" | null;
  /** Null when the chats are saved, not handed over. */
  handoverDone: boolean | null;
  reason: string | null;
  testID?: string;
}) {
  const { t } = useTranslation();
  if (status === null) return null;
  let label = status === "saving" ? t("saveBeforeArchive.saving") : t("saveBeforeArchive.notSaved");
  if (handoverDone === true) label = t("saveBeforeArchive.handedOver");
  else if (handoverDone === false) {
    label =
      status === "saving"
        ? t("saveBeforeArchive.handingOver")
        : t("saveBeforeArchive.notHandedOver");
  }
  return (
    <WorkspaceRowBadgeView
      icon={null}
      label={label}
      tone={status === "saving" || handoverDone === true ? "info" : "warning"}
      accessibilityLabel={reason ? `${label}: ${reason}` : label}
      testID={testID}
    />
  );
});
