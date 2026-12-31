import { createInstance } from "i18next";
import { describe, expect, it, vi } from "vitest";
import { rememberPlainTranslations } from "./plain-translations";

async function createTexts() {
  const i18n = createInstance();
  const lookUp = vi.fn((answer: string) => answer);
  i18n.use({ type: "postProcessor", name: "lookUp", process: lookUp });
  await i18n.init({
    lng: "en",
    fallbackLng: "en",
    postProcess: ["lookUp"],
    resources: {
      en: {
        translation: { save: "Save", files_one: "{{count}} file", files_other: "{{count}} files" },
      },
      vi: { translation: { save: "Lưu" } },
    },
  });
  rememberPlainTranslations(i18n);
  return { i18n, lookUp };
}

describe("rememberPlainTranslations", () => {
  it("looks a plain text up once for all components", async () => {
    const { i18n, lookUp } = await createTexts();
    expect(i18n.getFixedT("en", "translation")("save")).toBe("Save");
    for (let component = 0; component < 200; component += 1) {
      expect(i18n.getFixedT("en", "translation")("save")).toBe("Save");
    }
    expect(lookUp).toHaveBeenCalledTimes(1);
  });

  it("gives the new language after a switch, also to a function made before it", async () => {
    const { i18n } = await createTexts();
    const t = i18n.getFixedT(null, "translation");
    expect(t("save")).toBe("Save");
    await i18n.changeLanguage("vi");
    expect(t("save")).toBe("Lưu");
    expect(i18n.getFixedT("en")("save")).toBe("Save");
    await i18n.changeLanguage("en");
    expect(t("save")).toBe("Save");
  });

  it("gives a text that arrives or goes later", async () => {
    const { i18n } = await createTexts();
    const t = i18n.getFixedT("vi");
    expect(t("open")).toBe("open");
    i18n.addResourceBundle("vi", "translation", { open: "Mở" }, true, true);
    expect(t("open")).toBe("Mở");
    i18n.removeResourceBundle("vi", "translation");
    expect(t("save")).toBe("Save");
  });

  it("formats a text with options each time", async () => {
    const { i18n } = await createTexts();
    const t = i18n.getFixedT("en");
    expect([1, 2, 1].map((count) => t("files", { count }))).toEqual([
      "1 file",
      "2 files",
      "1 file",
    ]);
    expect(t("missing", "Default")).toBe("Default");
    expect(t("missing")).toBe("missing");
  });
});
