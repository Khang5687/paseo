import { describe, expect, it } from "vitest";
import { countUnheldQuestions, parseHoldLine } from "./question-hold.js";

describe("parseHoldLine", () => {
  it("reads a ⏸️ line at a line start: several labels, bold or plain, and the reason", () => {
    const lines = [
      "⏸️ Q742 Q743 Q744: after the demo page",
      "⏸ **Q745**, **Q746** and q747: waiting on the build",
      "⏸️ Q748",
      "⏸️ Q749 Q749: once",
      "- ⏸️ Q750: a bullet is prose",
      "I hold ⏸️ Q751 here too.",
      "⏸️ no label: ignored",
    ];
    expect(lines.map(parseHoldLine)).toEqual([
      { labels: ["Q742", "Q743", "Q744"], reason: "after the demo page" },
      { labels: ["Q745", "Q746", "Q747"], reason: "waiting on the build" },
      { labels: ["Q748"], reason: "" },
      { labels: ["Q749"], reason: "once" },
      null,
      null,
      null,
    ]);
  });
});

describe("countUnheldQuestions", () => {
  it("counts only the questions that are not on hold", () => {
    const hold = { reason: "after the demo", heldAt: "2026-11-29T00:00:00.000Z" };
    expect(countUnheldQuestions([{}, { hold }, {}])).toBe(2);
    expect(countUnheldQuestions([{ hold }])).toBe(0);
    expect(countUnheldQuestions(undefined)).toBe(0);
  });
});
