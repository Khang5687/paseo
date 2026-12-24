import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, type Page } from "@playwright/test";
import { test as base } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { addConnectedHostAndReload } from "../support/helpers/hosts";
import {
  startIsolatedHostDaemon,
  type IsolatedHostDaemon,
} from "../support/helpers/isolated-host-daemon";
import { writeUsageStore, type SeededLimits } from "../support/helpers/usage-store";

// "What 1% of the limit buys" on Agent usage: a bar per step of one login's week limit, its average
// for the range, and one bar's numbers on a tap or under the mouse. See docs/usage-page.md.

// Nothing ends near 6 or 24 hours ago, so an hour that turns during the test moves no step.
const CLAUDE = {
  account: "max20@example.com",
  plan: "Max 20x",
  firstHoursAgo: 61,
  steps: [
    { hoursAgo: 60, points: 10, costUsd: 200 },
    { hoursAgo: 12, points: 8, costUsd: 240 },
    { hoursAgo: 3, points: 1, costUsd: 30, agents: 2 },
    { hoursAgo: 2, points: 2, costUsd: 80, agents: 3 },
    { hoursAgo: 1, points: 1, costUsd: 50, agents: 5 },
  ],
};
/** A plan a quarter the size: $8 per 1% in the hours the other pays $40. */
const CLAUDE_SMALL = {
  account: "max5@example.com",
  plan: "Max 5x",
  firstHoursAgo: 61,
  steps: [
    { hoursAgo: 3, points: 5, costUsd: 40 },
    { hoursAgo: 2, points: 2, costUsd: 16 },
  ],
};
const CHATGPT = {
  account: "gpt@example.com",
  plan: "plus",
  firstHoursAgo: 61,
  steps: [
    { hoursAgo: 4, points: 5, costUsd: 10 },
    { hoursAgo: 2, points: 3 },
  ],
};

/** Opens Agent usage on a host of its own whose usage store has these limits. */
const test = base.extend<{ openAgentUsage: (limits: SeededLimits) => Promise<void> }>({
  openAgentUsage: async ({ page }, provide) => {
    const dir = mkdtempSync(path.join(tmpdir(), "paseo-limit-value-"));
    const storeFile = path.join(dir, "usage.db");
    let host: IsolatedHostDaemon | null = null;
    await provide(async (limits) => {
      writeUsageStore(storeFile, limits);
      host = await startIsolatedHostDaemon("limit-value", {
        environment: { ...process.env, PASEO_USAGE_DB: storeFile },
      });
      await gotoAppShell(page);
      await addConnectedHostAndReload(page, {
        serverId: host.serverId,
        label: "Usage host",
        port: host.port,
        destination: "/agent-usage",
      });
      await expect(page.getByTestId("limit-value-card")).toBeVisible({ timeout: 30_000 });
    });
    await (host as IsolatedHostDaemon | null)?.close();
    rmSync(dir, { recursive: true, force: true });
  },
});

async function shot(page: Page, name: string): Promise<void> {
  const file = test.info().outputPath(name);
  await page.screenshot({ path: file });
  await test.info().attach(name, { path: file, contentType: "image/png" });
}

/** The middle of the bar of the step read 2 hours ago: its slot in the 6-hour range is an hour. */
async function secondNewestBar(page: Page): Promise<{ x: number; y: number }> {
  const plot = page.getByTestId("limit-value-plot");
  await plot.scrollIntoViewIfNeeded();
  const box = (await plot.boundingBox())!;
  return { x: box.width * (1 - 2.5 / 6), y: box.height / 2 };
}

