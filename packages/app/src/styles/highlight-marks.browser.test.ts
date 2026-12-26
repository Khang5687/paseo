import { afterEach, expect, it } from "vitest";
import {
  createHighlightMark,
  fadingHighlightRule,
  installHighlightRules,
  setHighlightStrength,
} from "./highlight-marks.web";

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

it("fades the mark in one chat, leaves it in another, and brings it back", () => {
  const [red, white] = ["rgb(255, 0, 0)", "rgb(255, 255, 255)"];
  installHighlightRules(NAME, fadingHighlightRule(NAME, { backgroundColor: red, color: white }));
  const chat = () => {
    const root = document.createElement("div");
    const range = words("found");
    const text = range.startContainer as HTMLElement;
    root.append(text);
    document.body.append(root);
    createHighlightMark(NAME).set([range]);
    return {
      root,
      look: () => {
        const { backgroundColor, color } = getComputedStyle(text, `::highlight(${NAME})`);
        return { backgroundColor, color };
      },
    };
  };
  const left = chat();
  const right = chat();
  const full = right.look();
  expect(full).toEqual({ backgroundColor: "color(srgb 1 0 0)", color: white });

  setHighlightStrength(left.root, 0);
  expect(left.look()).toEqual({
    backgroundColor: "color(srgb 0 0 0 / 0)",
    color: "rgb(0, 0, 0)",
  });
  expect(right.look()).toEqual(full);

  setHighlightStrength(left.root, null);
  expect(left.look()).toEqual(full);
});

it("puts a rule in the page once", () => {
  installHighlightRules(NAME, `::highlight(${NAME}) { color: red; }`);
  installHighlightRules(NAME, `::highlight(${NAME}) { color: red; }`);
  expect(document.querySelectorAll(`#${NAME}`)).toHaveLength(1);
});
