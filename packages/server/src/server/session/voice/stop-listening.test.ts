import { describe, expect, test } from "vitest";

import { isStopListeningCommand } from "./stop-listening.js";

describe("isStopListeningCommand", () => {
  test.each([
    "stop listening",
    "Stop listening.",
    "STOP LISTENING!",
    "Stop listening to me.",
    "voice off",
    "Voice off.",
    // filler before and after, "over" in Say over mode
    "Okay, stop listening.",
    "Hey, please stop listening now",
    "Stop listening, over.",
    "Stop listening. Ober.",
    "Stop listening please.",
    // Vietnamese, with accents, without them, and with polite endings
    "Tắt nghe.",
    "tắt nghe đi",
    "tat nghe",
    "Đừng nghe nữa.",
    "đừng nghe nữa nhé",
    "dung nghe nua",
    "Tắt giọng nói.",
    "Làm ơn tắt giọng nói đi.",
    // NFD text, as some STT engines return it
    "Tắt nghe".normalize("NFD"),
  ])("%j turns voice off", (transcript) => {
    expect(isStopListeningCommand(transcript)).toBe(true);
  });

  test.each([
    "",
    "stop",
    "listening",
    "off",
    "I told it to stop listening for events",
    "Stop listening to the websocket and close it",
    "Please make the daemon stop listening on port 6767",
    "The voice off switch is broken",
    "Turn the voice off in settings and then fix the layout",
    "Don't stop listening",
    "tắt nghe hàm này đi và sửa lỗi",
    "Đừng nghe nữa, hãy đọc file config",
    "tắt",
  ])("%j is plain talk", (transcript) => {
    expect(isStopListeningCommand(transcript)).toBe(false);
  });
});