test.describe("What 1% of the limit buys", () => {
  test.describe.configure({ timeout: 180_000 });

  test.describe("phone width", () => {
    test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

    test("a range has its average, and a tap on a bar shows that step", async ({
      page,
      openAgentUsage,
    }) => {
      await openAgentUsage({ claude: [CLAUDE_SMALL, CLAUDE], chatgpt: [CHATGPT] });
      const total = page.getByTestId("limit-value-total");
      const readout = page.getByTestId("limit-value-readout");
      // $400 for 12 points in the last day, against $200 for 10 points before it.
      await expect(total).toHaveText("$33.33");
      await expect(page.getByTestId("limit-value-change")).toHaveText(
        "67% more than the 7 days before",
      );
      await expect(readout).toContainText("4 steps");

      await page.getByTestId("limit-value-range-6h").tap();
      await expect(total).toHaveText("$40.00");
      await expect(readout).toContainText("3 steps");

      await page.getByTestId("limit-value-plot").tap({ position: await secondNewestBar(page) });
      await expect(readout).toContainText("$80.00");
      await expect(readout).not.toContainText("3 steps");
      await shot(page, "limit-value-phone.png");

      await page.getByTestId("limit-value-limit-chatgpt").tap();
      await expect(total).toHaveText("$2.00");
      // The bar of 2 hours ago is still chosen: ChatGPT rose then too, by use the store missed.
      await expect(readout).toContainText("Not all use was recorded");
      await expect(readout).toContainText("3%");
      await expect(readout).not.toContainText("$");
      await shot(page, "limit-value-unrecorded-phone.png");
    });

    test("a limit that never rose says so", async ({ page, openAgentUsage }) => {
      await openAgentUsage({ claude: [{ ...CLAUDE, firstHoursAgo: 5, steps: [] }] });
      await expect(page.getByTestId("limit-value-empty")).toBeVisible();
      await expect(page.getByTestId("limit-value-total")).toHaveText("–");
      // One limit needs no picker, and neither does one login.
      await expect(page.getByTestId("limit-value-limits")).toHaveCount(0);
      await expect(page.getByTestId("limit-value-login")).toHaveText("Max 20x · max20@example.com");
    });

    test("two logins have a number each, and a tap shows the other one", async ({
      page,
      openAgentUsage,
    }) => {
      await openAgentUsage({ claude: [CLAUDE_SMALL, CLAUDE] });
      const total = page.getByTestId("limit-value-total");
      const big = page.getByTestId("limit-value-login-max20@example.com");
      const small = page.getByTestId("limit-value-login-max5@example.com");
      await page.getByTestId("limit-value-range-6h").tap();
      // The login with the most dollars is shown first.
      await expect(big).toHaveAttribute("aria-checked", "true");
      await expect(big).toContainText("$40.00");
      await expect(small).toContainText("$8.00");
      await expect(total).toHaveText("$40.00");
      await small.tap();
      await expect(small).toHaveAttribute("aria-checked", "true");
      await expect(total).toHaveText("$8.00");
      await expect(page.getByTestId("limit-value-readout")).toContainText("2 steps");
      await expect(page.getByTestId("limit-value-unknown-login")).toHaveCount(0);
      await shot(page, "limit-value-two-logins-phone.png");
    });

    test("spend without a login is named, and a store with no logins at all says so", async ({
      page,
      openAgentUsage,
    }) => {
      await openAgentUsage({
        claude: [CLAUDE, { ...CLAUDE_SMALL, unnamedSpend: true }],
        chatgpt: [{ ...CHATGPT, unnamedSpend: true }],
      });
      await expect(page.getByTestId("limit-value-total")).toHaveText("$33.33");
      await expect(page.getByTestId("limit-value-unknown-login")).toContainText("$56.00 of Claude");
      await expect(page.getByTestId("limit-value-login-max5@example.com")).toContainText("–");
      await page.getByTestId("limit-value-limit-chatgpt").tap();
      await expect(page.getByTestId("limit-value-message")).toContainText("needs newer data");
      await expect(page.getByTestId("limit-value-total")).toHaveCount(0);
      await shot(page, "limit-value-no-logins-phone.png");
    });
  });

  test.describe("desktop", () => {
    test.use({ viewport: { width: 1440, height: 900 } });

    test("the mouse over a bar shows that step, and off the chart shows the range", async ({
      page,
      openAgentUsage,
    }) => {
      await openAgentUsage({ claude: [CLAUDE] });
      const readout = page.getByTestId("limit-value-readout");
      await page.getByTestId("limit-value-range-6h").click();
      await expect(readout).toContainText("3 steps");
      await page.getByTestId("limit-value-plot").hover({ position: await secondNewestBar(page) });
      await expect(readout).toContainText("$80.00");
      await shot(page, "limit-value-desktop.png");
      await page.getByTestId("limit-value-total").hover();
      await expect(readout).toContainText("3 steps");
    });
  });
});
