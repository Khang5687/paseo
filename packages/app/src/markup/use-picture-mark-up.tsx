import { useCallback, useEffect, useMemo, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import PenLine from "lucide-react-native/icons/pen-line";
import type { ImageLightboxSource, LightboxBottomAction } from "@/components/attachment-lightbox";
import { usePictureStage } from "@/components/picture-stage";
import { photoEditorAvailable } from "@/composer/photo-editor/photo-editor";
import { BeforeAfterView } from "./before-after";
import { useMarkUpChat } from "./chat-context";
import { claimShowMe, openMarkUp } from "./session";
import { findBeforeShot, useMarkupStore, type MarkedPhoto } from "./store";

interface PictureMarkUp {
  /** The lightbox's Mark up button for the picture it shows; undefined where none applies. */
  bottomAction: LightboxBottomAction | undefined;
  /** A tap on a picture opens before / after instead of the plain view: true when it did. */
  openCompare: (uri: string) => boolean;
  compare: ReactElement | null;
}

/**
 * Mark up for the pictures in one agent message (docs/photo-edit.md, "Agent pictures"): the Mark
 * up button, a Show me answer opening by itself, and before / after against your last marked shot.
 * Only in a chat, and only where the photo editor exists (iOS and Android).
 */
export function usePictureMarkUp(input: {
  /** When the agent wrote the message, in ms. */
  messageAt: number | undefined;
  streaming: boolean;
  /** The message's host pictures as they load: shown URL to Markdown source. */
  imageSources: Record<string, string>;
  /** The picture open in the lightbox. */
  lightbox: ImageLightboxSource | null;
  closeLightbox: () => void;
}): PictureMarkUp {
  const { t } = useTranslation();
  const chat = useMarkUpChat();
  const stage = usePictureStage();
  const enabled = photoEditorAvailable && chat !== null;
  const [compare, setCompare] = useState<{ before: MarkedPhoto; afterUri: string } | null>(null);
  const { messageAt, streaming, imageSources, lightbox, closeLightbox } = input;

  const markUp = useCallback(
    (uri: string) => {
      if (!chat) return;
      openMarkUp({ ...chat, uri, title: t("markup.agentPicture"), stage });
    },
    [chat, stage, t],
  );

  // Show me: the first picture of the answer opens in the editor by itself, once.
  const firstPicture = Object.keys(imageSources)[0];
  useEffect(() => {
    if (!enabled || !chat || streaming || messageAt === undefined || !firstPicture) return;
    if (claimShowMe(chat.serverId, chat.agentId, messageAt)) markUp(firstPicture);
  }, [chat, enabled, firstPicture, markUp, messageAt, streaming]);

  const lightboxUri = lightbox?.type === "uri" ? lightbox.uri : null;
  const bottomAction = useMemo((): LightboxBottomAction | undefined => {
    if (!enabled || !lightboxUri) return undefined;
    return {
      label: t("markup.markUp"),
      icon: PenLine,
      testID: "attachment-lightbox-mark-up",
      onPress: () => {
        closeLightbox();
        markUp(lightboxUri);
      },
    };
  }, [closeLightbox, enabled, lightboxUri, markUp, t]);

  const openCompare = useCallback(
    (uri: string): boolean => {
      if (!chat || messageAt === undefined) return false;
      const before = findBeforeShot(useMarkupStore.getState().photos, {
        ...chat,
        postedAt: messageAt,
      });
      if (!before) return false;
      setCompare({ before, afterUri: uri });
      return true;
    },
    [chat, messageAt],
  );

  const closeCompare = useCallback(() => setCompare(null), []);
  const markUpCompared = useCallback(() => {
    if (!compare) return;
    setCompare(null);
    markUp(compare.afterUri);
  }, [compare, markUp]);
  const compareElement = compare ? (
    <BeforeAfterView
      before={compare.before.photo}
      afterUri={compare.afterUri}
      onClose={closeCompare}
      onMarkUp={enabled ? markUpCompared : null}
    />
  ) : null;

  return { bottomAction, openCompare, compare: compareElement };
}
