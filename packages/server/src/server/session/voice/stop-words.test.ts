import { describe, expect, test } from "vitest";
import { isEchoOfSpeech, matchStopWord, opensWithEchoOfSpeech } from "./stop-words.js";

describe("matchStopWord", () => {
  test.each([
    ["Wait.", "wait", ""],
    ["Stop!", "stop", ""],
    ["Hold on, run the tests first.", "hold on", "run the tests first."],
    ["Hey Jarvis, what time is it?", "hey jarvis", "what time is it?"],
    ["Jarvis.", "jarvis", ""],
    ["Um, wait, wait. Check the logs.", "wait", "Check the logs."],
    ["Khoan, chạy lại đi.", "khoan", "chạy lại đi."],
    ["Dừng lại.", "dừng lại", ""],
    ["dung lai", "dừng lại", ""],
    ["Chờ đã", "chờ đã", ""],
    ["Thôi.", "thôi", ""],
    ["Over.", "over", ""],
    ["Over, next question.", "over", "next question."],
    ["Um, over. Check the logs.", "over", "Check the logs."],
  ])("%s stops the voice", (heard, phrase, rest) => {
    expect(matchStopWord(heard)).toEqual({ phrase, rest });
  });

  test.each([
    "I'll wait for the bus.",
    "Can you stop the server?",
    "Move it over there.",
    "Overall it works.",
    "The game is over.",
    "Hold the door.",
    "Stopwatch app.",
    "Waiting room.",
    "",
  ])("%s is not a stop word", (heard) => {
    expect(matchStopWord(heard)).toBeNull();
  });
});

describe("isEchoOfSpeech", () => {
  const speaking = ["Okay. Stop the server, then wait for the build."];

  test("words the agent is saying right now are its echo", () => {
    expect(isEchoOfSpeech("Stop the server", speaking)).toBe(true);
    expect(isEchoOfSpeech("stop", speaking)).toBe(true);
    expect(isEchoOfSpeech("wait for the", speaking)).toBe(true);
  });

  test("the owner's words are not, even when they start with a word the agent said", () => {
    expect(isEchoOfSpeech("Stop, run the tests", speaking)).toBe(false);
    expect(isEchoOfSpeech("hold on", speaking)).toBe(false);
    expect(isEchoOfSpeech("wait", [])).toBe(false);
  });

  test("with a word floor, a short answer that repeats an option is not echo", () => {
    const read = ["Ship it? Options: Yes. No."];
    expect(isEchoOfSpeech("Yes.", read, 3)).toBe(false);
    expect(isEchoOfSpeech("Ship it? Options:", read, 3)).toBe(true);
  });
});

describe("opensWithEchoOfSpeech", () => {
  const speaking = ["Okay, stop the server first, then wait for the build."];

  test("the agent's sentence coming back is echo, even when the recognizer gets its end wrong", () => {
    expect(opensWithEchoOfSpeech("Okay, stop the", speaking)).toBe(true);
    expect(opensWithEchoOfSpeech("OK, stop the", speaking)).toBe(true);
    expect(opensWithEchoOfSpeech("Okay, stop the server fist then weight", speaking)).toBe(true);
    expect(opensWithEchoOfSpeech("wait for the build", speaking)).toBe(true);
  });

  test("a lone stop word and the owner's own words after one are not", () => {
    expect(opensWithEchoOfSpeech("Stop.", speaking)).toBe(false);
    expect(opensWithEchoOfSpeech("Wait, run the tests first.", speaking)).toBe(false);
    expect(opensWithEchoOfSpeech("Stop, stop", speaking)).toBe(false);
  });
});
