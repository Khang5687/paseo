import { describe, expect, it } from "vitest";
import { buildMediaPickSpeech, isAttachMediaCommand } from "./voice-attach-media.js";

const FILE = {
  type: "uploaded_file" as const,
  id: "f1",
  fileName: "clip.mp4",
  mimeType: "video/mp4",
  size: 10,
  path: "/tmp/uploads/f1/clip.mp4",
};

describe("isAttachMediaCommand", () => {
  it.each([
    "attach a photo",
    "Send a picture.",
    "add a video",
    "attach photos",
    "Okay, attach a photo please",
    "send some photos and videos",
    "Gửi ảnh",
    "đính kèm ảnh",
    "gửi video",
    "thêm một hình",
  ])("opens the picker for %j", (spoken) => {
    expect(isAttachMediaCommand(spoken)).toBe(true);
  });

  it.each([
    "send a picture of the bug to Bob",
    "can you attach the photo I sent yesterday to the issue",
    "photos",
    "attach the logs",
    "gửi ảnh cho anh Nam",
  ])("leaves %j for the agent", (spoken) => {
    expect(isAttachMediaCommand(spoken)).toBe(false);
  });
});

describe("buildMediaPickSpeech", () => {
  it("counts what was attached and asks for the message", () => {
    expect(buildMediaPickSpeech({ attachments: [FILE, FILE], tooLarge: [], failed: false })).toBe(
      "Attached 2. Say your message.",
    );
  });

  it("says a closed picker attached nothing", () => {
    expect(buildMediaPickSpeech(null)).toBe("No photos attached.");
    expect(buildMediaPickSpeech({ attachments: [], tooLarge: [], failed: false })).toBe(
      "No photos attached.",
    );
  });

  it("says a file was over the upload limit when one was left out", () => {
    expect(
      buildMediaPickSpeech({ attachments: [FILE], tooLarge: ["big.mov"], failed: false }),
    ).toBe("Attached 1. One file is over the upload limit and was left out. Say your message.");
    expect(
      buildMediaPickSpeech({ attachments: [], tooLarge: ["a.mov", "b.mov"], failed: false }),
    ).toBe("2 files are over the upload limit and were left out.");
  });

  it("says when the pick broke", () => {
    expect(buildMediaPickSpeech({ attachments: [], tooLarge: [], failed: true })).toBe(
      "I couldn't attach those.",
    );
  });
});
