import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  constantFrom,
  integer,
} from "fast-check";
import { useCallback, useRef, useState, type ReactElement } from "react";
import { Text, View } from "react-native";
import { afterEach, beforeEach, expect, it } from "vitest";
import { page } from "vitest/browser";
import { ComposerCardsAboveContext, ComposerStatusLine } from "@/composer/status-line";
import { PILL_TAP_MS } from "@/composer/pill-row-taps";
import { ComposerTrackBar, ComposerTrackPill } from "@/composer/tracks";
import { ComposerPill } from "@/plugins/composer-pill-items/kit";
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

/** The widest a pill gets on a phone while others stand beside it. */
const SHARED_WIDTH = 200;

function PillsRow({ texts }: { texts: readonly string[] }) {
  const viewportRef = useRef<View | null>(null);
  return (
    <ComposerStatusLine trailing={null}>
      <ComposerTrackBar trackViewportRef={viewportRef}>
        {texts.map((text, index) => (
          <ComposerTrackPill
            key={text}
            testID={`pill-${index}`}
            segments={[{ bucket: "needs_input", text }]}
            panelTitle="Work"
          >
            <Text>panel</Text>
          </ComposerTrackPill>
        ))}
      </ComposerTrackBar>
    </ComposerStatusLine>
  );
}

