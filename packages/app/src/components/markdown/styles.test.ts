import {
  assert as assertProperty,
  boolean,
  constantFrom,
  integer,
  property,
  tuple,
} from "fast-check";
import { expect, it } from "vitest";
import { REGISTERED_THEMES, type Theme } from "@/styles/theme";
import { parseHexColor } from "@/utils/color";
import { createMarkdownStyles } from "./styles";

const builtInThemes = constantFrom<Theme>(...Object.values(REGISTERED_THEMES));
const channel = integer({ min: 0, max: 255 });
const nudge = integer({ min: -80, max: 80 });
const hex = (channels: readonly number[]) =>
  `#${channels
    .map((value) => Math.min(255, Math.max(0, value)).toString(16).padStart(2, "0"))
    .join("")}`;

/** Themes from plugins pick both colors freely, also close to each other. */
const pluginThemes = tuple(
  builtInThemes,
  tuple(channel, channel, channel),
  tuple(nudge, nudge, nudge),
).map(([theme, text, away]) => {
  const colors = {
    ...theme.colors,
    foreground: hex(text),
    accentBright: hex(text.map((value, index) => value + away[index])),
  };
  return Object.assign({}, theme, { colors }) as Theme;
});

/** How far apart two colors are, 0 for the same one and about 440 for black and white. */
function distance(a: string, b: string): number {
  const other = parseHexColor(b)!;
  return Math.hypot(...parseHexColor(a)!.map((value, index) => (value - other[index]) * 255));
}

function linkLooks(theme: Theme, muted: boolean) {
  const { markdownStyle } = createMarkdownStyles(theme, { muted, blockGap: 16 });
  const text = markdownStyle.paragraph!.color as string;
  return [markdownStyle.link!, ...Object.values(markdownStyle.linkVariants!)].map((link) => ({
    apart: distance(link.color as string, text),
    underline: link.underline === true,
  }));
}

it("rule: a link can be told from the words around it in every theme", () => {
  assertProperty(
    property(
      constantFrom(builtInThemes, pluginThemes).chain((themes) => themes),
      boolean(),
      (theme, muted) => {
        for (const { apart, underline } of linkLooks(theme, muted)) {
          expect(underline || apart >= 40).toBe(true);
        }
      },
    ),
  );
});

it("underlines links in Zinc, where they are as white as the text, and not in the default theme", () => {
  expect(linkLooks(REGISTERED_THEMES.darkZinc, false).every((link) => link.underline)).toBe(true);
  expect(linkLooks(REGISTERED_THEMES.dark, false).some((link) => link.underline)).toBe(false);
});
