import {
  assert as assertProperty,
  asyncProperty,
  boolean,
  constantFrom,
  integer,
  nat,
  uniqueArray,
} from "fast-check";
import { act } from "react";
import { afterEach, expect, it } from "vitest";
import { page } from "vitest/browser";
import { find, mountInApp, press, unmountFromApp } from "@/test/mount-in-app";
import type { PendingPermission } from "@/types/shared";
import { PermissionRequestCard } from "./view";

afterEach(unmountFromApp);

const CHOICES = [
  "Yes",
  "Yes, and do not ask again for npm in this folder",
  "Only this once",
  "Always for this chat",
  "Allow and tell me after",
];

function permissionWith(choices: readonly string[], command: string | null): PendingPermission {
  return {
    key: "permission",
    agentId: "agent",
    request: {
      id: "permission",
      provider: "mock",
      name: "bash",
      kind: "tool",
      title: "Allow a risky command",
      ...(command ? { detail: { type: "shell", command } } : {}),
      actions: [
        ...choices.map((label, index) => ({
          id: `choice-${index}`,
          label,
          behavior: "allow" as const,
        })),
        { id: "cancel", label: "Cancel", behavior: "deny" as const },
      ],
    },
  };
}

/** The button that carries exactly these words. */
function buttonOf(label: string): HTMLElement {
  const button = [...document.querySelectorAll<HTMLElement>('[role="button"],button')].find(
    (element) => element.textContent === label,
  );
  if (!button) throw new Error(`${label} is not on screen`);
  return button;
}

async function openBox(choices: readonly string[], command: string | null): Promise<void> {
  await mountInApp(
    <PermissionRequestCard permission={permissionWith(choices, command)} serverId="host" />,
  );
  await expect.poll(() => find("permission-request-question")).not.toBeNull();
}

/** A picked choice would carry a mark beside its words. */
const hasMark = (button: HTMLElement) => button.querySelector("svg, [data-icon], img") !== null;

/** How far the words of a button start from its left edge. */
function wordsStart(button: HTMLElement): number {
  const words = document.createRange();
  words.selectNodeContents(button);
  return words.getBoundingClientRect().left - button.getBoundingClientRect().left;
}

it("rule: the choices of a permission box stand one per row, from the left, with no check mark on any", async () => {
  await assertProperty(
    asyncProperty(
      uniqueArray(constantFrom(...CHOICES), { minLength: 2, maxLength: 4 }),
      boolean(),
      integer({ min: 340, max: 1100 }),
      async (choices, withCommand, width) => {
        await page.viewport(width, 844);
        await openBox(choices, withCommand ? "rm -rf build" : null);
        const buttons = [...choices, "Cancel"].map(buttonOf);
        expect(buttons.slice(0, -1).filter(hasMark)).toEqual([]);
        for (const button of buttons.slice(0, -1)) {
          expect(wordsStart(button)).toBeCloseTo(wordsStart(buttons[0]), 0);
          expect(wordsStart(button)).toBeLessThan(20);
        }
        buttons.slice(1).forEach((button, index) => {
          const above = buttons[index].getBoundingClientRect();
          expect(button.getBoundingClientRect().top).toBeGreaterThanOrEqual(above.bottom);
          expect(button.getBoundingClientRect().width).toBeCloseTo(above.width, 0);
        });
        expect(document.body.textContent).not.toContain("No additional details available");
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);

it("keeps the check mark on a plain Allow beside Deny", async () => {
  await page.viewport(900, 844);
  await openBox(["Allow"], null);
  expect(hasMark(buttonOf("Allow"))).toBe(true);
  expect(buttonOf("Allow").getBoundingClientRect().top).toBeCloseTo(
    buttonOf("Cancel").getBoundingClientRect().top,
    0,
  );
});

const isDisabled = (button: HTMLElement) =>
  button.getAttribute("aria-disabled") === "true" || button.hasAttribute("disabled");

it("rule: an answer that waits for its host keeps every choice readable and says it waits, and Cancel gives the choices back", async () => {
  await assertProperty(
    asyncProperty(
      uniqueArray(constantFrom(...CHOICES), { minLength: 1, maxLength: 4 }),
      nat({ max: 4 }),
      integer({ min: 340, max: 1100 }),
      async (choices, pick, width) => {
        await page.viewport(width, 844);
        await openBox(choices, null);
        const labels = [...choices, "Cancel"];
        const picked = labels[pick % labels.length];

        await act(async () => buttonOf(picked).click());

        await expect.poll(() => find("permission-answer-waiting")).not.toBeNull();
        for (const label of labels) expect(isDisabled(buttonOf(label))).toBe(true);
        const box = find("permission-answer-waiting")!.getBoundingClientRect();
        expect(box.left).toBeGreaterThanOrEqual(0);
        expect(box.right).toBeLessThanOrEqual(width);

        await press("permission-answer-cancel");

        await expect.poll(() => find("permission-answer-waiting")).toBeNull();
        for (const label of labels) expect(isDisabled(buttonOf(label))).toBe(false);
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);

function questionBox(isOneTap: boolean): PendingPermission {
  const option = (label: string) => ({
    label,
    ...(isOneTap ? {} : { description: `What ${label} does` }),
  });
  return {
    key: "box",
    agentId: "agent",
    request: {
      id: `box-${isOneTap}`,
      provider: "mock",
      name: "AskUserQuestion",
      kind: "question",
      title: "Question",
      input: {
        questions: [
          {
            question: "Which color?",
            header: "Color",
            options: [option("Red"), option("Green"), option("Blue")],
            multiSelect: false,
            ...(isOneTap ? { allowOther: false } : {}),
          },
        ],
      },
    },
  };
}

const COLORS = ["Red", "Green", "Blue"];
const colorOf = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;

/** The choices that look picked: a filled mark in a form, another color for a button. */
function pickedLabels(isOneTap: boolean): string[] {
  if (!isOneTap) return COLORS.filter((label) => colorOf(label).ariaChecked === "true");
  const fills = COLORS.map((label) => getComputedStyle(colorOf(label)).backgroundColor);
  return COLORS.filter((_, index) => fills.filter((fill) => fill === fills[index]).length === 1);
}

it.each([
  { box: "one tap", isOneTap: true },
  { box: "a form", isOneTap: false },
])(
  "shows what he picked while it waits, also after he left the chat: $box",
  async ({ isOneTap }) => {
    await page.viewport(390, 844);
    const card = () => <PermissionRequestCard permission={questionBox(isOneTap)} serverId="host" />;
    await mountInApp(card());
    await expect.poll(() => document.querySelector('[aria-label="Green"]')).not.toBeNull();
    await act(async () => document.querySelector<HTMLElement>('[aria-label="Green"]')!.click());
    if (!isOneTap) await press("question-form-primary-action");
    await expect.poll(() => find("permission-answer-waiting")).not.toBeNull();
    expect(pickedLabels(isOneTap)).toEqual(["Green"]);

    await unmountFromApp();
    await mountInApp(card());
    await expect.poll(() => find("permission-answer-waiting")).not.toBeNull();
    expect(pickedLabels(isOneTap)).toEqual(["Green"]);

    await press("permission-answer-cancel");
    await expect.poll(() => find("permission-answer-waiting")).toBeNull();
  },
);
