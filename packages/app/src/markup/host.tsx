import { useCallback, useEffect, type ReactElement } from "react";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { deleteAttachments } from "@/attachments/service";
import { useAndroidBack } from "@/components/picture-stage";
import { firstPinNumber } from "@/composer/photo-editor/pin-numbers";
import { PhotoEditor, photoEditorAvailable } from "@/composer/photo-editor/photo-editor";
import type { PhotoEditResult } from "@/composer/photo-editor/types";
import { useToast } from "@/contexts/toast-context";
import { copyImageForMarkUp } from "./copy-image";
import { putInMessageBox } from "./deliver";
import { keepEdit, useEditorDictation, useEditorPhoto } from "./editor-parts";
import { closeMarkUp, useMarkUpSession, type MarkUpRequest } from "./session";

/**
 * The editor for an agent's picture marked in the chat (Mark up, Show me). One at the root of the
 * app, over the window, and one per picture stage, inside it. On web there is no editor, so nothing
 * opens one there.
 */
export function MarkUpHost({ stage = null }: { stage?: string | null }): ReactElement | null {
  const request = useMarkUpSession((state) => state.request);
  if (!photoEditorAvailable || !request || request.stage !== stage) return null;
  if (stage === null) return <MarkUpSession key={request.id} request={request} />;
  return (
    <View style={styles.staged} testID="markup-staged">
      <MarkUpSession key={request.id} request={request} />
    </View>
  );
}

// The lightbox fades out before the editor's modal comes in; iOS cannot show one modal while
// another is still leaving.
const MODAL_HANDOFF_MS = 350;

function MarkUpSession({ request }: { request: MarkUpRequest }): ReactElement | null {
  const { t } = useTranslation();
  const toast = useToast();
  const { serverId, agentId, uri } = request;
  const staged = request.stage !== null;
  const close = useCallback(() => closeMarkUp(request.id), [request.id]);
  useAndroidBack(staged, close);
  // A stage that goes away takes its editor along: nothing else would show or close it.
  useEffect(() => (staged ? close : undefined), [close, staged]);
  const handleCopyFailed = useCallback(() => {
    toast.error(t("markup.openFailed"));
    close();
  }, [close, t, toast]);
  const load = useCallback(() => copyImageForMarkUp(uri), [uri]);
  const photo = useEditorPhoto({
    key: uri,
    load,
    delayMs: staged ? 0 : MODAL_HANDOFF_MS,
    onFailed: handleCopyFailed,
  });
  const dictation = useEditorDictation(serverId, agentId);
  const handleSaved = useCallback(
    (result: PhotoEditResult) => {
      keepEdit(result);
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
      presentation={staged ? "inline" : "modal"}
      firstNumber={firstPinNumber(photo.id)}
      dictation={dictation}
      onCancel={close}
      onSaved={handleSaved}
      onSaveFailed={handleSaveFailed}
    />
  );
}

const styles = StyleSheet.create({
  staged: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
});
