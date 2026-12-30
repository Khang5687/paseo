import { useCallback, useEffect, useMemo, useState, type ReactElement } from "react";
import { useTranslation } from "react-i18next";
import Columns2 from "lucide-react-native/icons/columns-2";
import PenLine from "lucide-react-native/icons/pen-line";
import { resolveAttachmentPreviewUrl } from "@/attachments/service";
import type { ImageLightboxSource, LightboxBottomAction } from "@/components/attachment-lightbox";
import { usePictureStage } from "@/components/picture-stage";
import type { ViewportSize } from "@/components/zoomable-viewport/geometry";
import { measureImage } from "@/components/zoomable-viewport/image-size";
import { photoEditorAvailable } from "@/composer/photo-editor/photo-editor";
import { BeforeAfterView } from "./before-after";
import { useMarkUpChat } from "./chat-context";
import {
  findNamedPair,
  findPicturePair,
  pictureToMarkUp,
  recentShots,
  type PicturePair,
  type ReplyPicture,
} from "./pair";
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
  /** This part's pictures. A stable array. */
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
  const pictures = useReplyPictures(input.pictures);
  const pair = usePicturePair({ url: lightboxUri, pictures, messageAt });
  // Its button takes its place at once: one that came later would move the picture.
  const awaitsPair =
    pair === undefined && lightboxUri !== null && findNamedPair(pictures, lightboxUri) !== null;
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

  // Show me: a picture of the answer opens in the editor by itself, once.
  const answer = pictureToMarkUp(pictures);
  const answerPicture = answer !== null && answer in imageSources ? answer : null;
  useEffect(() => {
    if (!enabled || !chat || streaming || messageAt === undefined || !answerPicture) return;
    if (claimShowMe(chat.serverId, chat.agentId, messageAt)) markUp(answerPicture);
  }, [answerPicture, chat, enabled, markUp, messageAt, streaming]);

  const markUpFromLightbox = useCallback(
    (uri: string) => {
      closeLightbox();
      markUp(uri);
    },
    [closeLightbox, markUp],
  );
  const bottomActions = useMemo((): LightboxBottomAction[] => {
    const actions: LightboxBottomAction[] = [];
    if (pair || awaitsPair) {
      actions.push({
        label: t("markup.compare"),
        icon: Columns2,
        variant: "secondary",
        testID: "attachment-lightbox-compare",
        onPress: () => setComparing(true),
        disabled: awaitsPair,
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
  }, [awaitsPair, enabled, lightboxUri, markUpFromLightbox, pair, t]);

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

const MAX_KNOWN_SIZES = 100;
const knownSizes = new Map<string, Promise<ViewportSize>>();

/**
 * A picture's size, decoded once: a reply that is still being written looks its pair up again with
 * every new line, and a wide picture is held against each of the day's shots on every tap.
 */
function measureOnce(url: string): Promise<ViewportSize> {
  const known = knownSizes.get(url);
  if (known) return known;
  const size = measureImage(url);
  knownSizes.set(url, size);
  size.catch(() => knownSizes.delete(url));
  if (knownSizes.size > MAX_KNOWN_SIZES) {
    knownSizes.delete(knownSizes.keys().next().value!);
  }
  return size;
}

/** The pair the open picture belongs to: undefined while it is looked up, null when it has none. */
function usePicturePair(input: {
  url: string | null;
  pictures: readonly ReplyPicture[];
  messageAt: number | undefined;
}): PicturePair | null | undefined {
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
        measure: measureOnce,
        locate: resolveAttachmentPreviewUrl,
      });
      if (!disposed) setFound({ url, pair });
    })();
    return () => {
      disposed = true;
    };
  }, [chat, messageAt, photos, pictures, url]);
  return found?.url === url ? found.pair : undefined;
}
