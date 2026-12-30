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
import { formatAnswerLine, holdsAnswerLine } from "./question-answer-line.js";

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

  it("puts what he adds to a pick behind it, as his own words, on the same line", () => {
    const question = { label: "Q100", title: "Strip icons", pick: "round" };
    const both = { pick: true, text: "bigger on\nthe phone?" };
    expect(formatAnswerLine(question, both, true)).toBe(
      'Q100 (Strip icons) go with the agent\'s pick "round", and in my own words: bigger on the phone?',
    );
    expect(formatAnswerLine(question, both, false)).toBe(
      'Q100 (Strip icons) yes: the agent\'s pick "round", and in my own words: bigger on the phone?',
    );
    expect(formatAnswerLine({ ...question, pick: null }, both, true)).toBe(
      "Q100 (Strip icons) yes, and in my own words: bigger on the phone?",
    );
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

describe("holdsAnswerLine", () => {
  const question = { label: "Q100", title: "Strip icons" };
  const line = formatAnswerLine({ ...question, pick: "round" }, PICKED, true);

  it.each([
    ["behind a draft and with more under it", `First this\n${line}\n\nAnd make it blue`, true],
    ["edited, with its head whole", "Q100 (Strip icons) no, square", true],
    ["with only the head left", "Q100 (Strip icons) \nmore", false],
    ["with words in front after a Backspace", `See ${line}`, true],
    ["quoted in another question's pick", `Q99 (Font) go with the agent's pick "${line}"`, false],
    ["another question", "Q10 (Strip icons) round\nQ100 (Strip) round", false],
    ["asked by name only", "Why is Q100 slow?", false],
  ])("%s", (_case, message, holds) => {
    expect(holdsAnswerLine(message, question)).toBe(holds);
  });

  it("finds a question without a label by its title", () => {
    expect(holdsAnswerLine("(Ship it) yes", { label: null, title: "Ship it" })).toBe(true);
    expect(holdsAnswerLine("Q1 (Ship it) yes", { label: null, title: "Ship it" })).toBe(false);
  });
});
