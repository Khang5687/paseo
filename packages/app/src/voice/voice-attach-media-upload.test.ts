import { describe, expect, it, vi } from "vitest";
import type { UploadedFileAttachment } from "@getpaseo/protocol/messages";
import { FILE_UPLOAD_MAX_BYTES } from "@/attachments/upload-limit";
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

function video(fileName: string, size: number | null, bytes = new Uint8Array([1, 2, 3])) {
  const readBytes = vi.fn(async () => bytes);
  const item: VoiceMediaItem = { kind: "video", fileName, mimeType: "video/mp4", size, readBytes };
  return { item, readBytes };
}

interface UploadResult {
  requestId: string;
  file: UploadedFileAttachment | null;
  error: string | null;
}

function uploader() {
  const uploadFile = vi.fn(
    async (input: {
      fileName: string;
      mimeType: string;
      bytes: Uint8Array;
    }): Promise<UploadResult> => ({
      requestId: "r",
      file: {
        type: "uploaded_file" as const,
        id: `id-${input.fileName}`,
        fileName: input.fileName,
        mimeType: input.mimeType,
        size: input.bytes.byteLength,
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
      uploadFile,
      uploadImages,
    });

    expect(uploadImages).toHaveBeenCalledWith([IMAGE]);
    expect(uploadFile).toHaveBeenCalledWith({
      fileName: "clip.mp4",
      mimeType: "video/mp4",
      bytes: new Uint8Array([1, 2, 3]),
    });
    expect(answer).toEqual({
      attachments: [
        IMAGE_UPLOAD,
        expect.objectContaining({ fileName: "clip.mp4", mimeType: "video/mp4" }),
      ],
    });
    expect(answer.attachments[1]).not.toHaveProperty("role");
  });

  it("leaves out a video over the limit without reading it, and keeps the rest", async () => {
    const big = video("big.mov", FILE_UPLOAD_MAX_BYTES + 1);
    const small = video("small.mp4", 3);
    const { uploadFile, uploadImages } = uploader();

    const answer = await answerVoiceMediaPick({
      pick: async () => [big.item, small.item],
      uploadFile,
      uploadImages,
    });

    expect(big.readBytes).not.toHaveBeenCalled();
    expect(answer.tooLarge).toEqual(["big.mov"]);
    expect(answer.attachments.map((file) => file.fileName)).toEqual(["small.mp4"]);
  });

  it("checks the bytes when the picker did not know the size", async () => {
    const unknown = video("desktop.mp4", null, new Uint8Array(FILE_UPLOAD_MAX_BYTES + 1));
    const { uploadFile, uploadImages } = uploader();

    const answer = await answerVoiceMediaPick({
      pick: async () => [unknown.item],
      uploadFile,
      uploadImages,
    });

    expect(uploadFile).not.toHaveBeenCalled();
    expect(answer).toEqual({ attachments: [], tooLarge: ["desktop.mp4"] });
  });

  it("answers nothing picked on cancel, and failed when the picker or an upload breaks", async () => {
    const { uploadFile, uploadImages } = uploader();
    await expect(
      answerVoiceMediaPick({ pick: async () => null, uploadFile, uploadImages }),
    ).resolves.toEqual({
      attachments: [],
    });

    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      answerVoiceMediaPick({
        pick: async () => {
          throw new Error("Photo library permission denied.");
        },
        uploadFile,
        uploadImages,
      }),
    ).resolves.toEqual({ attachments: [], failed: true });

    uploadFile.mockResolvedValueOnce({ requestId: "r", file: null, error: "disk full" });
    const answer = await answerVoiceMediaPick({
      pick: async () => [IMAGE_ITEM, video("clip.mp4", 3).item],
      uploadFile,
      uploadImages,
    });
    expect(answer).toEqual({ attachments: [IMAGE_UPLOAD], failed: true });
    consoleError.mockRestore();
  });
});
