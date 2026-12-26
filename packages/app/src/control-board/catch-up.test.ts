import { describe, expect, it } from "vitest";
import { i18n } from "@/i18n/i18next";
import { catchUpParts, catchUpWords, type CatchUpCounts } from "./catch-up";

describe("the catch-up line", () => {
  const words = (counts: CatchUpCounts) => catchUpWords(catchUpParts(counts), i18n.t);

  it("says every count in order: waiting, finished, failed", () => {
    expect(words({ waiting: 6, finished: 4, failed: 1 })).toBe("6 waiting · 4 finished · 1 failed");
  });

  it("leaves out a part at zero", () => {
    expect(words({ waiting: 0, finished: 2, failed: 1 })).toBe("2 finished · 1 failed");
    expect(words({ waiting: 3, finished: 0, failed: 0 })).toBe("3 waiting");
    expect(words({ waiting: 0, finished: 0, failed: 1 })).toBe("1 failed");
    expect(catchUpParts({ waiting: 1, finished: 0, failed: 2 })).toEqual([
      { kind: "waiting", count: 1 },
      { kind: "failed", count: 2 },
    ]);
  });

  it("has no part when all are zero", () => {
    expect(catchUpParts({ waiting: 0, finished: 0, failed: 0 })).toEqual([]);
  });

  it("uses the app language's plural forms", async () => {
    await i18n.changeLanguage("ru");
    try {
      expect(words({ waiting: 1, finished: 3, failed: 0 })).toBe("1 ждёт · 3 завершены");
    } finally {
      await i18n.changeLanguage("en");
    }
  });
});
