import {
  array,
  assert as assertProperty,
  constantFrom,
  oneof,
  property,
  string,
  tuple,
} from "fast-check";
import { describe, expect, it } from "vitest";
import { formatAnswerLine } from "./question-answer-line.js";

const PICKED = { pick: true, text: "" };

describe("formatAnswerLine", () => {
  it("quotes a tapped pick as the agent's, and says plain yes when there is none", () => {
    const question = { label: "Q452", title: "Where", pick: "I put it on the Omen" };
    expect(formatAnswerLine(question, PICKED, true)).toBe(
      'Q452 (Where) go with the agent\'s pick "I put it on the Omen"',
    );
    expect(formatAnswerLine(question, PICKED, false)).toBe(
      'Q452 (Where) yes: the agent\'s pick "I put it on the Omen"',
    );
    for (const goWithPick of [true, false]) {
      expect(formatAnswerLine({ ...question, pick: null }, PICKED, goWithPick)).toBe(
        "Q452 (Where) yes",
      );
      expect(formatAnswerLine(question, { pick: false, text: "on the Mac" }, goWithPick)).toBe(
        "Q452 (Where) on the Mac",
      );
    }
  });

  it("rule: the whole pick stands on one line, and never as his own words", () => {
    const words = oneof(
      constantFrom('use "one key" here', "Yes: A", "no", "Q3 no", "later?", 'a "', "Đổi màu 🙂"),
      string({ minLength: 1 }).filter((text) => text.trim() !== ""),
    );
    const lineBreak = constantFrom("\n", "\n\n", "\r\n", "\u2028");
    const pick = tuple(array(words, { minLength: 1, maxLength: 4 }), lineBreak);
    assertProperty(
      property(pick, ([lines, gap]) => {
        const question = { label: "Q1", title: "Theme", pick: lines.join(gap) };
        const line = formatAnswerLine(question, PICKED, true);
        const quoted = /^Q1 \(Theme\) go with the agent's pick "(.*)"$/u.exec(line)?.[1];
        const plain = (text: string) => text.split(/\s+/).filter(Boolean).join(" ");
        expect(plain(quoted ?? "")).toBe(plain(question.pick));
      }),
    );
  });
});
