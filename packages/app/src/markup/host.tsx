import { useCallback, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { deleteAttachments } from "@/attachments/service";
import { PhotoEditor, photoEditorAvailable } from "@/composer/photo-editor/photo-editor";
import type { PhotoEditResult } from "@/composer/photo-editor/types";
import { MODAL_HANDOFF_MS } from "@/constants/modal-handoff";
import { useToast } from "@/contexts/toast-context";
import { copyImageForMarkUp } from "./copy-image";
import { putInMessageBox } from "./deliver";
import { useEditorDictation, useEditorPhoto } from "./editor-parts";
import { closeMarkUp, useMarkUpSession, type MarkUpRequest } from "./session";
import { rememberMarkedPhoto } from "./store";

/**
 * The editor for an agent's picture marked in the chat (Mark up, Show me). One per app, mounted at
 * the root. On web there is no editor, so nothing opens one there.
 */
export function MarkUpHost(): ReactElement | null {
  const request = useMarkUpSession((state) => state.request);
  if (!photoEditorAvailable || !request) return null;
  return <MarkUpSession key={request.id} request={request} />;
}

function MarkUpSession({ request }: { request: MarkUpRequest }): ReactElement | null {
  const { t } = useTranslation();
  const toast = useToast();
  const { serverId, agentId, uri } = request;
  const close = useCallback(() => closeMarkUp(request.id), [request.id]);
  const handleCopyFailed = useCallback(() => {
    toast.error(t("markup.openFailed"));
    close();
  }, [close, t, toast]);
  const load = useCallback(() => copyImageForMarkUp(uri), [uri]);
  const photo = useEditorPhoto({
    key: uri,
    load,
    delayMs: MODAL_HANDOFF_MS,
    onFailed: handleCopyFailed,
  });
  const dictation = useEditorDictation(serverId, agentId);
  const handleSaved = useCallback(
    (result: PhotoEditResult) => {
      rememberMarkedPhoto(result);
      close();
      putInMessageBox({ serverId, agentId }, result, t).then(
        () => toast.show(t("markup.inMessageBox")),
        (error: unknown) => {
          console.warn("[markup] Could not put the marked picture in the message box", error);
          void deleteAttachments([result.photo, ...result.closeUps]);
          toast.error(t("markup.saveFailed"));
        },
      );
    },
    [agentId, close, serverId, t, toast],
  );
  const handleSaveFailed = useCallback((message: string) => toast.error(message), [toast]);

  if (!photo) return null;
  return (
    <PhotoEditor
      metadata={photo}
      title={request.title}
      firstNumber={1}
      dictation={dictation}
      onCancel={close}
      onSaved={handleSaved}
      onSaveFailed={handleSaveFailed}
    />
  );
}
