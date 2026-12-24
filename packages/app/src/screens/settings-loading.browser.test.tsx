import { assert as assertProperty, asyncProperty, constantFrom, integer } from "fast-check";
import { afterEach, expect, it } from "vitest";
import { page } from "vitest/browser";
import type { SettingsView } from "@/navigation/settings-navigation";
import { createLazySettingsScreen } from "@/screens/lazy-settings-screen";
import { find, mountInApp, unmountFromApp } from "@/test/mount-in-app";

/** Pages of Settings with the title he knows them by. */
const PAGES: { title: string; view: SettingsView }[] = [
  { title: "Settings", view: { kind: "root" } },
  { title: "General", view: { kind: "section", section: "general" } },
  { title: "Appearance", view: { kind: "section", section: "appearance" } },
  { title: "Chat & panes", view: { kind: "section", section: "chat" } },
  { title: "Notifications", view: { kind: "section", section: "notifications" } },
  { title: "Hosts", view: { kind: "clientHost", serverId: "srv" } },
  { title: "Workspaces", view: { kind: "host", serverId: "srv", section: "workspaces" } },
  { title: "Projects", view: { kind: "project", serverId: "srv", projectId: "prj" } },
  { title: "Providers", view: { kind: "provider", serverId: "srv", providerId: "codex" } },
];

const NeverLoads = createLazySettingsScreen(() => new Promise(() => {}));

afterEach(unmountFromApp);

function isOnScreen(element: Element | null | undefined): boolean {
  const box = element?.getBoundingClientRect();
  if (!box) return false;
  return box.width > 0 && box.height > 0 && box.top >= 0 && box.bottom <= window.innerHeight;
}

it("shows Settings and Back at once on a phone", async () => {
  await page.viewport(390, 844);
  await mountInApp(<NeverLoads view={PAGES[0].view} />);
  await expect.element(page.getByText("Settings", { exact: true })).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Back" })).toBeVisible();
});

it("rule: a settings page that is still loading already shows its title and Back", async () => {
  await assertProperty(
    asyncProperty(
      constantFrom(...PAGES),
      constantFrom(390, 820, 1440),
      integer({ min: 500, max: 1000 }),
      async ({ title, view }, width, height) => {
        await page.viewport(width, height);
        await mountInApp(<NeverLoads view={view} />);
        await expect.poll(() => find("settings-screen-loading")).not.toBeNull();
        const shownTitle = [...document.querySelectorAll("div,span,h1")].find(
          (element) => element.childElementCount === 0 && element.textContent === title,
        );
        expect(isOnScreen(shownTitle)).toBe(true);
        expect(isOnScreen(document.querySelector('[role="button"][aria-label="Back"]'))).toBe(true);
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);
