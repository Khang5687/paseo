import { useCallback, useRef } from "react";
import { Alert, Linking } from "react-native";
import * as ImagePicker from "expo-image-picker";
import { useTranslation } from "react-i18next";
import { getDesktopHost, isElectronRuntime } from "@/desktop/host";
import {
  normalizePickedImageAssets,
  pickImagesWithDesktopDialog,
  type PickedImageAttachmentInput,
} from "@/hooks/image-attachment-picker";
import { isWeb } from "@/constants/platform";
import { takePhotoOrOfferSettings } from "@/hooks/take-photo";
import { capturePhoto } from "@/photo-capture";
import { confirmDialog } from "@/utils/confirm-dialog";

/** Both resolve to null when the user backs out, and reject when an image could not be read. */
interface UseImageAttachmentPickerResult {
  pickImages: () => Promise<PickedImageAttachmentInput[] | null>;
  takePhoto: () => Promise<PickedImageAttachmentInput[] | null>;
}

/**
 * The system photo library, multi-select; null when the owner cancelled. A pick Android finished
 * after it killed the app comes back first. The caller asks for permission. The composer's image
 * button asks for images; voice's "attach a photo" for images and videos.
 */
export async function launchImageLibrary(
  mediaTypes: ImagePicker.MediaType[],
): Promise<ImagePicker.ImagePickerAsset[] | null> {
  const pendingResult = await ImagePicker.getPendingResultAsync();
  if (pendingResult && "canceled" in pendingResult && !pendingResult.canceled) {
    return pendingResult.assets;
  }
  const result = await ImagePicker.launchImageLibraryAsync({
    mediaTypes,
    allowsMultipleSelection: true,
    quality: 1,
  });
  return result.canceled ? null : result.assets;
}

export function useImageAttachmentPicker(): UseImageAttachmentPickerResult {
  const { t } = useTranslation();
  const [mediaPermission, requestMediaPermission] = ImagePicker.useMediaLibraryPermissions();
  const isPickingRef = useRef(false);

  const ensurePermission = useCallback(async () => {
    let currentPermission = mediaPermission;

    if (
      !currentPermission ||
      currentPermission.status === ImagePicker.PermissionStatus.UNDETERMINED
    ) {
      currentPermission = await requestMediaPermission();
    } else if (!currentPermission.granted) {
      currentPermission = await requestMediaPermission();
    }

    if (!currentPermission?.granted) {
      Alert.alert(
        t("imageAttachmentPicker.permissionTitle"),
        t("imageAttachmentPicker.permissionMessage"),
      );
      return false;
    }

    return true;
  }, [mediaPermission, requestMediaPermission, t]);

  /** The system shows one picker or camera at a time, so a second request is ignored. */
  const pickOneAtATime = useCallback(
    async (
      pick: () => Promise<PickedImageAttachmentInput[] | null>,
    ): Promise<PickedImageAttachmentInput[] | null> => {
      if (isPickingRef.current) {
        return null;
      }

      isPickingRef.current = true;
      try {
        return await pick();
      } finally {
        isPickingRef.current = false;
      }
    },
    [],
  );

  const pickImages = useCallback(
    () =>
      pickOneAtATime(async () => {
        if (isWeb && isElectronRuntime()) {
          const selectedImages = await pickImagesWithDesktopDialog(getDesktopHost()?.dialog);
          if (selectedImages.length === 0) {
            return null;
          }
          return selectedImages;
        }

        const hasPermission = await ensurePermission();
        if (!hasPermission) {
          return null;
        }

        const pendingResult = await ImagePicker.getPendingResultAsync();
        if (pendingResult && "canceled" in pendingResult && !pendingResult.canceled) {
          return await normalizePickedImageAssets(pendingResult.assets);
        }

        const assets = await launchImageLibrary(["images"]);
        return assets ? await normalizePickedImageAssets(assets) : null;
      }),
    [ensurePermission, pickOneAtATime],
  );

  const takePhoto = useCallback(
    () =>
      pickOneAtATime(() =>
        takePhotoOrOfferSettings({
          capturePhoto,
          confirmOpenSettings: () =>
            confirmDialog({
              title: t("imageAttachmentPicker.permissionTitle"),
              message: t("imageAttachmentPicker.cameraPermissionMessage"),
              confirmLabel: t("imageAttachmentPicker.openSettings"),
              cancelLabel: t("common.actions.cancel"),
            }),
          openSettings: () => Linking.openSettings(),
        }),
      ),
    [pickOneAtATime, t],
  );

  return { pickImages, takePhoto };
}
