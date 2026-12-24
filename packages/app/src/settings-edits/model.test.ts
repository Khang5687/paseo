import {
  array,
  assert as assertProperty,
  asyncProperty,
  constantFrom,
  record,
  string,
} from "fast-check";
import { describe, expect, it } from "vitest";
import { createSettingsEdits } from "./model";

const EDIT_STEP = record({
  does: constantFrom("types", "leaves", "loses the host", "saves", "types while it saves"),
  text: string({ maxLength: 12 }),
  answer: constantFrom("throw away", "keep"),
});

it("rule: words in a settings editor go away only when he saves them or throws them away", async () => {
  await assertProperty(
    asyncProperty(
      string({ maxLength: 12 }),
      array(EDIT_STEP, { minLength: 1, maxLength: 12 }),
      async (stored, steps) => {
        let answer = false;
        let asked = 0;
        const edits = createSettingsEdits(async () => {
          asked += 1;
          return answer;
        });
        let onHost = stored;
        let words = stored;
        let editor = edits.open("prompt", onHost);

        for (const step of steps) {
          asked = 0;
          answer = step.answer === "throw away";
          const unsaved = words !== onHost;
          if (step.does === "types") {
            words = step.text;
            editor.change(words);
          }
          if (step.does === "leaves") {
            const left = await editor.confirmDiscard();
            expect(asked).toBe(unsaved ? 1 : 0);
            expect(left).toBe(!unsaved || answer);
            if (left) {
              words = onHost;
              editor = edits.open("prompt", onHost);
            }
          }
          if (step.does === "loses the host") editor = edits.open("prompt", onHost);
          if (step.does === "saves") {
            onHost = words;
            editor.settle(words);
          }
          if (step.does === "types while it saves") {
            onHost = words;
            words = step.text;
            editor.change(words);
            editor.settle(onHost, editor.read());
          }
          expect(editor.read()).toBe(words);
          expect(editor.isDirty()).toBe(words !== onHost);
        }
      },
    ),
  );
});

describe("a settings editor", () => {
  it("asks one question when two ways of leaving are used at once", async () => {
    let asked = 0;
    let answer: (discard: boolean) => void = () => {};
    const edits = createSettingsEdits(() => {
      asked += 1;
      return new Promise((resolve) => {
        answer = resolve;
      });
    });
    const editor = edits.open("prompt", "");
    editor.change("a long prompt");

    const back = editor.confirmDiscard();
    const close = editor.confirmDiscard();
    answer(true);

    expect(await Promise.all([back, close])).toEqual([true, true]);
    expect(asked).toBe(1);
  });

  it("tells the screen when there is something to lose, and when there no longer is", () => {
    const edits = createSettingsEdits(async () => true);
    const editor = edits.open("prompt", "saved");
    const seen: boolean[] = [];
    editor.subscribeDirty(() => seen.push(editor.isDirty()));

    editor.change("saved and more");
    editor.change("saved and more words");
    editor.change("saved");

    expect(seen).toEqual([true, false]);
  });
});
