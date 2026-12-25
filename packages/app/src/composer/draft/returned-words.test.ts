import { array, assert as assertProperty, constantFrom, nat, property } from "fast-check";
import { expect, test } from "vitest";
import { ReturnedWords } from "./returned-words";

const message = array(constantFrom("fix", "xin chào", "😀", "line\nbreak", "why?"), {
  minLength: 4,
  maxLength: 8,
}).map((words) => words.join(" "));
const typing = array(constantFrom("a", "n", "d", " ", "ờ", "7"), { maxLength: 8 }).map((keys) =>
  // A space first is a word he adds to the message, see the last test.
  keys.join("").trimStart(),
);

test("rule: the words that come back and the words he types stay whole, on lines of their own", () => {
  assertProperty(
    property(message, typing, typing, nat(3), (words, before, after, late) => {
      let clock = 0;
      const returned = new ReturnedWords(() => clock);
      const held = before.trim();
      const shown = held === "" ? words : `${words}\n\n${held}`;
      returned.cameBack({ words, held, shown });

      // The editor shows the words that came back only after `late` keys.
      let editor = held;
      let told = shown;
      [...after].forEach((key, index) => {
        if (index === late) editor = told;
        clock += 120;
        editor += key;
        told = returned.apart(editor) ?? editor;
        if (index >= late) editor = told;
      });

      const typed = held + after;
      expect(told).toBe(typed === "" ? words : `${words}\n\n${typed}`);
    }),
  );
});

test("edits he makes himself stand as typed", () => {
  let clock = 0;
  const returned = new ReturnedWords(() => clock);
  returned.cameBack({ words: "clean up the logs", held: "", shown: "clean up the logs" });

  expect(returned.apart("clean up the logs and the cache")).toBeNull();
  expect(returned.apart("clean up the logs.")).toBeNull();
  expect(returned.apart("clean up the log")).toBeNull();
  expect(returned.apart("")).toBeNull();
  clock += 1000;
  expect(returned.apart("clean up the logsX")).toBeNull();
});

test("the words that came back can be deleted at once", () => {
  const returned = new ReturnedWords(() => 0);
  returned.cameBack({ words: "fix it", held: "", shown: "fix it" });

  for (const left of ["fix i", "fix ", "fix", "fi", "f", ""]) {
    expect(returned.apart(left)).toBeNull();
  }
});

test("the next message starts in an empty box again", () => {
  const returned = new ReturnedWords(() => 0);
  returned.cameBack({ words: "clean up the logs", held: "", shown: "clean up the logs" });
  returned.forget();

  expect(returned.apart("a")).toBeNull();
});
