import { describe, expect, it } from "vitest";
import { en } from "@/i18n/resources/en";
import { buildShortcutSections } from "./sections";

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
