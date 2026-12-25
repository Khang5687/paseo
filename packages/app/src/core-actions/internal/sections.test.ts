import { assert as assertProperty, asyncProperty, boolean, constantFrom, record } from "fast-check";
import { describe, expect, it } from "vitest";
import { i18n } from "@/i18n/i18next";
import { LANGUAGE_OPTIONS } from "@/i18n/locales";
import { en } from "@/i18n/resources/en";
import { createRecordingCoreRegistries } from "../testing";
import { buildShortcutSections } from "./sections";

const LANGUAGES = LANGUAGE_OPTIONS.map(({ value }) => value).filter((value) => value !== "system");

it("rule: every shortcut has its name in the language he picked", async () => {
  const bindings = createRecordingCoreRegistries({}).keybindings.getBindings();
  await assertProperty(
    asyncProperty(
      constantFrom(...LANGUAGES),
      record({ isMac: boolean(), usesDesktopBindings: boolean() }),
      async (language, platform) => {
        await i18n.loadLanguages(language);
        const translate = i18n.getFixedT(language);
        // What the page has no name for in his language, it shows as the key or in English.
        const unnamed: string[] = [];
        const sections = buildShortcutSections({
          bindings,
          platform,
          translate: (key) => {
            if (!i18n.exists(key, { lng: language, fallbackLng: [] })) unnamed.push(key);
            return translate(key);
          },
        });
        expect(sections.flatMap(({ rows }) => rows).length).toBeGreaterThan(20);
        expect(unnamed).toEqual([]);
      },
    ),
    { numRuns: 40 },
  );
});

function englishText(key: string): unknown {
  let node: unknown = en;
  for (const part of key.split(".")) {
    if (typeof node !== "object" || node === null) return undefined;
    node = (node as Record<string, unknown>)[part];
  }
  return node;
}

describe("buildShortcutSections", () => {
  it("names every core section and row with a translation key", () => {
    const untranslated: string[] = [];
    buildShortcutSections({
      bindings: [],
      platform: { isMac: false, usesDesktopBindings: true },
      translate: (key) => {
        if (typeof englishText(key) !== "string") untranslated.push(key);
        return key;
      },
    });
    expect(untranslated).toEqual([]);
  });
});
