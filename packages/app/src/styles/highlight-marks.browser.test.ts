import { afterEach, expect, it } from "vitest";
import { createHighlightMark, installHighlightRules } from "./highlight-marks.web";

const NAME = "paseo-mark-test";

function words(text: string): Range {
  const element = document.createElement("p");
  element.textContent = text;
  document.body.append(element);
  const range = document.createRange();
  range.selectNodeContents(element);
  return range;
}

function marked(): string[] {
  return Array.from(CSS.highlights.get(NAME) ?? [], (range) => range.toString());
}

afterEach(() => {
  CSS.highlights.delete(NAME);
  document.getElementById(NAME)?.remove();
  document.body.replaceChildren();
});

it("keeps another chat's words when one chat changes or clears its own", () => {
  const left = createHighlightMark(NAME);
  const right = createHighlightMark(NAME);
  left.set([words("left one"), words("left two")]);
  right.set([words("right")]);

  left.set([words("left three")]);
  expect(marked().sort()).toEqual(["left three", "right"]);

  left.clear();
  expect(marked()).toEqual(["right"]);

  right.clear();
  expect(CSS.highlights.has(NAME)).toBe(false);
});

it("puts a rule in the page once", () => {
  installHighlightRules(NAME, `::highlight(${NAME}) { color: red; }`);
  installHighlightRules(NAME, `::highlight(${NAME}) { color: red; }`);
  expect(document.querySelectorAll(`#${NAME}`)).toHaveLength(1);
});
