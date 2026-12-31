import { describe, expect, it } from "vitest";
import {
  unwrapSpokenInput,
  wrapSpokenAnswers,
  wrapSpokenInput,
  type SpokenInputSource,
} from "./spoken-input.js";

// What every app and daemon from before the tag-only form reads: the whole message is the tag,
// and an instruction after it starts with this sentence.
const OLD_READER =
  /^\s*<(spoken_input|spoken-input)>([\s\S]*?)<\/\1>(?:\s*<instruction>This message was spoken by the user[\s\S]*?<\/instruction>)?\s*$/;

const said = (line: string) => ({ line, spoken: true });
const typed = (line: string) => ({ line, spoken: false });

describe("wrapSpokenInput", () => {
  it("sends a dictated message as the tag alone", () => {
    expect(wrapSpokenInput("Deploy staging.", "dictation")).toBe(
      "<spoken_input>\nDeploy staging.\n</spoken_input>",
    );
  });

  it.each<[SpokenInputSource, string]>([
    [
      "voice",
      "This message was spoken by the user, who is in voice mode and may not be looking at the chat, so respond using the speak tool only, not normal messages.",
    ],
    [
      "voice-without-speak-tool",
      "This message was spoken by the user while you were working. You have no speak tool yet, so answer in normal messages.",
    ],
  ])("adds only how to answer to a %s message", (source, reply) => {
    expect(wrapSpokenInput("Deploy staging.", source)).toBe(
      `<spoken_input>\nDeploy staging.\n</spoken_input>\n<instruction>${reply}</instruction>`,
    );
  });

  it.each<SpokenInputSource>(["voice", "voice-without-speak-tool", "dictation"])(
    "stays readable to an app or daemon from before, as %s",
    (source) => {
      expect(OLD_READER.exec(wrapSpokenInput("Run it.", source))?.[2].trim()).toBe("Run it.");
    },
  );
});

describe("wrapSpokenAnswers", () => {
  it("tags only the spoken lines, each run of them once", () => {
    expect(
      wrapSpokenAnswers([
        typed("Q5 (Theme) dark"),
        said("Q6 (Font) mono"),
        said("(Ship it) yes"),
        typed("Q8 (Icons) round"),
      ]),
    ).toBe(
      "Q5 (Theme) dark\n<spoken_input>\nQ6 (Font) mono\n(Ship it) yes\n</spoken_input>\nQ8 (Icons) round",
    );
  });

  it("is a dictated message when all were spoken, and plain text when none was", () => {
    const lines = "Q5 (Theme) dark\nQ6 (Font) mono";
    expect(wrapSpokenAnswers([said("Q5 (Theme) dark"), said("Q6 (Font) mono")])).toBe(
      wrapSpokenInput(lines, "dictation"),
    );
    expect(wrapSpokenAnswers([typed("Q5 (Theme) dark"), typed("Q6 (Font) mono")])).toBe(lines);
  });

  it.each([
    [[typed("Q5 (Theme) dark"), said("Q6 (Font) mono")]],
    [[said("Q5 (Theme) dark"), typed("Q6 (Font) mono")]],
    [[said("Q5 (Theme) dark"), typed("Q6 (Font) mono"), said("(Ship it) yes")]],
  ])("shows only the answer lines in the chat", (answers) => {
    expect(unwrapSpokenInput(wrapSpokenAnswers(answers))).toBe(
      answers.map((answer) => answer.line).join("\n"),
    );
  });
});

describe("unwrapSpokenInput", () => {
  it.each<SpokenInputSource>(["voice", "voice-without-speak-tool", "dictation"])(
    "gives back the words of a %s message",
    (source) => {
      expect(unwrapSpokenInput(wrapSpokenInput("Line one.\nLine two.", source))).toBe(
        "Line one.\nLine two.",
      );
    },
  );

  it.each([
    "<spoken_input>\nRun it.\n</spoken_input>\n<instruction>This message was spoken by the user and turned into text by speech-to-text, so words, names and numbers may be misheard or missing. Read it for meaning, not word for word. If something that matters is unclear, ask before acting.</instruction>",
    "<spoken_input>\nRun it.\n</spoken_input>\n<instruction>This message was spoken by the user in part. Only these answers were turned into text by speech-to-text, so words, names and numbers may be misheard or missing: Q6. Read those for meaning, not word for word. If something that matters is unclear, ask before acting. The user typed or tapped the other answers.</instruction>",
    "<spoken-input>\nRun it.\n</spoken-input>\n<instruction>This message was spoken by the user. Respond using the speak tool only, not normal messages, because the user may not be looking at the chat.</instruction>",
    "<spoken-input>\nRun it.\n</spoken-input>\n<instruction>This message was spoken by the user while you were working. You have no speak tool yet, so answer in normal messages.</instruction>",
    "<spoken-input>\nRun it.\n</spoken-input>",
  ])("reads envelopes from before", (text) => {
    expect(unwrapSpokenInput(text)).toBe("Run it.");
  });

  it.each([
    "Run it.",
    "Explain this: <spoken_input>Run it.</spoken_input>",
    "Explain this:\n<spoken_input>\nRun it.\n</spoken_input>",
    "<spoken_input>\nRun it.\n</spoken_input>\nWhat does that tag do?",
    "Q5 (Theme) dark\n<spoken_input>\nQ6 (Font) mono",
    "<spoken_input>Run it.</spoken_input><instruction>Explain this XML.</instruction>",
    "<spoken_input>Run it.</spoken-input>",
    "<spoken_input>unfinished",
  ])("leaves other text alone: %s", (text) => {
    expect(unwrapSpokenInput(text)).toBeNull();
  });
});