it("rule: with more than one pill none takes the row, so he sees that there are more", async () => {
  await assertProperty(
    asyncProperty(
      array(array(constantFrom(...WORDS), { minLength: 1, maxLength: 14 }), {
        minLength: 2,
        maxLength: 4,
      }),
      integer({ min: 320, max: 430 }),
      async (pills, width) => {
        await page.viewport(width, 844);
        await mountInApp(
          <PillsRow texts={pills.map((words, index) => `${index} ${words.join(" ")}`)} />,
        );
        await expect.poll(() => find("pill-1")).not.toBeNull();
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        pills.forEach((_, index) => {
          const pill = find(`pill-${index}`)?.getBoundingClientRect();
          expect(pill?.width ?? Infinity).toBeLessThanOrEqual(SHARED_WIDTH);
        });
        expect(find("pill-1")?.getBoundingClientRect().left ?? Infinity).toBeLessThan(width);
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);

/** A question, a command that waits, and a draft to bring back: what stood on his phone, cut. */
function CommandRow({ command }: { command: string }) {
  const viewportRef = useRef<View | null>(null);
  const segments = [
    {
      bucket: "needs_command" as const,
      text: `Waiting on you: ${command}`,
      suffix: "+2 more",
      shared: { text: command, suffix: "+2" },
    },
  ];
  return (
    <ComposerStatusLine trailing={DRAFT_KEY}>
      <ComposerTrackBar trackViewportRef={viewportRef}>
        <ComposerTrackPill testID="questions" segments={QUESTIONS} panelTitle="Open questions">
          <Text>panel</Text>
        </ComposerTrackPill>
        <ComposerTrackPill testID="command" segments={segments} panelTitle="Waiting" roomy>
          <Text>panel</Text>
        </ComposerTrackPill>
      </ComposerTrackBar>
    </ComposerStatusLine>
  );
}
const DRAFT_KEY_STYLE = { width: 30, height: 28 };
const DRAFT_KEY = <View testID="restore-draft" style={DRAFT_KEY_STYLE} />;
const QUESTIONS = [
  {
    bucket: "needs_input" as const,
    text: "3 open questions · Q673 · Q674 · Q675",
    shared: { text: "3 open questions" },
  },
];

it("rule: questions and a waiting command fit a phone's row together, so it does not scroll", async () => {
  await assertProperty(
    asyncProperty(
      array(constantFrom("removes", "the", "old", "builds", "so", "disk"), {
        minLength: 1,
        maxLength: 14,
      }),
      integer({ min: 340, max: 430 }),
      async (words, width) => {
        await page.viewport(width, 792);
        await mountInApp(<CommandRow command={words.join(" ")} />);
        await expect.poll(() => find("command")).not.toBeNull();
        const scroller = find("composer-track-scroll")!;
        await expect.poll(() => scroller.scrollWidth - scroller.clientWidth).toBeLessThanOrEqual(1);
        expect(find("questions")?.textContent).toBe("3 open questions");
        expect(find("command")?.textContent).toBe(`${words.join(" ")}+2`);
        expect(find("command")!.getBoundingClientRect().right).toBeLessThanOrEqual(
          find("restore-draft")!.getBoundingClientRect().left,
        );
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);

it("floats a late draft key over the chat's margin, but not over a card", async () => {
  const marginTop = async (hasCards: boolean) => {
    await mountInApp(
      <ComposerCardsAboveContext.Provider value={hasCards}>
        <ComposerStatusLine trailing={DRAFT_KEY} isTrailingLate>
          {null}
        </ComposerStatusLine>
      </ComposerCardsAboveContext.Provider>,
    );
    await expect.poll(() => find("restore-draft")).not.toBeNull();
    return Number.parseFloat(getComputedStyle(find("composer-status-line")!).marginTop);
  };
  expect(await marginTop(false)).toBeLessThan(0);
  await unmountFromApp();
  expect(await marginTop(true)).toBe(0);
});

function WideRow({ texts }: { texts: readonly string[] }) {
  const viewportRef = useRef<View | null>(null);
  return (
    <ComposerTrackBar trackViewportRef={viewportRef} trailing={DRAFT}>
      {texts.map((text, index) => (
        <ComposerTrackPill
          key={text}
          testID={`pill-${index}`}
          segments={[{ bucket: "needs_input", text }]}
          panelTitle="Work"
        >
          <Text>panel</Text>
        </ComposerTrackPill>
      ))}
    </ComposerTrackBar>
  );
}

it("rule: on a wide window the pills end before Restore draft, and scroll when they need more", async () => {
  await assertProperty(
    asyncProperty(
      array(array(constantFrom(...WORDS), { minLength: 1, maxLength: 14 }), {
        minLength: 1,
        maxLength: 7,
      }),
      integer({ min: 720, max: 1400 }),
      async (pills, width) => {
        await page.viewport(width, 844);
        await mountInApp(
          <WideRow texts={pills.map((words, index) => `${index} ${words.join(" ")}`)} />,
        );
        await expect.poll(() => find("pill-0")).not.toBeNull();
        const scroller = find("composer-track-scroll")!;
        const draft = find("restore-draft")!.getBoundingClientRect();
        expect(scroller.getBoundingClientRect().right).toBeLessThanOrEqual(draft.left);
        expect(draft.width).toBe(DRAFT_STYLE.width);
        const last = find(`pill-${pills.length - 1}`)!.getBoundingClientRect();
        const isCutOff = last.right > scroller.getBoundingClientRect().right + 1;
        expect(isCutOff).toBe(scroller.scrollWidth > scroller.clientWidth + 1);
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);

function PluginPillRow({ hasPill }: { hasPill: boolean }) {
  const viewportRef = useRef<View | null>(null);
  return (
    <ComposerStatusLine trailing={null}>
      <ComposerTrackBar trackViewportRef={viewportRef}>
        {hasPill ? <ComposerPill icon="star" label="Deploy" onPress={noop} /> : null}
      </ComposerTrackBar>
    </ComposerStatusLine>
  );
}
function noop() {}

it("gives the phone's line its room for a plugin's pill alone, and none for no pill", async () => {
  const isInLayout = () => getComputedStyle(find("composer-status-line")!).position !== "absolute";
  await mountInApp(<PluginPillRow hasPill />);
  await expect.poll(() => find("composer-status-line")).not.toBeNull();
  expect(isInLayout()).toBe(true);
  await unmountFromApp();
  await mountInApp(<PluginPillRow hasPill={false} />);
  await expect.poll(() => find("composer-status-line")).not.toBeNull();
  expect(isInLayout()).toBe(false);
});

/** The plugins' pills he pressed, in order. */
const pressed: string[] = [];
beforeEach(() => pressed.splice(0));

function LeavingPill({ name, onLeave }: { name: string; onLeave: (name: string) => void }) {
  const press = useCallback(() => {
    pressed.push(name);
    onLeave(name);
  }, [name, onLeave]);
  return <ComposerPill icon="Bell" label={name} onPress={press} />;
}

const LAST = [{ bucket: null, text: "Last" }];

const BELOW_CHAT = { paddingTop: 40 };

it("gives a pill of the phone's line 44 of height for a finger, and keeps the line at 28", async () => {
  await mountInApp(
    <View style={BELOW_CHAT}>
      <LeavingRow />
    </View>,
  );
  await expect.poll(() => find("last")).not.toBeNull();
  expect(find("composer-status-line")!.getBoundingClientRect().height).toBe(28);
  for (const pill of [pluginPill("First"), find("last")]) {
    const { left, top, bottom } = pill!.getBoundingClientRect();
    expect(bottom - top).toBe(28);
    for (const y of [top - 11, bottom + 3]) {
      expect(pill!.contains(document.elementFromPoint(left + 16, y))).toBe(true);
    }
    expect(pill!.contains(document.elementFromPoint(left + 16, bottom + 5))).toBe(false);
  }
});

/** Three pills; a press on a plugin's pill takes it out of the row. */
function LeavingRow() {
  const viewportRef = useRef<View | null>(null);
  const [names, setNames] = useState(["First", "Second"]);
  const leave = useCallback(
    (name: string) => setNames((left) => left.filter((other) => other !== name)),
    [],
  );
  return (
    <ComposerStatusLine trailing={null}>
      <ComposerTrackBar trackViewportRef={viewportRef}>
        {names.map((name) => (
          <LeavingPill key={name} name={name} onLeave={leave} />
        ))}
        <ComposerTrackPill testID="last" segments={LAST} panelTitle="">
          <Text>panel</Text>
        </ComposerTrackPill>
      </ComposerTrackBar>
    </ComposerStatusLine>
  );
}

/** A finger on this spot of the screen, whatever stands there now. */
async function tapAt(x: number, y: number) {
  document
    .elementFromPoint(x, y)
    ?.dispatchEvent(new MouseEvent("click", { bubbles: true, clientX: x, clientY: y }));
  await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
}

function spotOf(element: Element | null | undefined) {
  if (!element) throw new Error("The pill is not on screen");
  const { left, top, height } = element.getBoundingClientRect();
  return [left + 16, top + height / 2] as const;
}

const pluginPill = (name: string) =>
  [...document.querySelectorAll('[role="button"]')].find((pill) => pill.textContent === name);

it("a second tap does not press the pill that slid under the finger", async () => {
  await mountInApp(<LeavingRow />);
  await expect.poll(() => find("last")).not.toBeNull();
  const spot = spotOf(pluginPill("First"));

  await tapAt(...spot);
  await tapAt(...spot);
  await tapAt(...spot);
  expect(pressed).toEqual(["First"]);

  // Another pill, on a spot of its own, answers at once.
  await tapAt(...spotOf(find("last")));
  expect(find("last")?.getAttribute("aria-expanded")).toBe("true");
  expect(pressed).toEqual(["First"]);
});

it("a tap after a rest presses the pill that took the place", async () => {
  await mountInApp(<LeavingRow />);
  await expect.poll(() => find("last")).not.toBeNull();
  const spot = spotOf(pluginPill("First"));

  await tapAt(...spot);
  await new Promise((resolve) => setTimeout(resolve, PILL_TAP_MS + 50));
  await tapAt(...spot);
  expect(pressed).toEqual(["First", "Second"]);
  // The built-in pill has the same guard.
  await tapAt(...spot);
  expect(find("last")?.getAttribute("aria-expanded")).toBe("false");
});

/** A tap on "Again" takes the pill out and brings it back, as editing the queued message does. */
function ReturningRow(): ReactElement {
  const viewportRef = useRef<View | null>(null);
  const [round, setRound] = useState(0);
  const again = useCallback(() => setRound((count) => count + 1), []);
  return (
    <>
      <Text testID="again" onPress={again}>
        Again
      </Text>
      <ComposerTrackBar trackViewportRef={viewportRef}>
        <ComposerTrackPill key={round} testID="last" segments={LAST} panelTitle="">
          <Text>panel</Text>
        </ComposerTrackPill>
      </ComposerTrackBar>
    </>
  );
}

it("a pill that left the row and came back answers the next tap at once", async () => {
  await mountInApp(<ReturningRow />);
  await expect.poll(() => find("last")).not.toBeNull();
  const spot = spotOf(find("last"));

  await tapAt(...spot);
  expect(find("last")?.getAttribute("aria-expanded")).toBe("true");
  find("again")?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  await expect.poll(() => find("last")?.getAttribute("aria-expanded")).toBe("false");
  await tapAt(...spot);
  expect(find("last")?.getAttribute("aria-expanded")).toBe("true");
});
