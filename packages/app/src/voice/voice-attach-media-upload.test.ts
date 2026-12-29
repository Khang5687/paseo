import { describe, expect, it, vi } from "vitest";
import type { UploadedFileAttachment } from "@getpaseo/protocol/messages";
import type { FileUploadInput } from "@getpaseo/client/internal/daemon-client";
import { uploadSourceFromBytes } from "@/attachments/upload-source";
import type { PickedImageAttachmentInput } from "@/hooks/image-attachment-picker";
import { answerVoiceMediaPick, type VoiceMediaItem } from "./voice-attach-media-upload";

const IMAGE_UPLOAD: UploadedFileAttachment = {
  type: "uploaded_file",
  id: "image-1",
  fileName: "photo.jpg",
  mimeType: "image/jpeg",
  size: 3,
  path: "/uploads/image-1/photo.jpg",
  role: "image",
};

// The upload limit chosen in Settings, small so the tests stay cheap.
const LIMIT = 10;

function video(fileName: string, size: number | null, bytes = new Uint8Array([1, 2, 3])) {
  const openSource = vi.fn(async () => uploadSourceFromBytes(bytes));
  const item: VoiceMediaItem = { kind: "video", fileName, mimeType: "video/mp4", size, openSource };
  return { item, openSource };
}

interface UploadResult {
  requestId: string;
  file: UploadedFileAttachment | null;
  error: string | null;
}

function uploader() {
  const uploadFile = vi.fn(
    async (input: FileUploadInput): Promise<UploadResult> => ({
      requestId: "r",
      file: {
        type: "uploaded_file" as const,
        id: `id-${input.fileName}`,
        fileName: input.fileName,
        mimeType: input.mimeType,
        size: input.source ? input.source.size : 0,
        path: `/uploads/${input.fileName}`,
      },
      error: null,
    }),
  );
  const uploadImages = vi.fn(async () => [IMAGE_UPLOAD]);
  return { uploadFile, uploadImages };
}

const IMAGE: PickedImageAttachmentInput = {
  source: { kind: "file_uri", uri: "file:///photo.jpg" },
  mimeType: "image/jpeg",
};
const IMAGE_ITEM: VoiceMediaItem = { kind: "image", image: IMAGE };

describe("answerVoiceMediaPick", () => {
  it("uploads pictures as images and videos as files the agent can open", async () => {
    const clip = video("clip.mp4", 3);
    const { uploadFile, uploadImages } = uploader();

    const answer = await answerVoiceMediaPick({
      pick: async () => [IMAGE_ITEM, clip.item],
      limitBytes: LIMIT,
      uploadFile,
      uploadImages,
    });

    expect(uploadImages).toHaveBeenCalledWith([IMAGE]);
    expect(uploadFile).toHaveBeenCalledTimes(1);
    const sent = uploadFile.mock.calls[0][0];
    expect(sent).toMatchObject({ fileName: "clip.mp4", mimeType: "video/mp4" });
    if (!sent.source) throw new Error("Expected the video to upload as a ranged source.");
    expect(await sent.source.read(0, sent.source.size)).toEqual(new Uint8Array([1, 2, 3]));
    expect(answer).toEqual({
      attachments: [
        IMAGE_UPLOAD,
        expect.objectContaining({ fileName: "clip.mp4", mimeType: "video/mp4" }),
      ],
    });
    expect(answer.attachments[1]).not.toHaveProperty("role");
  });

  it("leaves out a video over the limit chosen in Settings without opening it", async () => {
    const big = video("big.mov", LIMIT + 1);
    const atLimit = video("at-limit.mp4", LIMIT, new Uint8Array(LIMIT));
    const { uploadFile, uploadImages } = uploader();

    const answer = await answerVoiceMediaPick({
      pick: async () => [big.item, atLimit.item],
      limitBytes: LIMIT,
      uploadFile,
      uploadImages,
    });

    expect(big.openSource).not.toHaveBeenCalled();
    expect(answer.tooLarge).toEqual(["big.mov"]);
    expect(answer.attachments.map((file) => file.fileName)).toEqual(["at-limit.mp4"]);
  });

  it("checks the opened file's size when the picker did not know it", async () => {
    const unknown = video("desktop.mp4", null, new Uint8Array(LIMIT + 1));
    const { uploadFile, uploadImages } = uploader();

    const answer = await answerVoiceMediaPick({
      pick: async () => [unknown.item],
      limitBytes: LIMIT,
      uploadFile,
      uploadImages,
    });

    expect(uploadFile).not.toHaveBeenCalled();
    expect(answer).toEqual({ attachments: [], tooLarge: ["desktop.mp4"] });
  });

  it("answers nothing picked on cancel, and failed when the picker or an upload breaks", async () => {
    const { uploadFile, uploadImages } = uploader();
    await expect(
      answerVoiceMediaPick({ pick: async () => null, limitBytes: LIMIT, uploadFile, uploadImages }),
    ).resolves.toEqual({
      attachments: [],
    });

    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      answerVoiceMediaPick({
        pick: async () => {
          throw new Error("Photo library permission denied.");
        },
        limitBytes: LIMIT,
        uploadFile,
        uploadImages,
      }),
    ).resolves.toEqual({ attachments: [], failed: true });

    uploadFile.mockResolvedValueOnce({ requestId: "r", file: null, error: "disk full" });
    const answer = await answerVoiceMediaPick({
      pick: async () => [IMAGE_ITEM, video("clip.mp4", 3).item],
      limitBytes: LIMIT,
      uploadFile,
      uploadImages,
    });
    expect(answer).toEqual({ attachments: [IMAGE_UPLOAD], failed: true });
    consoleError.mockRestore();
  });
});
