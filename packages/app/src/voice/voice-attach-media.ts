import * as ImagePicker from "expo-image-picker";
import type { UploadedFileAttachment } from "@getpaseo/protocol/messages";
import {
  RASTER_IMAGE_FILE_EXTENSIONS,
  VIDEO_FILE_EXTENSIONS,
  getFileExtension,
  getVideoMimeTypeFromPath,
  resolveRasterImageMimeType,
} from "@/attachments/file-types";
import { uploadSourceFromDesktopPath } from "@/attachments/desktop-upload-source";
import { uploadSourceFromNativeUri } from "@/attachments/native-upload-source";
import { uploadSourceFromBlob } from "@/attachments/upload-source";
import {
  deleteAttachments,
  persistAttachmentFromBlob,
  persistAttachmentFromDataUrl,
  persistAttachmentFromFileUri,
  uploadImageAttachments,
  type ImageUploadClient,
} from "@/attachments/service";
import { getFileNameFromPath } from "@/attachments/utils";
import { pickAndPersistImages } from "@/composer/actions";
import { isNative, isWeb } from "@/constants/platform";
import { getDesktopHost, isElectronRuntime } from "@/desktop/host";
import {
  normalizePickedImageAssets,
  type PickedImageAttachmentInput,
} from "@/hooks/image-attachment-picker";
import { launchImageLibrary } from "@/hooks/use-image-attachment-picker";
import { i18n } from "@/i18n/i18next";
import type { VoiceMediaItem } from "./voice-attach-media-upload";

// A spoken "attach a photo" (`voice.attach_media.request`): the app opens the photo picker for
// pictures and videos. What it uploads and answers is in voice-attach-media-upload.ts.

/** Pictures, uploaded as the composer's image button sends them (`role: "image"`). */
export async function uploadPickedImages(
  client: ImageUploadClient,
  images: PickedImageAttachmentInput[],
): Promise<UploadedFileAttachment[]> {
  const stored = await pickAndPersistImages({
    pickImages: async () => images,
    persister: {
      persistFromBlob: persistAttachmentFromBlob,
      persistFromDataUrl: persistAttachmentFromDataUrl,
      persistFromFileUri: persistAttachmentFromFileUri,
    },
  });
  try {
    return (await uploadImageAttachments({ client, images: stored })) ?? [];
  } finally {
    await deleteAttachments(stored);
  }
}

/** Splits picker assets into pictures (normalized as the image button does) and videos. */
export async function toVoiceMediaItems(
  assets: readonly ImagePicker.ImagePickerAsset[],
): Promise<VoiceMediaItem[]> {
  const videos: VoiceMediaItem[] = [];
  const imageAssets: ImagePicker.ImagePickerAsset[] = [];
  for (const asset of assets) {
    if (asset.type === "video" || asset.mimeType?.startsWith("video/")) {
      const fileName =
        asset.fileName ?? asset.file?.name ?? getFileNameFromPath(asset.uri) ?? "video.mp4";
      const file = asset.file;
      videos.push({
        kind: "video",
        fileName,
        mimeType: asset.mimeType || getVideoMimeTypeFromPath(fileName) || "video/mp4",
        size: asset.fileSize ?? file?.size ?? null,
        openSource: file
          ? async () => uploadSourceFromBlob(file)
          : async () => uploadSourceFromNativeUri(asset.uri),
      });
    } else {
      imageAssets.push(asset);
    }
  }
  const images = await normalizePickedImageAssets(imageAssets);
  return [...images.map((image) => ({ kind: "image" as const, image })), ...videos];
}

/** Electron's file dialog, filtered to pictures and videos. */
async function pickWithDesktopDialog(): Promise<VoiceMediaItem[] | null> {
  const dialogOpen = getDesktopHost()?.dialog?.open;
  if (typeof dialogOpen !== "function") throw new Error("Desktop dialog API is not available.");
  const selection = await dialogOpen({
    directory: false,
    multiple: true,
    filters: [
      {
        name: i18n.t("composer.voice.attachMediaPrompt"),
        extensions: [...RASTER_IMAGE_FILE_EXTENSIONS, ...VIDEO_FILE_EXTENSIONS],
      },
    ],
  });
  if (!selection || selection.length === 0) return null;
  const paths = Array.isArray(selection) ? selection : [selection];
  return paths.map((path): VoiceMediaItem => {
    const fileName = getFileNameFromPath(path);
    const imageMimeType = resolveRasterImageMimeType({ path });
    if (imageMimeType) {
      return {
        kind: "image",
        image: { source: { kind: "file_uri", uri: path }, mimeType: imageMimeType, fileName },
      };
    }
    return {
      kind: "video",
      fileName: fileName ?? "video",
      mimeType: getVideoMimeTypeFromPath(path) ?? `video/${getFileExtension(path).slice(1)}`,
      size: null,
      openSource: () => uploadSourceFromDesktopPath(path),
    };
  });
}

/**
 * The system picker for pictures and videos together, multi-select; null when the owner closed
 * it without picking. On web it must run inside a tap: browsers open a file dialog only then.
 */
export async function pickVoiceMedia(): Promise<VoiceMediaItem[] | null> {
  if (isWeb && isElectronRuntime()) return await pickWithDesktopDialog();
  if (isNative) {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) throw new Error("Photo library permission denied.");
  }
  const assets = await launchImageLibrary(["images", "videos"]);
  return assets && assets.length > 0 ? await toVoiceMediaItems(assets) : null;
}
