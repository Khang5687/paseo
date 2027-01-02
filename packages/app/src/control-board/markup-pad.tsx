import { useCallback, useMemo, useState, type ReactElement } from "react";
import { ActivityIndicator, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { useMarkdownSource } from "@/components/markdown/images";
import { useAndroidBackPress } from "@/components/ui/isolated-bottom-sheet-modal/back-press";
import { resolveSendNowBehavior } from "@/composer/input/state";
import { PhotoEditor, photoEditorAvailable } from "@/composer/photo-editor/photo-editor";
import type { KeptDrawing, PhotoEditResult } from "@/composer/photo-editor/types";
import { useToast } from "@/contexts/toast-context";
import { useAppSettings } from "@/hooks/use-settings";
import { makeBlankPage } from "@/markup/blank-page";
import { copyImageForMarkUp } from "@/markup/copy-image";
import { sendMarkedPicture } from "@/markup/deliver";
import { useEditorDictation, useEditorPhoto } from "@/markup/editor-parts";
import { pictureToMarkUp } from "@/markup/pair";
import { useMarkdownPictures } from "@/markup/reply-pictures";
import { forgetPadDrawing, keepPadDrawing, readPadDraft, type PadPage } from "@/markup/session";
import { askShowMe } from "@/markup/show-me";
import { rememberMarkedPhoto } from "@/markup/store";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { goesOutText } from "@/hosts/goes-out-text";
import { Key } from "./keycap";
import { setBoardView, showRound, type BoardPad } from "./place-store";
import { replyHasPicture, type ReadyChat } from "./ready";
import { BigViewHead } from "./view-parts";

// The mark-up pad (docs/control-board.md, "Mark-up pad"): a READY chat's picture in the big
// area with the photo editor's tools, sent straight to that chat's agent. iOS and Android only;
// web has no photo editor.

/**
 * The READY row's picture key: Mark up (lit) when the last reply has a picture, else Show me,
 * which asks the agent for a screenshot. None on web or for a failed chat.
 */
export function ReadyPictureKey({
  chat,
  reply,
}: {
  chat: ReadyChat;
  reply: string | null;
}): ReactElement | null {
  const { t } = useTranslation();
  const toast = useToast();
  const { settings } = useAppSettings();
  const agentId = chat.replyAgentId;
  const hasPicture = useMemo(() => (reply ? replyHasPicture(reply) : false), [reply]);
  const handleMarkUp = useCallback(() => {
    if (!agentId || !reply) return;
    setBoardView({
      kind: "markup",
      pad: { serverId: chat.serverId, agentId, title: chat.title, reply },
    });
  }, [agentId, chat.serverId, chat.title, reply]);
  const handleShowMe = useCallback(() => {
    if (!agentId) return;
    askShowMe({
      serverId: chat.serverId,
      agentId,
      activeTurnBehavior: resolveSendNowBehavior(settings),
    }).then(
      () => toast.show(t("markup.sent", { title: chat.title })),
      () => toast.error(t("markup.showMeFailed")),
    );
  }, [agentId, chat.serverId, chat.title, settings, t, toast]);
  if (!photoEditorAvailable || !agentId || chat.kind !== "finished") return null;
  return hasPicture ? (
    <Key
      label={t("markup.markUp")}
      small
      tone="lit"
      onPress={handleMarkUp}
      testID={`board-ready-mark-up-${chat.workspaceId}`}
    />
  ) : (
    <Key
      label={t("markup.showMe")}
      small
      onPress={handleShowMe}
      testID={`board-ready-show-me-${chat.workspaceId}`}
    />
  );
}

/**
 * The pad in the big area: the photo editor on the agent's picture, or on a blank page. The rail
 * and SEND stay. On a phone the big area scrolls, so the editor covers the screen there instead.
 * What is drawn waits in `markup/session.ts` until it is sent, however the pad goes away.
 */
export function BoardMarkUpPad({ pad, phone }: { pad: BoardPad; phone: boolean }): ReactElement {
  const { t } = useTranslation();
  const toast = useToast();
  const { settings } = useAppSettings();
  const [page, setPage] = useState<PadPage>(() => readPadDraft(pad).page);
  const blank = page === "blank";
  const pictureUri = usePadPicture(pad, blank);
  const key = blank ? "blank" : pictureUri;
  const load = useCallback(
    () => (blank || !pictureUri ? makeBlankPage() : copyImageForMarkUp(pictureUri)),
    [blank, pictureUri],
  );
  const handleLoadFailed = useCallback(() => {
    toast.error(t("markup.openFailed"));
    setPage("blank");
  }, [t, toast]);
  const photo = useEditorPhoto({ key, load, delayMs: 0, onFailed: handleLoadFailed });
  const dictation = useEditorDictation(pad.serverId, pad.agentId);
  const showBlank = useCallback(() => setPage("blank"), []);
  const showPicture = useCallback(() => setPage("picture"), []);
  // Both pages can hold a drawing, so each has a way to the other.
  const pageAction = useMemo(
    () =>
      blank
        ? { label: t("markup.agentPicture"), onPress: showPicture, testID: "board-pad-picture" }
        : { label: t("markup.blankPage"), onPress: showBlank, testID: "board-pad-blank" },
    [blank, showBlank, showPicture, t],
  );
  const keptDrawing = useMemo<KeptDrawing>(
    () => ({
      read: () => readPadDraft(pad).drawings[page] ?? null,
      keep: (history) => keepPadDrawing(pad, page, history),
    }),
    [pad, page],
  );
  // Until the picture is there the editor, which takes Back itself, is not either.
  useAndroidBackPress(true, showRound);
  const handleSaved = useCallback(
    (result: PhotoEditResult) => {
      rememberMarkedPhoto({ ...result, sketch: blank });
      showRound();
      const chat = { serverId: pad.serverId, agentId: pad.agentId };
      sendMarkedPicture(chat, result, resolveSendNowBehavior(settings)).then(
        (outcome) => {
          forgetPadDrawing(pad, page);
          toast.show(
            outcome === "waiting"
              ? goesOutText(t, pad.serverId)
              : t("markup.sent", { title: pad.title }),
          );
          return undefined;
        },
        (error: unknown) => {
          console.warn("[board] Could not send the marked picture", error);
          toast.error(t("markup.sendFailed", { title: pad.title }));
        },
      );
    },
    [blank, pad, page, settings, t, toast],
  );
  const handleSaveFailed = useCallback((message: string) => toast.error(message), [toast]);
  const title = t("markup.padTitle", { title: pad.title });

  if (!photo) {
    return (
      <View style={phone ? styles.waitPhone : styles.wait} testID="board-pad">
        <BigViewHead title={title} onClose={showRound}>
          {blank ? null : (
            <Key
              label={t("markup.blankPage")}
              small
              tone="quiet"
              onPress={showBlank}
              testID="board-pad-blank"
            />
          )}
        </BigViewHead>
        <ActivityIndicator style={styles.spinner} />
      </View>
    );
  }
  // A phone's top bar has room for the chat's name or the words around it, not both.
  return (
    <View style={phone ? null : styles.pad} testID="board-pad">
      <PhotoEditor
        metadata={photo}
        title={phone ? pad.title : title}
        presentation={phone ? "modal" : "inline"}
        cancelLabel={t("board.close")}
        doneLabel={phone ? t("board.send") : t("markup.sendToAgent")}
        extraAction={pageAction}
        firstNumber={1}
        dictation={dictation}
        keptDrawing={keptDrawing}
        onCancel={showRound}
        onSaved={handleSaved}
        onSaveFailed={handleSaveFailed}
      />
    </View>
  );
}

/** The picture of the pad's reply to mark up, once the app has it from the host; null until then. */
function usePadPicture(pad: BoardPad, blank: boolean): string | null {
  const client = useHostRuntimeClient(pad.serverId);
  const workspaceRoot = useSessionStore(
    (state) => state.sessions[pad.serverId]?.agents.get(pad.agentId)?.cwd,
  );
  const source = useMarkdownSource(blank ? "" : pad.reply, {
    client,
    workspaceRoot,
    serverId: pad.serverId,
  });
  return pictureToMarkUp(useMarkdownPictures(source));
}

const styles = StyleSheet.create({
  pad: {
    flex: 1,
    minHeight: 0,
    overflow: "hidden",
    borderRadius: 12,
  },
  wait: {
    flex: 1,
    minHeight: 0,
    gap: 12,
  },
  waitPhone: {
    gap: 12,
  },
  spinner: {
    flex: 1,
    alignSelf: "center",
  },
});
