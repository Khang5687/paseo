import { describe, expect, it } from "vitest";
import { findTappedQuestion } from "./tapped-question";

const strips = {
  id: "Q100",
  label: "Q100",
  title: "Strip icons",
  body: "The rail shows **one** icon per project, see [the brief](docs/a.md).\n\n- round\n- square",
  pick: "I make them round, with the `first` letter.\nThen I send a picture.",
};
const names = {
  id: "Q101",
  label: "Q101",
  title: "Name of the release",
  body: "",
  pick: "I call it Harbor.",
};
const plain = {
  id: "t:ready to ship?",
  label: null,
  title: "Ready to *ship*?",
  body: "It waits for you.",
  pick: null,
};
const open = [strips, names, plain];

/** A reply as the chat draws it. */
const DRAWN = [
  "Before I go on.",
  "❓ Q100 - Strip icons: The rail shows one icon per project, see the brief.",
  "round",
  "square",
  "➡️ My pick: I make them round, with the first letter.",
  "Then I send a picture.",
  "",
  "❓ Q101 - Name of the release",
  "➡️ I call it Harbor.",
  "",
  "❓ Ready to ship?",
  "It waits for you.",
  "",
  "Goal: the strip. On track.",
];

const tap = (line: string, questions = open) => {
  const at = DRAWN.indexOf(line);
  expect(at).toBeGreaterThanOrEqual(0);
  return findTappedQuestion(DRAWN.slice(0, at + 1).join("\n"), questions)?.id ?? null;
};

describe("the question he tapped in a reply", () => {
  it.each([
    [DRAWN[1], "Q100"],
    [DRAWN[3], "Q100"],
    [DRAWN[4], "Q100"],
    [DRAWN[5], "Q100"],
    [DRAWN[7], "Q101"],
    [DRAWN[8], "Q101"],
    [DRAWN[10], plain.id],
    [DRAWN[11], plain.id],
  ])("is the one whose words stand there: %s", (line, id) => {
    expect(tap(line)).toBe(id);
  });

  it("is none on the words before and after a question", () => {
    expect(tap(DRAWN[0])).toBeNull();
    expect(tap(DRAWN[13])).toBeNull();
    // Words of the question's body, said again under its pick.
    const again = [...DRAWN.slice(0, 5), "square"].join("\n");
    expect(findTappedQuestion(again, open)).toBeNull();
  });

  it("is none when that question is not open any more", () => {
    expect(tap(DRAWN[1], [names, plain])).toBeNull();
    expect(tap(DRAWN[4], [names, plain])).toBeNull();
    expect(tap(DRAWN[8], [strips, plain])).toBeNull();
    expect(tap(DRAWN[10], [strips, names])).toBeNull();
  });

  it("does not take Q10 for Q100", () => {
    expect(findTappedQuestion("❓ Q10 - Strip icons", open)).toBeNull();
  });

  it("tells two questions without a number apart when one title starts the other", () => {
    const short = { ...plain, id: "short", title: "Ship it" };
    const long = { ...plain, id: "long", title: "Ship it now" };
    expect(findTappedQuestion("❓ Ship it now", [short, long])?.id).toBe("long");
    expect(findTappedQuestion("❓ Ship it", [short, long])?.id).toBe("short");
  });

  it.each(["1) round", "    1. round", "- [x] round"])("knows the option in %j", (option) => {
    const shapes = { ...names, body: `Which one?\n\n${option}\n2) square` };
    const asked = "❓ Q101 - Name of the release: Which one?";
    expect(findTappedQuestion(`${asked}\nround`, [shapes])).toBe(shapes);
    expect(findTappedQuestion(`${asked}\n2) square`, [shapes])).toBe(shapes);
  });

  it("is none on a later line whose words also stand inside the pick", () => {
    const ship = { ...names, pick: "Yes, ship it today." };
    const drawn = "❓ Q101 - Name of the release\n➡️ Yes, ship it today.\n\nShip it";
    expect(findTappedQuestion(drawn, [ship])).toBeNull();
  });

  it("reads the line breaks iOS draws", () => {
    const text = `${DRAWN[1]}\u2028${DRAWN[4]}`;
    expect(findTappedQuestion(text, open)?.id).toBe("Q100");
  });

  it("knows a pick by its words when a code block cuts off the question's first line", () => {
    expect(findTappedQuestion("Some words\n➡️ My pick: I call it Harbor.", open)?.id).toBe("Q101");
    expect(findTappedQuestion("➡️ Something else.", open)).toBeNull();
    const twin = { ...names, id: "Q102", label: "Q102" };
    expect(findTappedQuestion("➡️ I call it Harbor.", [...open, twin])).toBeNull();
  });
});
