import { array, assert as assertProperty, asyncProperty, constantFrom } from "fast-check";
import { parseMarkdown } from "react-native-enriched-markdown/src/web/parseMarkdown";
import type { ASTNode } from "react-native-enriched-markdown/src/web/types";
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

describe("what the phone shows of a marked reply", () => {
  const FLAGS = { latexMath: true, hardSoftBreaks: true, admonitions: true };

  /** Every letter with the formatting around it, and which of them are marked. */
  async function shown(markdown: string, isMarked: boolean) {
    const letters: string[] = [];
    let marked = "";
    const collect = (node: ASTNode, around: string, inMark: boolean) => {
      const isMark = node.type === "Highlight";
      const path = isMark ? around : `${around} ${node.type} ${node.attributes?.url ?? ""}`;
      for (const letter of node.content ?? "") {
        if (!letter.trim()) continue;
        letters.push(`${letter} in${path}`);
        if (inMark) marked += letter;
      }
      node.children?.forEach((child) => collect(child, path, inMark || isMark));
    };
    collect(await parseMarkdown(markdown, { ...FLAGS, highlight: isMarked }), "", false);
    return { letters, marked };
  }

  const PARTS = [
    "the web page",
    "**Web**",
    "**a web of the web**",
    "***web***",
    "__the web__",
    "*the web*",
    "_web_",
    "~~web~~",
    "[the web](https://web.example/the)",
    "[web](src/web.ts)",
    "**see [the web](https://web.example/x) now**",
    "[the **web** page](https://web.example/x)",
    "![the web](https://web.example/a.png)",
    "`the web`",
    "<https://web.example/the>",
    "https://web.example/the",
    "snake_web_case",
    "the (web) [1] page",
    "\\*web\\*",
    "\\[web](src/web.ts)",
    "\\**web**",
    "a &amp; web",
    "~/web/a.ts",
    "x=1",
    "2 * 3",
    "$the_web$",
  ];
  const NEEDLES = [
    ..."web the a 1 2 x x=1 amp web_case ~/web **w b* [the ](".split(" "),
    ..."* ** [ ] ( ) ` _ ~ < > & ; \\ = # - | ! . / : $ +".split(" "),
    "the web",
    "e w",
    "of the web",
    "the ",
    " web",
  ];
  const text = array(
    array(constantFrom(...PARTS), { minLength: 1, maxLength: 4 }).chain((parts) =>
      constantFrom("", "- ", "1. ", "## ", "> ", "- [ ] ", "| a | ").map(
        (start) => start + parts.join(" "),
      ),
    ),
    { minLength: 1, maxLength: 3 },
  ).chain((lines) => constantFrom("\n", "\n\n").map((between) => lines.join(between)));

  it("keeps every letter and its formatting, whatever he searches for", async () => {
    await assertProperty(
      asyncProperty(text, constantFrom(...NEEDLES), async (source, needle) => {
        const marked = await shown(markMarkdownSource(source, needle), true);
        const plain = await shown(source, false);
        expect(marked.letters).toEqual(plain.letters);
      }),
      { numRuns: 1000 },
    );
  });

  it.each([
    { source: "**a web of the web page**", needle: "web", marked: "webweb" },
    { source: "[the web page](src/web.ts)", needle: "web", marked: "web" },
    { source: "**Web** and web", needle: "*", marked: "" },
    { source: "[the web](src/web.ts) and the", needle: "[the", marked: "" },
    { source: "see arr[0] and *.ts", needle: "[0]", marked: "[0]" },
    { source: "$5 for the web, $6 more", needle: "web", marked: "web" },
    { source: "see src/*.ts", needle: "*.ts", marked: "*.ts" },
    { source: "in ~/web/snake_case", needle: "~/web/snake_", marked: "~/web/snake_" },
  ])("marks $needle in $source", async ({ source, needle, marked }) => {
    expect((await shown(markMarkdownSource(source, needle), true)).marked).toBe(marked);
  });
});
