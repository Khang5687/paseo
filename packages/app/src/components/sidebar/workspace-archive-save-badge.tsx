import { memo } from "react";
import { useTranslation } from "react-i18next";
import { WorkspaceRowBadgeView } from "@/components/sidebar/workspace-row-badge";

/**
 * Save before archive on a row (docs/save-before-archive.md): "Saving…" while the host waits for
 * the chats' RETIRE replies, "Not saved" when it kept the workspace. Nothing when idle.
 */
export const WorkspaceArchiveSaveBadge = memo(function WorkspaceArchiveSaveBadge({
  status,
  reason,
  testID,
}: {
  status: "saving" | "failed" | null;
  reason: string | null;
  testID?: string;
}) {
  const { t } = useTranslation();
  if (status === null) return null;
  const label =
    status === "saving" ? t("saveBeforeArchive.saving") : t("saveBeforeArchive.notSaved");
  return (
    <WorkspaceRowBadgeView
      icon={null}
      label={label}
      tone={status === "saving" ? "info" : "warning"}
      accessibilityLabel={reason ? `${label}: ${reason}` : label}
      testID={testID}
    />
  );
});
