import { array, assert as assertProperty, asyncProperty, boolean, constantFrom } from "fast-check";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { i18n } from "@/i18n/i18next";
import { find, mountInApp, press, unmountFromApp } from "@/test/mount-in-app";
import { seedHosts } from "@/test/seed-hosts";
import { UsageStoreScreen } from "./usage-store-screen";

const opened = vi.hoisted(() => [] as unknown[]);
vi.mock("expo-router", async (importActual) => ({
  ...(await importActual<typeof import("expo-router")>()),
  router: { push: (route: unknown) => opened.push(route) },
}));

const LANGUAGES = ["ar", "en", "es", "fr", "ja", "ko", "pt-BR", "ru", "vi", "zh-CN"];

beforeEach(() => page.viewport(390, 844));
afterEach(async () => {
  unmountFromApp();
  seedHosts([]);
  await i18n.changeLanguage("en");
});

/** Opens Agent usage on computers that have no usage store. */
async function openAgentUsage(connected: readonly boolean[]): Promise<void> {
  opened.length = 0;
  seedHosts(
    connected.map((online, index) => ({
      serverId: `srv-${index}`,
      label: `computer-${index}`,
      online: online ? { client: {}, features: {} } : null,
    })),
  );
  await mountInApp(<UsageStoreScreen />);
}

it("rule: Agent usage without numbers offers him a way on that works", async () => {
  await assertProperty(
    asyncProperty(
      array(boolean(), { maxLength: 3 }),
      constantFrom(...LANGUAGES),
      async (connected, language) => {
        await i18n.changeLanguage(language);
        await openAgentUsage(connected);
        await expect.poll(() => find("usage-store-status")?.textContent ?? "").not.toBe("");
        expect(find("usage-store-open-spend")).not.toBeNull();
        await press("usage-store-open-spend");
        expect(opened).toEqual(["/spend"]);
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);

it("says in plain words where the numbers come from", async () => {
  await openAgentUsage([true]);
  await expect
    .poll(() => find("usage-store-status")?.textContent)
    .toBe(
      "No numbers yet. They come from a small program that saves what your agents use, and none of your connected computers runs it. Spend shows what your chats cost without it.",
    );
});
