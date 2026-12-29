import { describe, expect, it } from "vitest";
import {
  unwrapSpokenInput,
  wrapPartlySpokenAnswers,
  wrapSpokenInput,
  type SpokenInputSource,
} from "./spoken-input.js";

const MISHEARD = "words, names and numbers may be misheard or missing";
const ASK = "If something that matters is unclear, ask before acting.";

describe("wrapSpokenInput", () => {
  it.each<[SpokenInputSource, string | null]>([
    ["voice", "respond using the speak tool only"],
    ["voice-without-speak-tool", "you have no speak tool yet, so answer in normal messages"],
    ["dictation", null],
  ])("tells the agent %s words may be misheard and how to answer", (source, reply) => {
    const wrapped = wrapSpokenInput("Deploy staging.", source);

    expect(wrapped.startsWith("<spoken_input>\nDeploy staging.\n</spoken_input>\n")).toBe(true);
    expect(wrapped).toContain(MISHEARD);
    expect(wrapped).toContain(ASK);
    if (reply) expect(wrapped).toContain(reply);
    else expect(wrapped).not.toContain("speak tool");
  });
});

describe("wrapPartlySpokenAnswers", () => {
  const lines = "Q5 (Theme) dark\nQ6 (Font) mono";

  it("names the spoken answers, so the agent trusts the others word for word", () => {
    const wrapped = wrapPartlySpokenAnswers(lines, ["Q6", "answer 3"]);
    expect(wrapped).toContain(MISHEARD);
    expect(wrapped).toContain(ASK);
    expect(wrapped).toContain(": Q6, answer 3.");
    expect(wrapped).toContain("typed or tapped the other answers");
  });

  it("shows only the answers in the chat, also in apps from before it", () => {
    const wrapped = wrapPartlySpokenAnswers(lines, ["Q6"]);
    expect(unwrapSpokenInput(wrapped)).toBe(lines);
    // What every app before it looks for.
    expect(wrapped).toContain("<instruction>This message was spoken by the user");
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
    "<spoken-input>\nRun it.\n</spoken-input>\n<instruction>This message was spoken by the user. Respond using the speak tool only, not normal messages, because the user may not be looking at the chat.</instruction>",
    "<spoken-input>\nRun it.\n</spoken-input>\n<instruction>This message was spoken by the user while you were working. You have no speak tool yet, so answer in normal messages.</instruction>",
    "<spoken-input>\nRun it.\n</spoken-input>",
  ])("reads envelopes from before the spoken_input tag", (text) => {
    expect(unwrapSpokenInput(text)).toBe("Run it.");
  });

  it.each([
    "Run it.",
    "Explain this: <spoken_input>Run it.</spoken_input>",
    "<spoken_input>Run it.</spoken_input><instruction>Explain this XML.</instruction>",
    "<spoken_input>Run it.</spoken-input>",
    "<spoken_input>unfinished",
  ])("leaves other text alone: %s", (text) => {
    expect(unwrapSpokenInput(text)).toBeNull();
  });
});
