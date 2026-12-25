import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  constantFrom,
  integer,
} from "fast-check";
import { useRef } from "react";
import { Text, View } from "react-native";
import { afterEach, beforeEach, expect, it } from "vitest";
import { page } from "vitest/browser";
import { ComposerStatusLine } from "@/composer/status-line";
import { ComposerTrackBar, ComposerTrackPill } from "@/composer/tracks";
import { find, mountInApp, unmountFromApp } from "@/test/mount-in-app";

const WORDS = ["2", "open", "questions", "·", "Q701", "Q702", "waiting", "on", "disk"];
/** Stands in for the "Restore draft" pill at the end of the row. */
const DRAFT_STYLE = { width: 118, height: 20 };
const DRAFT = <View testID="restore-draft" style={DRAFT_STYLE} />;

beforeEach(() => page.viewport(390, 844));
afterEach(unmountFromApp);

function PhoneRow({ text, draft }: { text: string; draft: boolean }) {
  const viewportRef = useRef<View | null>(null);
  const segments = [{ bucket: "needs_input" as const, text }];
  return (
    <ComposerStatusLine trailing={draft ? DRAFT : null}>
      <ComposerTrackBar trackViewportRef={viewportRef}>
        <ComposerTrackPill testID="pill" segments={segments} panelTitle="Open questions">
          <Text>panel</Text>
        </ComposerTrackPill>
      </ComposerTrackBar>
    </ComposerStatusLine>
  );
}

/** How the pill stands in its row: whether its words are cut, and the room beside it. */
async function openRow(text: string, draft: boolean) {
  await mountInApp(<PhoneRow text={text} draft={draft} />);
  await expect.poll(() => find("pill")).not.toBeNull();
  // The row's own width is measured after the first drawing.
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  const pill = find("pill");
  const label = [...(pill?.querySelectorAll<HTMLElement>("*") ?? [])].find(
    (element) => element.children.length === 0 && element.textContent === text,
  );
  if (!pill || !label) throw new Error("The pill is not on screen");
  const rowEnd =
    find("restore-draft")?.getBoundingClientRect().left ??
    find("composer-status-line")?.getBoundingClientRect().right ??
    0;
  return {
    isCut: label.scrollWidth > label.clientWidth,
    room: rowEnd - pill.getBoundingClientRect().right,
  };
}

/** The gap between the pills and the draft. */
const ROW_GAP = 8;

it("rule: a pill alone above the message box is cut only when it fills the phone's row", async () => {
  await assertProperty(
    asyncProperty(
      array(constantFrom(...WORDS), { minLength: 1, maxLength: 14 }),
      boolean(),
      integer({ min: 320, max: 430 }),
      async (words, draft, width) => {
        await page.viewport(width, 844);
        const { isCut, room } = await openRow(words.join(" "), draft);
        expect(room).toBeGreaterThanOrEqual(-1);
        if (isCut) {
          expect(room).toBeLessThanOrEqual(ROW_GAP + 1);
        }
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);

it("shows both numbers of two open questions on a phone", async () => {
  expect((await openRow("2 open questions · Q701 · Q702", false)).isCut).toBe(false);
});
