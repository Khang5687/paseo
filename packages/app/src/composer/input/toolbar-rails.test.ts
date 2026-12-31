import { describe, expect, it } from "vitest";
import { composerToolbarOverhang, resolveComposerLeadingEdge } from "./toolbar-rails";

describe("composer toolbar rails", () => {
  it("hangs each end highlight far enough to put its ink on the text rail and nests a trailing disc into the corner", () => {
    // The 36pt highlight around the plus's ink (14/24 of a 20pt glyph, plus its 1.75 stroke).
    expect(composerToolbarOverhang("attach", "touch", false)).toBeCloseTo(
      (36 - (14 * 20) / 24 - 1.75) / 2,
    );
    expect(composerToolbarOverhang("label", "touch", false)).toBe(8);
    expect(composerToolbarOverhang("none", "touch", false)).toBe(0);
    // A 36pt disc centred in the 44pt row sits 8 from the bottom edge, so it sits 8 from the side.
    expect(composerToolbarOverhang("disc", "touch", false)).toBe(8);
  });

  it("keeps the same ink on the rail and the same nesting with bigger buttons", () => {
    // 44pt highlights reach 4 further out on each side, so what they paint stays put.
    expect(composerToolbarOverhang("attach", "touch", true)).toBeCloseTo(
      composerToolbarOverhang("attach", "touch", false) + 4,
    );
    // A 44pt disc fills the row and sits 4 from the bottom edge, so it sits 4 from the side.
    expect(composerToolbarOverhang("disc", "touch", true)).toBe(12);
  });

  it("keeps the pointer row's flat overhang", () => {
    for (const edge of ["attach", "disc", "label", "none"] as const) {
      expect(composerToolbarOverhang(edge, "pointer", false)).toBe(6);
      expect(composerToolbarOverhang(edge, "pointer", true)).toBe(6);
    }
  });

  it("starts the row on attach, else on the agent controls", () => {
    expect(resolveComposerLeadingEdge({ showsAttach: true, showsAgentControls: true })).toBe(
      "attach",
    );
    expect(resolveComposerLeadingEdge({ showsAttach: false, showsAgentControls: true })).toBe(
      "label",
    );
    expect(resolveComposerLeadingEdge({ showsAttach: false, showsAgentControls: false })).toBe(
      "none",
    );
  });
});
