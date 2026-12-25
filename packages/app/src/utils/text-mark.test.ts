import { describe, expect, it } from "vitest";
import { findTextMarks, markMarkdownSource } from "./text-mark";

describe("findTextMarks", () => {
  it("finds every occurrence, ignoring case", () => {
    expect(findTextMarks("Desk and libredesk", "desk")).toEqual([
      { start: 0, end: 4 },
      { start: 14, end: 18 },
    ]);
  });

  it("finds nothing for an empty word", () => {
    expect(findTextMarks("desk", "  ")).toEqual([]);
  });

  it("reads white space and accents as the search does", () => {
    const ranges = (needle: string, anyAccent: boolean) =>
      findTextMarks("sửa  được\nlỗi", needle, { anyAccent });
    expect(ranges("sửa được lỗi", false)).toEqual([{ start: 0, end: 13 }]);
    expect(ranges("duoc loi", true)).toEqual([{ start: 5, end: 13 }]);
    expect(ranges("duoc loi", false)).toEqual([]);
  });

  it("treats the word as text, not a pattern", () => {
    expect(findTextMarks("a+b and ab", "a+b")).toEqual([{ start: 0, end: 3 }]);
  });
});

describe("markMarkdownSource", () => {
  it("marks the word inside other words, as the search found it", () => {
    expect(markMarkdownSource("Close the libredesk ticket", "desk")).toBe(
      "Close the libre==desk== ticket",
    );
  });

  it("marks words that continue on the next line, but not in the next paragraph", () => {
    expect(markMarkdownSource("close the desk\nticket now", "desk ticket")).toBe(
      "close the ==desk==\n==ticket== now",
    );
    expect(markMarkdownSource("the desk\n\nticket", "desk ticket")).toBe("the desk\n\nticket");
  });

  it("marks accented words for a query typed without accents", () => {
    expect(markMarkdownSource("sửa được", "duoc", { anyAccent: true })).toBe("sửa ==được==");
  });

  it("leaves code blocks alone", () => {
    const source = ["desk", "```sh", "echo desk", "```", "desk"].join("\n");
    expect(markMarkdownSource(source, "desk")).toBe(
      ["==desk==", "```sh", "echo desk", "```", "==desk=="].join("\n"),
    );
  });

  it("leaves a tilde fence alone until its own closer", () => {
    const source = ["~~~", "desk", "```", "desk", "~~~", "desk"].join("\n");
    expect(markMarkdownSource(source, "desk")).toBe(
      ["~~~", "desk", "```", "desk", "~~~", "==desk=="].join("\n"),
    );
  });

  it("leaves code spans, link targets and autolinks alone", () => {
    expect(
      markMarkdownSource("`desk` [desk](https://desk.example) <https://desk.example>", "desk"),
    ).toBe("`desk` [==desk==](https://desk.example) <https://desk.example>");
  });

  it("returns the source unchanged for a word it cannot mark", () => {
    expect(markMarkdownSource("a == b", "==")).toBe("a == b");
    expect(markMarkdownSource("desk", " ")).toBe("desk");
  });
});
