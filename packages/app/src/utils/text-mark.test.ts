import { describe, expect, it } from "vitest";
import { THEME_OPTIONS, type Theme } from "@/styles/theme";
import { contrastRatio, mixHexColors } from "@/utils/color";
import { findMarkStyle, findTextMarks, markMarkdownSource } from "./text-mark";

const THEMES = THEME_OPTIONS.flatMap((option) => ("theme" in option ? [option] : []));

const hexPair = (channel: number) => channel.toString(16).padStart(2, "0");

describe("findMarkStyle", () => {
  const drawn = (theme: Theme, surface: string, left: number) => {
    const { backgroundColor, color } = findMarkStyle(theme.colors, left);
    const [r, g, b, alpha] = (backgroundColor.match(/[\d.]+/g) ?? []).map(Number);
    const mark = mixHexColors(surface, `#${[r, g, b].map(hexPair).join("")}`, alpha);
    return {
      apart: contrastRatio(surface, mark),
      ink: contrastRatio(color ?? theme.colors.foreground, mark),
    };
  };

  it.each(THEMES)("stands out in a reply and in his bubble: $name", ({ theme }) => {
    const { surface0, surface3 } = theme.colors;
    for (const surface of [surface0, surface3]) {
      expect(drawn(theme, surface, 1).apart).toBeGreaterThanOrEqual(3);
      expect(drawn(theme, surface, 1).ink).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(THEMES)("keeps the words readable in every step of its fade: $name", ({ theme }) => {
    const steps = [7, 6, 5, 4, 3, 2, 1].map((step) => step / 8);
    for (const surface of [theme.colors.surface0, theme.colors.surface3]) {
      const inks = steps.map((left) => drawn(theme, surface, left).ink);
      // The Nikus theme's own text is soft already.
      expect(Math.min(...inks)).toBeGreaterThanOrEqual(2.5);
    }
  });
});

describe("findTextMarks", () => {
  it("finds every occurrence, ignoring case", () => {
    expect(findTextMarks("Desk and libredesk", "desk")).toEqual([
      { start: 0, end: 4 },
      { start: 14, end: 18 },
    ]);
  });

  it("finds nothing for an empty word", () => {
    expect(findTextMarks("desk", "  ")).toEqual([]);
  });

  it("reads white space and accents as the search does", () => {
    const ranges = (needle: string, anyAccent: boolean) =>
      findTextMarks("sửa  được\nlỗi", needle, { anyAccent });
    expect(ranges("sửa được lỗi", false)).toEqual([{ start: 0, end: 13 }]);
    expect(ranges("duoc loi", true)).toEqual([{ start: 5, end: 13 }]);
    expect(ranges("duoc loi", false)).toEqual([]);
  });

  it("treats the word as text, not a pattern", () => {
    expect(findTextMarks("a+b and ab", "a+b")).toEqual([{ start: 0, end: 3 }]);
  });
});

describe("markMarkdownSource", () => {
  it("marks the word inside other words, as the search found it", () => {
    expect(markMarkdownSource("Close the libredesk ticket", "desk")).toBe(
      "Close the libre==desk== ticket",
    );
  });

  it("marks words that continue on the next line, but not in the next paragraph", () => {
    expect(markMarkdownSource("close the desk\nticket now", "desk ticket")).toBe(
      "close the ==desk==\n==ticket== now",
    );
    expect(markMarkdownSource("the desk\n\nticket", "desk ticket")).toBe("the desk\n\nticket");
  });

  it("marks accented words for a query typed without accents", () => {
    expect(markMarkdownSource("sửa được", "duoc", { anyAccent: true })).toBe("sửa ==được==");
  });

  it("leaves code blocks alone", () => {
    const source = ["desk", "```sh", "echo desk", "```", "desk"].join("\n");
    expect(markMarkdownSource(source, "desk")).toBe(
      ["==desk==", "```sh", "echo desk", "```", "==desk=="].join("\n"),
    );
  });

  it("leaves a tilde fence alone until its own closer", () => {
    const source = ["~~~", "desk", "```", "desk", "~~~", "desk"].join("\n");
    expect(markMarkdownSource(source, "desk")).toBe(
      ["~~~", "desk", "```", "desk", "~~~", "==desk=="].join("\n"),
    );
  });

  it("leaves code spans, link targets and autolinks alone", () => {
    expect(
      markMarkdownSource("`desk` [desk](https://desk.example) <https://desk.example>", "desk"),
    ).toBe("`desk` ==[desk](https://desk.example)== <https://desk.example>");
  });

  it("returns the source unchanged for a word it cannot mark", () => {
    expect(markMarkdownSource("a == b", "==")).toBe("a == b");
    expect(markMarkdownSource("desk", " ")).toBe("desk");
  });
});
