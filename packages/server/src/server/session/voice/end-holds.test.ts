import { describe, expect, test } from "vitest";

import { endsUnfinished } from "./end-holds.js";

describe("endsUnfinished", () => {
  test.each([
    "Run the tests and",
    "I think we should rename it because",
    "Open the file explorer to",
    "Fix it with",
    "Fix it, but",
    "Add a",
    "Check the",
    "Do this or",
    "It is broken so",
    "RUN THE TESTS AND",
    "Run the tests and,",
  ])("English connector, no sentence end: %s", (text) => {
    expect(endsUnfinished(text)).toBe(true);
  });

  test.each([
    "Chạy các bài kiểm tra rồi",
    "Anh muốn em xem lại trang đăng nhập và",
    "Vấn đề là",
    "Cứ làm đi mà",
    "Làm cái này thì",
    "Em làm nhưng",
    "Anh nói với",
    "Tên của",
    "Đưa cho",
    "Fix cái bug đăng nhập và",
    // Decomposed Unicode, as some speech-to-text engines emit it.
    "Chạy test rồi".normalize("NFD"),
  ])("Vietnamese connector: %s", (text) => {
    expect(endsUnfinished(text)).toBe(true);
  });

  test.each(["Take the number", "Cho anh số", "Lấy số", "Take number 42", "Add 5 and 7"])(
    "number, or a word that announces one: %s",
    (text) => {
      expect(endsUnfinished(text)).toBe(true);
    },
  );

  test.each([
    "Wait",
    "Wait.",
    "wait a second",
    "Hold on.",
    "Hold on a sec",
    "Khoan",
    "Khoan đã.",
    "Chờ chút",
    "Đợi đã",
    "Để anh nghĩ đã",
    "Để em nghĩ",
    "Run it, wait",
  ])("spoken wait, even with a full stop: %s", (text) => {
    expect(endsUnfinished(text)).toBe(true);
  });

  test.each([
    "Run the tests.",
    "Yes, go ahead.",
    "I think so.",
    "Is that what you want to?",
    "Được rồi.",
    "Xong rồi!",
    "Open issue 42.",
    "Fix the login bug",
    "Fix cái bug đăng nhập",
    "Cảm ơn em",
    "",
    "   ",
  ])("finished, or nothing to hold: %s", (text) => {
    expect(endsUnfinished(text)).toBe(false);
  });

  test("a hold word inside the sentence does not hold it", () => {
    expect(endsUnfinished("And then run the tests")).toBe(false);
    expect(endsUnfinished("Wait for the build to finish")).toBe(false);
    expect(endsUnfinished("I can't wait.")).toBe(false);
  });
});
