import { act, useState } from "react";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  constantFrom,
  integer,
  record,
} from "fast-check";
import { afterEach, expect, it } from "vitest";
import { mountInApp, typeInto, unmountFromApp } from "@/test/mount-in-app";
import { SavedTextInput } from "./saved-text-input";

afterEach(unmountFromApp);

const FIRST = "1";
/** Saves on their way, oldest first. */
let saves: { text: string; end: (stored: boolean) => void }[] = [];
let shownInPreview = FIRST;
let store: (text: string) => void = () => {};

const acceptNumber = (typed: string) => (/^\d+$/.test(typed) ? typed : null);
const startSave = (text: string) =>
  new Promise<boolean>((end) => {
    saves.push({ text, end });
  });
const keepPreview = (text: string) => {
  shownInPreview = text;
};

function Setting() {
  const [saved, setSaved] = useState(FIRST);
  store = setSaved;
  return (
    <SavedTextInput
      saved={saved}
      accept={acceptNumber}
      onSave={startSave}
      onShow={keepPreview}
      accessibilityLabel="Number"
    />
  );
}

async function openBox(): Promise<HTMLInputElement> {
  // The box before this one still saves what was typed in it.
  unmountFromApp();
  saves = [];
  shownInPreview = FIRST;
  await mountInApp(<Setting />);
  const box = document.querySelector<HTMLInputElement>('input[aria-label="Number"]');
  if (!box) throw new Error("The box is not on screen");
  return box;
}

async function endOldestSave(stored: boolean): Promise<string | null> {
  const save = saves.shift();
  if (!save) return null;
  await act(async () => {
    if (stored) store(save.text);
    save.end(stored);
  });
  return stored ? save.text : null;
}

const STEPS = ["types", "types nonsense", "leaves", "is stored", "is refused", "changes elsewhere"];

it("rule: while he types his text stays, and else the box shows what is saved", async () => {
  await assertProperty(
    asyncProperty(
      array(record({ step: constantFrom(...STEPS), number: integer({ min: 0, max: 99 }) }), {
        maxLength: 12,
      }),
      async (steps) => {
        const box = await openBox();
        let saved = FIRST;
        let typing: string | null = null;
        const type = async (text: string) => {
          act(() => box.focus());
          if (box.value === text) return;
          await typeInto(box, text);
          typing = text;
        };
        const leave = async () => {
          await act(async () => {
            box.focus();
            box.blur();
          });
          typing = null;
        };
        for (const { step, number } of steps) {
          if (step === "types") await type(String(number));
          if (step === "types nonsense") await type(`${number} lines`);
          if (step === "leaves") await leave();
          if (step === "is stored") saved = (await endOldestSave(true)) ?? saved;
          if (step === "is refused") await endOldestSave(false);
          if (step === "changes elsewhere") {
            saved = String(number);
            await act(async () => store(saved));
          }
          // A number he left stands in the box until its save ends.
          if (typing !== null || saves.length === 0) expect(box.value).toBe(typing ?? saved);
          expect(shownInPreview).toBe(box.value);
        }
      },
    ),
    { numRuns: 150 },
  );
}, 60_000);

it("shows the saved number again after a save that was refused", async () => {
  const box = await openBox();
  await typeInto(box, "40");
  await act(async () => {
    box.focus();
    box.blur();
  });
  expect(box.value).toBe("40");
  await endOldestSave(false);
  expect(box.value).toBe(FIRST);
});
