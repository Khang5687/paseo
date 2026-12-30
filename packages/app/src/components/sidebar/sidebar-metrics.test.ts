import { assert as assertProperty, constantFrom, integer, property } from "fast-check";
import { describe, expect, it } from "vitest";
import { iconSizeFor, type ControlSizing } from "@/components/ui/control-geometry";

import { initialUiBaseFontSize } from "@/constants/presentation";
import { FONT_SIZE } from "@/styles/theme";
import { MAX_UI_BASE_FONT_SIZE, MIN_UI_BASE_FONT_SIZE } from "@/hooks/use-settings";
import {
  sidebarMetrics,
  leadingLineGap,
  SIDEBAR_SECTION_RULE,
  type SidebarItemKind,
} from "./sidebar-metrics";

// The unit runtime has no touch primary pointer: `xs` holds the touch value, `md` the pointer one.
interface Layout {
  xs: number;
  md: number;
}
const BREAKPOINT = { touch: "xs", pointer: "md" } as const satisfies Record<ControlSizing, string>;
function at(value: unknown, sizing: ControlSizing): number {
  return (value as Layout)[BREAKPOINT[sizing]];
}

const metrics = sidebarMetrics(initialUiBaseFontSize);
const KINDS: SidebarItemKind[] = ["row", "headerRow", "groupHeader", "link"];
const SIZINGS: ControlSizing[] = ["touch", "pointer"];
/** The two distances the sidebar spaces sections by. */
const TITLE_TO_CONTENT = { touch: 16, pointer: 21 };
const SECTION_TO_TITLE = { touch: 32, pointer: 29 };

/**
 * Where each kind draws, from its own layout: a one-line item centres its glyph or label, a
 * workspace row centres its avatar on its title line, and touch-sized ends on its meta line.
 */
function drawnContent(kind: SidebarItemKind, sizing: ControlSizing) {
  const height = at(
    {
      row: metrics.rowHeight,
      link: metrics.linkHeight,
      groupHeader: metrics.groupHeight,
      headerRow: metrics.compactHeight,
    }[kind],
    sizing,
  );
  const glyph = iconSizeFor("md")[sizing];
  if (kind === "link") {
    const inset = (height - metrics.textLine) / 2;
    return { top: inset, bottomInset: inset };
  }
  if (kind === "row") {
    const avatarInset = metrics.rowPadding + (metrics.titleLine - glyph) / 2;
    return {
      top: avatarInset,
      bottomInset: sizing === "touch" ? metrics.rowPadding : avatarInset,
    };
  }
  const inset = (height - glyph) / 2;
  return { top: inset, bottomInset: inset };
}

describe("sidebar section spacing", () => {
  for (const sizing of SIZINGS) {
    describe(sizing, () => {
      for (const kind of KINDS) {
        it(`puts the first ${kind}'s glyph the same distance under the title line`, () => {
          const titleToGlyph =
            at(metrics.sectionBottom, sizing) +
            at(metrics.lead(kind), sizing) +
            drawnContent(kind, sizing).top;
          expect(titleToGlyph).toBe(TITLE_TO_CONTENT[sizing]);
        });

        it(`puts the next title line the same distance under a last ${kind}`, () => {
          const contentToTitle =
            drawnContent(kind, sizing).bottomInset +
            metrics.itemGap +
            at(metrics.tail(kind), sizing) +
            at(SIDEBAR_SECTION_RULE, sizing) +
            at(metrics.sectionTop, sizing);
          expect(contentToTitle).toBe(SECTION_TO_TITLE[sizing]);
        });
      }
    });
  }

  it("ends a folded touch section as an open one ends, and stacks folded pointer bars", () => {
    const foldedTitleToNextTitle = (sizing: ControlSizing) =>
      at(metrics.sectionBottom, sizing) +
      at(metrics.foldedTail, sizing) +
      at(SIDEBAR_SECTION_RULE, sizing) +
      at(metrics.sectionTop, sizing);
    expect(foldedTitleToNextTitle("touch")).toBe(SECTION_TO_TITLE.touch);
    expect(at(metrics.foldedTail, "pointer")).toBe(0);
  });

  it("draws section rules only pointer-sized", () => {
    expect(at(SIDEBAR_SECTION_RULE, "touch")).toBe(0);
    expect(at(SIDEBAR_SECTION_RULE, "pointer")).toBe(1);
  });

  it("puts the first title under the phone's close-button line as under a section", () => {
    const LINE = 44;
    const glyph = iconSizeFor("sm");
    const gap = leadingLineGap(LINE, glyph);
    for (const sizing of SIZINGS) {
      const glyphToTitle =
        (LINE - glyph[sizing]) / 2 +
        at(gap, sizing) +
        at(SIDEBAR_SECTION_RULE, sizing) +
        at(metrics.sectionTop, sizing);
      expect(glyphToTitle).toBe(SECTION_TO_TITLE[sizing]);
    }
  });
});

/** From the top of "Å" to the bottom of "g", as a part of the text size, in every system font. */
const LETTER_HEIGHT = 1.2;

it("rule: at any text size a chat or project name in the sidebar shows its letters whole", () => {
  assertProperty(
    property(
      integer({ min: MIN_UI_BASE_FONT_SIZE, max: MAX_UI_BASE_FONT_SIZE }),
      // The text size a computer and a phone start with.
      constantFrom(14, 15),
      (size, defaultSize) => {
        const { titleLine, metaLine, groupFontSize } = sidebarMetrics(size, defaultSize);
        expect(titleLine).toBeGreaterThanOrEqual(size * LETTER_HEIGHT);
        expect(titleLine).toBeGreaterThanOrEqual(groupFontSize * LETTER_HEIGHT);
        const smallText = Math.round((FONT_SIZE.sm * size) / FONT_SIZE.base);
        expect(metaLine).toBeGreaterThanOrEqual(smallText * LETTER_HEIGHT);
      },
    ),
  );
});

it("gives a chat name at the biggest text size a line higher than its 21 px letters", () => {
  expect(sidebarMetrics(21, 15).titleLine).toBe(28);
});

describe("sidebar rows scale with the interface size", () => {
  it("uses the current platform default", () => {
    expect(sidebarMetrics(initialUiBaseFontSize).scale).toBe(1);
    expect(sidebarMetrics(21).scale).toBe(21 / initialUiBaseFontSize);
  });
  it.each([
    { baseline: 14, title: 30, group: 45, lead: 5.5, tail: 13.5 },
    { baseline: 15, title: 28, group: 42, lead: 5, tail: 13 },
  ])("scales geometry from $baseline", ({ baseline: base, title, group, lead, tail }) => {
    expect(sidebarMetrics(10, base).scale).toBe(1);
    expect(sidebarMetrics(base, base).scale).toBe(1);
    const enlarged = sidebarMetrics(21, base);
    expect(enlarged.itemGap).toBe(3);
    expect(enlarged.titleLine).toBe(title);
    expect(at(enlarged.groupHeight, "pointer")).toBe(group);
    expect(at(enlarged.lead("groupHeader"), "pointer")).toBe(lead);
    expect(at(enlarged.tail("groupHeader"), "pointer")).toBe(tail);
  });
});

it("adds a rule without shrinking the scaled desktop header", () => {
  const { sectionHeight, ruledHeight } = sidebarMetrics(16, 14);
  expect(at(ruledHeight, "pointer")).toBe(at(sectionHeight, "pointer") + 1);
});
