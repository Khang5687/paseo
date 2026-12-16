import type { ReactElement } from "react";
import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { VoiceAttachMediaResponsePayload } from "@getpaseo/protocol/messages";
import type { ImageUploadClient } from "@/attachments/service";
import { fileTooLargeMessage, getFileUploadLimitBytes } from "@/attachments/upload-limit-setting";
import { Button } from "@/components/ui/button";
import type { ToastApi } from "@/components/toast-host";
import { isWeb } from "@/constants/platform";
import { isElectronRuntime } from "@/desktop/host";
import { i18n } from "@/i18n/i18next";
import { pickVoiceMedia, uploadPickedImages } from "./voice-attach-media";
import { answerVoiceMediaPick, type VoiceMediaItem } from "./voice-attach-media-upload";

/** How long the web "Choose" prompt waits for a tap before it counts as nothing picked. */
const WEB_PROMPT_MS = 60_000;

interface VoiceAttachMediaClient extends ImageUploadClient {
  answerVoiceAttachMedia(payload: VoiceAttachMediaResponsePayload): void;
}

/**
 * The daemon heard "attach a photo": open the picker, upload what was picked, answer. Phones and
 * the desktop app open the picker at once. A browser opens a file dialog only inside a tap, so
 * web shows a toast with a Choose button; letting it go counts as nothing picked.
 */
export async function handleVoiceAttachMediaRequest(input: {
  client: VoiceAttachMediaClient;
  toast: ToastApi;
  requestId: string;
}): Promise<void> {
  const { client, toast, requestId } = input;
  const pick =
    isWeb && !isElectronRuntime() ? () => new WebMediaPrompt(toast).picked : pickVoiceMedia;
  const limitBytes = await getFileUploadLimitBytes();
  const answer = await answerVoiceMediaPick({
    pick,
    limitBytes,
    uploadFile: (file) => client.uploadFile(file),
    uploadImages: (images) => uploadPickedImages(client, images),
  });
  for (const fileName of answer.tooLarge ?? []) {
    toast.error(fileTooLargeMessage(fileName, limitBytes));
  }
  if (answer.failed) toast.error(i18n.t("imageAttachmentPicker.failedToSelect"));
  client.answerVoiceAttachMedia({ requestId, ...answer });
}

// A class, not closures, so the toast gets a stable handler (react-perf lint).
class WebMediaPrompt {
  private readonly resolvers = Promise.withResolvers<VoiceMediaItem[] | null>();
  private chosen = false;
  private readonly dismiss: () => void;

  constructor(toast: ToastApi) {
    this.dismiss = toast.show(<ChooseMediaToast onChoose={this.choose} />, {
      layout: "action",
      durationMs: WEB_PROMPT_MS,
      testID: "voice-attach-media-toast",
      onDismiss: this.close,
    });
  }

  get picked(): Promise<VoiceMediaItem[] | null> {
    return this.resolvers.promise;
  }

  private readonly choose = (): void => {
    this.chosen = true;
    this.dismiss();
    // Still inside the tap, so the browser lets the file dialog open.
    pickVoiceMedia().then(this.resolvers.resolve, this.resolvers.reject);
  };

  private readonly close = (): void => {
    if (!this.chosen) this.resolvers.resolve(null);
  };
}

function ChooseMediaToast({ onChoose }: { onChoose: () => void }): ReactElement {
  const { t } = useTranslation();
  return (
    <View style={styles.row}>
      <Text style={styles.text}>{t("composer.voice.attachMediaPrompt")}</Text>
      <Button size="sm" onPress={onChoose} testID="voice-attach-media-choose">
        {t("composer.voice.attachMediaChoose")}
      </Button>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  row: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[3],
  },
  text: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
  },
}));
