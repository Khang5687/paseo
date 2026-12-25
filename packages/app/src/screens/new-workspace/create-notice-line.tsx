import type { ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "@/components/ui/alert";
import type { CreateNotice } from "./create-notice";

/** `CreateNotice` in words, above the message box. */
export function CreateNoticeLine({
  notice,
  host,
}: {
  notice: CreateNotice;
  host: string;
}): ReactElement {
  const { t } = useTranslation();
  return (
    <Alert
      variant={notice.kind === "modelGone" ? "info" : "warning"}
      size="sm"
      description={t(`newWorkspace.createNotice.${notice.kind}`, { ...notice, host })}
      testID={`create-notice-${notice.kind}`}
      role="status"
    />
  );
}
