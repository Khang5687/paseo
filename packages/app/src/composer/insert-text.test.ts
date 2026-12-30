import { describe, expect, it } from "vitest";
import { insertAtSelection, onOwnLines } from "./insert-text";

describe("insertAtSelection", () => {
  it("inserts at the caret and moves the caret after the insertion", () => {
    expect(insertAtSelection({ text: "ab", selection: { start: 1, end: 1 } }, "XY")).toEqual({
      text: "aXYb",
      selection: { start: 3, end: 3 },
    });
  });

  it("replaces the selection, however it was dragged", () => {
    expect(insertAtSelection({ text: "abcd", selection: { start: 3, end: 1 } }, "-")).toEqual({
      text: "a-d",
      selection: { start: 2, end: 2 },
    });
  });
});

describe("onOwnLines", () => {
  const ANSWERS = "Q5 (Theme) dark\nQ6 (Font) no";
  const paste = (text: string, pasted: string, start = text.length, end = start) =>
    insertAtSelection(
      { text, selection: { start, end } },
      onOwnLines({ text, selection: { start, end } }, pasted),
    ).text;

  it("starts a line for copied answers behind his words, and ends it before more of them", () => {
    expect(paste("see what we can do", ANSWERS)).toBe(`see what we can do\n${ANSWERS}`);
    expect(paste("first then", ANSWERS, 6)).toBe(`first \n${ANSWERS}\nthen`);
    expect(paste("keep OLD", ANSWERS, 8, 5)).toBe(`keep \n${ANSWERS}`);
  });

  it("adds no line break where there is one, or in an empty box", () => {
    expect(paste("", ANSWERS)).toBe(ANSWERS);
    expect(paste("words\n", ANSWERS)).toBe(`words\n${ANSWERS}`);
    expect(paste("a\n\nb", ANSWERS, 2)).toBe(`a\n${ANSWERS}\nb`);
  });

  it("leaves any other paste as it is", () => {
    for (const pasted of ["Q5", "Q5 and Q6 yes", "see Q5 (Theme) dark", "f(x) = 2"]) {
      expect(paste("words", pasted)).toBe(`words${pasted}`);
    }
  });
});
