import { act } from "react";
import { assert as assertProperty, asyncProperty, constantFrom, integer } from "fast-check";
import { afterEach, expect, it } from "vitest";
import { find, mountInApp, press, typeInto, unmountFromApp } from "@/test/mount-in-app";
import { seedHosts } from "@/test/seed-hosts";
import { SpendWarningSettingsSection } from "./spend-warning-settings";

const MINUTES = { minutes: 1, hours: 60 } as const;
let windowMinutes: number;

afterEach(() => {
  unmountFromApp();
  seedHosts([]);
});

/** Opens the page on a computer that keeps what he saves. */
async function openWarning(): Promise<HTMLInputElement> {
  const config = () => ({ spendWarning: { enabled: true, amountUsd: 5, windowMinutes } });
  seedHosts([
    {
      serverId: "srv",
      label: "omen",
      online: {
        client: {
          getDaemonConfig: async () => ({ requestId: "read", config: config() }),
          patchDaemonConfig: async (patch: { spendWarning: { windowMinutes?: number } }) => {
            windowMinutes = patch.spendWarning.windowMinutes ?? windowMinutes;
            return { requestId: "write", config: config() };
          },
        } as never,
        features: { spend: true },
      },
    },
  ]);
  await mountInApp(<SpendWarningSettingsSection />);
  await expect.poll(readBox).not.toBeNull();
  const box = readBox();
  if (!box) throw new Error("The box is not on screen");
  return box;
}

function readBox(): HTMLInputElement | null {
  return find<HTMLInputElement>("spend-warning-window-input");
}

async function setWindow(count: number, unit: keyof typeof MINUTES): Promise<void> {
  const box = await openWarning();
  await press(`spend-warning-unit-${unit}`);
  await typeInto(box, String(count));
  await act(async () => {
    box.focus();
    box.blur();
  });
}

it("rule: the spend warning keeps the time he typed, in minutes or in hours", async () => {
  await assertProperty(
    asyncProperty(
      integer({ min: 1, max: 1440 }),
      integer({ min: 1, max: 24 }),
      constantFrom<keyof typeof MINUTES>("minutes", "hours"),
      async (before, count, unit) => {
        windowMinutes = before;
        await setWindow(count, unit);
        await expect.poll(() => windowMinutes).toBe(count * MINUTES[unit]);
        expect(readBox()?.value).toBe(String(count));
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);

it("keeps 5 hours as 300 minutes", async () => {
  windowMinutes = 60;
  await setWindow(5, "hours");
  await expect.poll(() => windowMinutes).toBe(300);
});
