import { useCallback, useEffect, useMemo, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import Columns2 from "lucide-react-native/icons/columns-2";
import PenLine from "lucide-react-native/icons/pen-line";
import { resolveAttachmentPreviewUrl } from "@/attachments/service";
import type { ImageLightboxSource, LightboxBottomAction } from "@/components/attachment-lightbox";
import { usePictureStage } from "@/components/picture-stage";
import { measureImage } from "@/components/zoomable-viewport/image-size";
import { photoEditorAvailable } from "@/composer/photo-editor/photo-editor";
import { BeforeAfterView } from "./before-after";
import { useMarkUpChat } from "./chat-context";
import { findPicturePair, recentShots, type PicturePair, type ReplyPicture } from "./pair";
import { useReplyPictures } from "./reply-pictures";
import { claimShowMe, openMarkUp } from "./session";
import { useMarkupStore } from "./store";

interface PictureMarkUp {
  /** The buttons under the picture in the big view. */
  bottomActions: LightboxBottomAction[];
  /** The comparison, in place of the picture in the big view; null until Compare is tapped. */
  compare: ReactElement | null;
}

/**
 * What the big view offers for the pictures in one agent message (docs/photo-edit.md, "Agent
 * pictures"): Compare for a picture with a before or an after, and Mark up. A Show me answer opens
 * in the editor by itself. Mark up and Show me need a chat and the photo editor (iOS and Android).
 */
export function usePictureMarkUp(input: {
  /** When the agent wrote the message, in ms. */
  messageAt: number | undefined;
  streaming: boolean;
  /** The message's host pictures as they load: shown URL to Markdown source. */
  imageSources: Record<string, string>;
  /** This part's pictures that show. A stable array. */
  pictures: readonly ReplyPicture[];
  /** The picture open in the lightbox. */
  lightbox: ImageLightboxSource | null;
  closeLightbox: () => void;
}): PictureMarkUp {
  const { t } = useTranslation();
  const chat = useMarkUpChat();
  const stage = usePictureStage();
  const enabled = photoEditorAvailable && chat !== null;
  const { messageAt, streaming, imageSources, lightbox, closeLightbox } = input;
  const lightboxUri = lightbox?.type === "uri" ? lightbox.uri : null;
  const pair = usePicturePair({
    url: lightboxUri,
    pictures: useReplyPictures(input.pictures),
    messageAt,
  });
  const [comparing, setComparing] = useState(false);
  // The next picture opens as a picture, not as the comparison this one was closed in.
  useEffect(() => {
    if (!lightboxUri) setComparing(false);
  }, [lightboxUri]);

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

  const markUpFromLightbox = useCallback(
    (uri: string) => {
      closeLightbox();
      markUp(uri);
    },
    [closeLightbox, markUp],
  );
  const bottomActions = useMemo((): LightboxBottomAction[] => {
    const actions: LightboxBottomAction[] = [];
    if (pair) {
      actions.push({
        label: t("markup.compare"),
        icon: Columns2,
        variant: "secondary",
        testID: "attachment-lightbox-compare",
        onPress: () => setComparing(true),
      });
    }
    if (enabled && lightboxUri) {
      actions.push({
        label: t("markup.markUp"),
        icon: PenLine,
        variant: "default",
        testID: "attachment-lightbox-mark-up",
        onPress: () => markUpFromLightbox(lightboxUri),
      });
    }
    return actions;
  }, [enabled, lightboxUri, markUpFromLightbox, pair, t]);

  const markUpAfter = useCallback(() => {
    if (pair) markUpFromLightbox(pair.after.url);
  }, [markUpFromLightbox, pair]);
  const compare =
    comparing && pair ? (
      <BeforeAfterView
        pair={pair}
        onClose={closeLightbox}
        onMarkUp={enabled ? markUpAfter : null}
      />
    ) : null;

  return { bottomActions, compare };
}

/** The pair the open picture belongs to; null while it is looked up and when there is none. */
function usePicturePair(input: {
  url: string | null;
  pictures: readonly ReplyPicture[];
  messageAt: number | undefined;
}): PicturePair | null {
  const { url, pictures, messageAt } = input;
  const chat = useMarkUpChat();
  const photos = useMarkupStore((state) => state.photos);
  const [found, setFound] = useState<{ url: string; pair: PicturePair | null } | null>(null);
  useEffect(() => {
    if (!url) {
      setFound(null);
      return undefined;
    }
    let disposed = false;
    const shots =
      chat && messageAt !== undefined ? recentShots(photos, { ...chat, at: messageAt }) : [];
    void (async () => {
      const pair = await findPicturePair({
        url,
        pictures,
        shots,
        measure: measureImage,
        locate: resolveAttachmentPreviewUrl,
      });
      if (!disposed) setFound({ url, pair });
    })();
    return () => {
      disposed = true;
    };
  }, [chat, messageAt, photos, pictures, url]);
  return found?.url === url ? found.pair : null;
}
