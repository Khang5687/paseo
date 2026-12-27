import { assert as assertProperty, asyncProperty, constantFrom, integer } from "fast-check";
import type { ReactNode } from "react";
import { afterEach, expect, it } from "vitest";
import { page } from "vitest/browser";
import { ScheduleFormSheet } from "@/components/schedules/schedule-form-sheet";
import { PairOrInviteModal } from "@/devices/access/internal/pair-or-invite-modal";
import { SpendScreen } from "@/spend/spend-screen";
import { find, mountInApp, unmountFromApp } from "@/test/mount-in-app";
import { seedHosts } from "@/test/seed-hosts";
import { UsageStoreScreen } from "@/usage-store/usage-store-screen";

function nothing() {}
const INVITE_FLOW = { kind: "invite_someone" } as const;
const COMPUTER = [
  {
    serverId: "srv",
    label: "Omen",
    online: {
      client: { observeAccessAccounts: () => ({ subscribe: () => nothing, release: nothing }) },
      features: {},
    } as never,
  },
];

afterEach(() => {
  unmountFromApp();
  seedHosts([]);
});

/** Each page, what to look at on it, and the narrowest window it is looked at in. */
const PAGES: Record<string, { page: ReactNode; control: string; from: number }> = {
  Spend: { page: <SpendScreen />, control: "spend-tabs", from: 340 },
  "Agent usage": { page: <UsageStoreScreen />, control: "usage-store-tabs", from: 340 },
  // A phone's box shares its width between the buttons, for the thumb.
  "New schedule": {
    page: <ScheduleFormSheet visible mode="create" onClose={nothing} />,
    control: "schedule-form-submit",
    from: 700,
  },
  "Pair or invite": {
    page: <PairOrInviteModal serverId="srv" flow={INVITE_FLOW} onClose={nothing} />,
    control: "pair-or-invite-create",
    from: 700,
  },
};

/** The most a control may be wider than the words in it: its padding, an icon and its thumb. */
const ROUND_THE_WORDS = 90;

function widthOfWords(control: HTMLElement): number {
  const words = [...control.querySelectorAll<HTMLElement>("*")].filter(
    (element) => element.children.length === 0 && element.textContent,
  );
  const range = document.createRange();
  return words.reduce((total, word) => {
    range.selectNodeContents(word);
    return total + range.getBoundingClientRect().width;
  }, 0);
}

it("rule: tab switches and box buttons are as wide as their words on every page", async () => {
  await assertProperty(
    asyncProperty(
      constantFrom(...Object.keys(PAGES)),
      integer({ min: 0, max: 800 }),
      async (name, wider) => {
        const { page: shown, control: testID, from } = PAGES[name];
        await page.viewport(from + wider, 844);
        seedHosts(COMPUTER);
        await mountInApp(shown);
        await expect.poll(() => find(testID)).not.toBeNull();
        const control = find(testID);
        if (!control) throw new Error(`${name} has no ${testID}`);
        expect(control.getBoundingClientRect().width).toBeLessThanOrEqual(
          widthOfWords(control) + ROUND_THE_WORDS,
        );
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);

it("keeps both buttons of New schedule small on a computer", async () => {
  await page.viewport(1180, 820);
  seedHosts(COMPUTER);
  await mountInApp(PAGES["New schedule"].page);
  await expect.poll(() => find("schedule-form-submit")).not.toBeNull();
  const buttons = find("schedule-form-submit")?.parentElement?.parentElement?.children ?? [];
  expect([...buttons].map((button) => button.textContent)).toEqual(["Cancel", "Create schedule"]);
  // Stretched over the box they are 224 px each.
  for (const button of buttons) {
    expect(button.getBoundingClientRect().width).toBeLessThan(170);
  }
});
