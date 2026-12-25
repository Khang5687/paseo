import { useCallback, useSyncExternalStore, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { Alert } from "@/components/ui/alert";
import type { ComposerTextSource } from "@/composer/text-source";
import { useSessionStore } from "@/stores/session-store";

/**
 * A message sent while a request waits answers that request with no; the host turns it down so the
 * message reaches the agent. The green Send says none of that. A question is left out: there the
 * message is the answer.
 */
export function ComposerPermissionNote({
  serverId,
  agentId,
  text,
}: {
  serverId: string;
  agentId: string;
  text: ComposerTextSource;
}): ReactElement | null {
  const { t } = useTranslation();
  const isWaiting = useSessionStore((state) => {
    const waiting = state.sessions[serverId]?.pendingPermissions;
    if (!waiting) return false;
    for (const { agentId: asker, request } of waiting.values())
      if (asker === agentId && request.kind !== "question") return true;
    return false;
  });
  const readHasWords = useCallback(() => text.getSnapshot().trim().length > 0, [text]);
  const hasWords = useSyncExternalStore(text.subscribe, readHasWords, readHasWords);
  if (!isWaiting || !hasWords) return null;
  return (
    <Alert
      variant="info"
      size="sm"
      description={t("composer.messageDeclinesRequest")}
      testID="composer-permission-note"
      role="status"
    />
  );
}
