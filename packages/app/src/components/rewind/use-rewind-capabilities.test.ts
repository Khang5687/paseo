import {
  assert as assertProperty,
  asyncProperty,
  boolean,
  constantFrom,
  record as shape,
} from "fast-check";
import { describe, expect, test } from "vitest";
import { i18n } from "@/i18n/i18next";
import type { SupportedLocale } from "@/i18n/locales";
import {
  getRewindCommandItems,
  getRewindMenuItems,
  resolveRewindMenuItems,
} from "./use-rewind-capabilities";

interface RewindWords {
  removes: RegExp;
  message: RegExp;
  files: RegExp;
  forGood: RegExp;
}

/** How each language says "remove", "message", "files" and "you cannot undo this". */
const WORDS: Record<SupportedLocale, RewindWords> = {
  ar: { removes: /إزالة|يزيل/, message: /رسا/, files: /الملفات/, forGood: /لا يمكنك التراجع/ },
  en: { removes: /remove/i, message: /message/, files: /files/, forGood: /cannot undo/ },
  es: { removes: /quita/i, message: /mensaje/, files: /archivos/, forGood: /deshacer/ },
  fr: { removes: /retire/i, message: /message/, files: /fichiers/, forGood: /annuler/ },
  ja: { removes: /消/, message: /メッセージ/, files: /ファイル/, forGood: /元に戻せません/ },
  ko: { removes: /지우|지웁/, message: /메시지/, files: /파일/, forGood: /되돌릴 수 없습니다/ },
  "pt-BR": { removes: /remove/i, message: /mensage/, files: /arquivos/, forGood: /desfazer/ },
  ru: { removes: /убра|убира/i, message: /сообщени/, files: /файлы/i, forGood: /нельзя отменить/ },
  vi: { removes: /xóa/i, message: /tin nhắn/, files: /tệp/i, forGood: /không hoàn tác được/i },
  "zh-CN": { removes: /删除/, message: /消息/, files: /文件/, forGood: /无法撤销/ },
};

test("rule: every way to go back says if it removes messages or changes files, and that it is for good", async () => {
  await assertProperty(
    asyncProperty(
      constantFrom(...(Object.keys(WORDS) as SupportedLocale[])),
      shape({
        supportsRewindConversation: boolean(),
        supportsRewindFiles: boolean(),
        supportsRewindBoth: boolean(),
      }),
      async (language, capabilities) => {
        const t = await i18n.changeLanguage(language);
        const words = WORDS[language];
        const inMenu = getRewindMenuItems(capabilities, t).map(({ mode, label }) => ({
          mode,
          text: label,
          note: t("consequences.rewind.note"),
        }));
        const inCommandCenter = getRewindCommandItems(capabilities, t).map(
          ({ mode, description }) => ({ mode, text: description, note: description }),
        );
        for (const { mode, text, note } of [...inMenu, ...inCommandCenter]) {
          expect({
            text,
            removesMessages: words.removes.test(text) && words.message.test(text),
            changesFiles: words.files.test(text),
            forGood: words.forGood.test(note),
          }).toEqual({
            text,
            removesMessages: mode !== "files",
            changesFiles: mode !== "conversation",
            forGood: true,
          });
        }
      },
    ),
  );
  await i18n.changeLanguage("en");
});

test("says that Rewind conversation removes the messages", () => {
  const items = getRewindMenuItems(
    { supportsRewindConversation: true, supportsRewindFiles: true, supportsRewindBoth: true },
    i18n.t,
  );
  expect(items.map((item) => item.label)).toEqual([
    "Remove the messages from here on",
    "Put the files back as they were",
    "Remove the messages and put the files back",
  ]);
});

describe("resolveRewindMenuItems", () => {
  test("returns no items when the provider declares no rewind capability", () => {
    expect(
      resolveRewindMenuItems({
        supportsRewindConversation: false,
        supportsRewindFiles: false,
        supportsRewindBoth: false,
      }),
    ).toEqual([]);
  });

  test("returns only the capabilities declared by the provider", () => {
    expect(
      resolveRewindMenuItems({
        supportsRewindConversation: true,
        supportsRewindFiles: false,
        supportsRewindBoth: true,
      }),
    ).toEqual([
      {
        mode: "conversation",
        label: "Rewind conversation",
        testID: "rewind-menu-conversation",
      },
      {
        mode: "both",
        label: "Rewind conversation and files",
        testID: "rewind-menu-both",
      },
    ]);
  });

  test("uses caller-provided labels for available capabilities", () => {
    expect(
      resolveRewindMenuItems(
        {
          supportsRewindConversation: true,
          supportsRewindFiles: true,
          supportsRewindBoth: false,
        },
        {
          conversation: "Conversation label",
          files: "Files label",
          both: "Both label",
        },
      ).map((item) => item.label),
    ).toEqual(["Conversation label", "Files label"]);
  });
});
