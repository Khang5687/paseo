import { assert as assertProperty, constantFrom, array, property, string } from "fast-check";
import { describe, expect, it } from "vitest";
import { countFindMatches, findPattern } from "./find-text.js";

function found(text: string, query: string, anyAccent = false): string[] {
  const pattern = findPattern(query, { anyAccent });
  return pattern ? Array.from(text.matchAll(pattern), (match) => match[0]) : [];
}

describe("findPattern", () => {
  it("finds words in any case with any white space between them", () => {
    expect(found("Hello   World, hello\nworld", "hello world")).toEqual([
      "Hello   World",
      "hello\nworld",
    ]);
    expect(found("axb a.b", "a.b")).toEqual(["a.b"]);
    expect(findPattern("  ")).toBeNull();
  });

  it("finds accented words typed without accents only when asked to", () => {
    const text = "Được duoc ĐƯỜNG e\u0302m \u1ebf";
    expect(found(text, "duoc")).toEqual(["duoc"]);
    expect(found(text, "duoc", true)).toEqual(["Được", "duoc"]);
    expect(found(text, "duong", true)).toEqual(["ĐƯỜNG"]);
    expect(found(text, "em", true)).toEqual(["e\u0302m"]);
    expect(found(text, "e", true)).toEqual(["e\u0302", "\u1ebf"]);
  });

  it("matches a word typed with accents as typed", () => {
    const text = "được duoc dược duợc đuợc";
    expect(found(text, "được", true)).toEqual(["được"]);
    expect(found(text, "duợc", true)).toEqual(["duợc"]);
  });

  // The oracle strips accents from the text; both sides use letters that keep their length.
  it("finds a plain word wherever it stands once the accents are gone, and marks those letters", () => {
    const letters = constantFrom(..."aăâáàảãạeêếiịoơôộuưựdđDĐ xÁ.*(");
    const plain = (text: string) =>
      text.normalize("NFD").replace(/\p{M}/gu, "").replace(/đ/gi, "d").toLowerCase();
    assertProperty(
      property(
        array(letters, { maxLength: 40, size: "max" }),
        array(constantFrom(..."aeioudx.*("), { minLength: 1, maxLength: 3 }),
        (textLetters, queryLetters) => {
          const text = textLetters.join("");
          const query = queryLetters.join("");
          const starts: number[] = [];
          const flat = plain(text);
          for (let at = flat.indexOf(query); at !== -1; ) {
            starts.push(at);
            at = flat.indexOf(query, at + query.length);
          }
          const marked: number[] = [];
          for (const match of text.matchAll(findPattern(query, { anyAccent: true })!)) {
            marked.push(match.index);
            expect(plain(match[0])).toBe(query);
          }
          expect(marked).toEqual(starts);
        },
      ),
      { numRuns: 500 },
    );
  });

  it("takes any text as a query", () => {
    assertProperty(
      property(string({ unit: "binary" }), string({ unit: "binary" }), (text, query) => {
        for (const anyAccent of [false, true]) {
          const pattern = findPattern(query, { anyAccent });
          if (pattern) expect(countFindMatches(text, pattern)).toBeGreaterThanOrEqual(0);
        }
      }),
    );
  });
});
