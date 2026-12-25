import {
  assert as assertProperty,
  asyncProperty,
  boolean,
  constantFrom,
  integer,
  uniqueArray,
} from "fast-check";
import { afterEach, expect, it } from "vitest";
import { page } from "vitest/browser";
import { find, mountInApp, unmountFromApp } from "@/test/mount-in-app";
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
    <PermissionRequestCard permission={permissionWith(choices, command)} client={null} />,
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
