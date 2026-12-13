import { describe, expect, it } from "vitest";
import { parseAnsweredLine } from "./question-answered.js";

describe("parseAnsweredLine", () => {
  it("reads a ✅ line at a line start with one or more labels and keeps the note", () => {
    const lines = [
      '✅ Q818: answered, you said "q828 yes"',
      "✅ Q818 Q819: answered, you said go with both",
      "✅ **Q820** and **Q821** - answered",
      "✅ q822",
      "✅ Q823 · Q823: twice",
      "- ✅ Q824: a bullet is prose",
      "Checked ✅ Q825 here too.",
      "✅ all tests pass",
      "✅ no label: ignored",
    ];
    expect(lines.map(parseAnsweredLine)).toEqual([
      { labels: ["Q818"], note: 'answered, you said "q828 yes"' },
      { labels: ["Q818", "Q819"], note: "answered, you said go with both" },
      { labels: ["Q820", "Q821"], note: "answered" },
      { labels: ["Q822"], note: "" },
      { labels: ["Q823"], note: "twice" },
      null,
      null,
      null,
      null,
    ]);
  });
});
