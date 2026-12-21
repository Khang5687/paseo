import { useCallback, useEffect, useMemo, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import { retainAttachmentForGarbageCollection } from "@/attachments/gc-retention";
import { deleteAttachments } from "@/attachments/service";
import type { AttachmentMetadata } from "@/attachments/types";
import { carryPinNumber, firstPinNumber } from "@/composer/photo-editor/pin-numbers";
import { PhotoEditor, photoEditorAvailable } from "@/composer/photo-editor/photo-editor";
import type { PhotoEditorDictation, PhotoEditResult } from "@/composer/photo-editor/types";
import { useToast } from "@/contexts/toast-context";
import { useIsDictationReady } from "@/hooks/use-is-dictation-ready";
import {
  useHostRuntimeAgentDirectoryStatus,
  useHostRuntimeClient,
  useHostRuntimeIsConnected,
} from "@/runtime/host-runtime";
import { copyImageForMarkUp } from "./copy-image";
import { putInMessageBox } from "./deliver";
import { closeMarkUp, useMarkUpSession, type MarkUpRequest } from "./session";
import { rememberMarkedPhoto } from "./store";

/**
 * The editor for a picture marked outside the composer: an agent's picture in the chat (Mark up,
 * Show me) and the control board's pad. One per app, mounted at the root. On web there is no
 * editor, so nothing opens one there.
 */
export function MarkUpHost(): ReactElement | null {
  const request = useMarkUpSession((state) => state.request);
  if (!photoEditorAvailable || !request) return null;
  return <MarkUpSession key={request.id} request={request} />;
}

// The lightbox fades out before the editor's modal comes in; iOS cannot show one modal while
// another is still leaving.
const MODAL_HANDOFF_MS = 350;

function useMarkUpCopy(request: MarkUpRequest, onFailed: () => void) {
  const [photo, setPhoto] = useState<AttachmentMetadata | null>(null);
  useEffect(() => {
    let disposed = false;
    let copy: AttachmentMetadata | null = null;
    let release: (() => void) | null = null;
    void (async () => {
      try {
        // Executor form: Hermes has no Promise.withResolvers.
        const handoff = new Promise((resolve) => setTimeout(resolve, MODAL_HANDOFF_MS));
        const [copied] = await Promise.all([copyImageForMarkUp(request.uri), handoff]);
        copy = copied;
        if (disposed) {
          void deleteAttachments([copied]);
          return;
        }
        // The copy is in no draft yet; keep the attachment clean-up away from it while open.
        release = retainAttachmentForGarbageCollection(copied.id);
        setPhoto(copied);
      } catch (error) {
        console.warn("[markup] Could not copy the picture", error);
        if (!disposed) onFailed();
      }
    })();
    return () => {
      disposed = true;
      release?.();
      // The editor made its own file on Done; the copy it read from is no longer needed.
      if (copy) void deleteAttachments([copy]);
    };
  }, [onFailed, request.uri]);
  return photo;
}

function MarkUpSession({ request }: { request: MarkUpRequest }): ReactElement | null {
  const { t } = useTranslation();
  const toast = useToast();
  const { serverId, agentId } = request;
  const close = useCallback(() => closeMarkUp(request.id), [request.id]);
  const handleCopyFailed = useCallback(() => {
    toast.error(t("markup.openFailed"));
    close();
  }, [close, t, toast]);
  const photo = useMarkUpCopy(request, handleCopyFailed);
  const client = useHostRuntimeClient(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);
  const agentDirectoryStatus = useHostRuntimeAgentDirectoryStatus(serverId);
  const ready = useIsDictationReady({ serverId, isConnected, agentDirectoryStatus });
  const dictation = useMemo<PhotoEditorDictation>(
    () => ({ client, agentId, ready }),
    [agentId, client, ready],
  );
  const handleSaved = useCallback(
    (result: PhotoEditResult) => {
      carryPinNumber({ to: result.photo.id, next: result.nextNumber });
      rememberMarkedPhoto({
        photo: result.photo,
        numbered: result.numbered,
        marked: result.marked,
      });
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
      firstNumber={firstPinNumber(photo.id)}
      dictation={dictation}
      onCancel={close}
      onSaved={handleSaved}
      onSaveFailed={handleSaveFailed}
    />
  );
}
