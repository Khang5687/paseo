import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Locator } from "@playwright/test";
import { expect, test, type Page } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { pluginRequirements } from "../support/helpers/plugin-fixture";
import { approveClientPluginsInUi } from "../support/helpers/plugin-execution-approval";
import {
  seedWorkspace,
  type SeedDaemonClient,
  type SeededWorkspace,
} from "../support/helpers/seed-client";
import { openMobileAgentSidebar } from "../support/helpers/sidebar";

const PLUGIN_ID = "phone-icon-row-e2e";
const ITEM_IDS = ["approvals", "decisions", "tasks", "accounts"] as const;
const PROJECT_NAMES = ["paseo", "fretz", "bible", "fitup", "homelab", "agent", "wedding", "rmit"];

// Four header items like the owner's: one with a dot, one with a count.
const PLUGIN_SOURCE = `import { Text, View } from "react-native";
import { SidebarRow } from "@getpaseo/plugin/client/ui";

function Body({ theme }) {
  return <View style={{ flex: 1, padding: 24 }}><Text style={{ color: theme.colors.foreground }}>Icon row screen body</Text></View>;
}

function item(icon, badge) {
  return function Item({ currentScreen, openScreen }) {
    return <SidebarRow icon={icon} badge={badge} active={currentScreen?.screenId === "body"} onPress={() => openScreen({ screenId: "body" })} />;
  };
}

export default function contribute(client) {
  client.addScreen({ id: "body", title: "Body", Component: Body });
  client.addSidebarHeaderItem({ id: "approvals", title: "Send approvals", Component: item("ShieldCheck", { tone: "attention" }) });
  client.addSidebarHeaderItem({ id: "decisions", title: "Decisions", Component: item("Scale") });
  client.addSidebarHeaderItem({ id: "tasks", title: "Tasks", Component: item("ListTodo", { count: 3, tone: "warning" }) });
  client.addSidebarHeaderItem({ id: "accounts", title: "Accounts", Component: item("Users") });
  return () => {};
}
`;

function iconButton(page: Page, itemId: string): Locator {
  return page
    .locator('[data-testid="sidebar-phone-icon-row"]:visible')
    .getByTestId(`plugin-sidebar-${PLUGIN_ID}-${itemId}`);
}

interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The opening sidebar can replace an element between finding it and measuring it. */
async function boxes(locators: readonly Locator[]): Promise<Box[]> {
  let found: Box[] = [];
  await expect(async () => {
    const measured = await Promise.all(locators.map((locator) => locator.boundingBox()));
    found = measured.map((box) => {
      if (!box) throw new Error("expected a laid-out element");
      return box;
    });
  }).toPass({ timeout: 10_000 });
  return found;
}

/** Fails when `inner` is cut off by `outer`'s box (a scroll view clips there). */
async function expectInside(inner: Locator, outer: Locator): Promise<void> {
  const [a, b] = await boxes([inner, outer]);
  expect(a.y).toBeGreaterThanOrEqual(b.y);
  expect(a.x).toBeGreaterThanOrEqual(b.x);
  expect(a.y + a.height).toBeLessThanOrEqual(b.y + b.height);
}

/** A mock agent that keeps going; the plan-approval prompt makes it wait on the owner. */
async function startAgent(
  client: SeedDaemonClient,
  project: SeededWorkspace,
  initialPrompt: string,
): Promise<void> {
  await client.createAgent({
    provider: "mock",
    cwd: project.repoPath,
    workspaceId: project.workspaceId,
    title: `${project.workspaceName} agent`,
    modeId: "load-test",
    model: "thirty-minute-stream",
    initialPrompt,
  });
}

async function tops(locators: readonly Locator[]): Promise<number[]> {
  return (await boxes(locators)).map((box) => Math.round(box.y));
}

/** A held touch, as a finger does it: touch start, wait, touch end. */
async function longPress(page: Page, target: Locator): Promise<void> {
  const box = await target.boundingBox();
  if (!box) throw new Error("long-press target must be laid out");
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [point] });
  await page.waitForTimeout(900);
  await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await cdp.detach();
}

test.use({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 3,
  hasTouch: true,
  colorScheme: "dark",
});

test("the phone sidebar shows plugin items as one icon row and the project chips in two rows", async ({
  page,
}, info) => {
  test.setTimeout(180_000);
  const projects: SeededWorkspace[] = [];
  for (const name of PROJECT_NAMES) {
    projects.push(await seedWorkspace({ repoPrefix: `${name}-`, title: `${name} work` }));
  }
  const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  const config = await client.getDaemonConfig();
  const directory = await mkdtemp(path.join(tmpdir(), "paseo-phone-icon-row-"));
  try {
    await writeFile(
      path.join(directory, "paseo-plugin.json"),
      JSON.stringify({ id: PLUGIN_ID, requirements: pluginRequirements }),
    );
    await writeFile(path.join(directory, "index.client.tsx"), PLUGIN_SOURCE);
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.installDirectoryPlugin(directory);
    // Status dots on a top-row chip (waiting) and a bottom-row chip (working); the projects sort
    // by name, so "agent" deals to the top row and "bible" to the bottom.
    const byName = (name: string) => projects[PROJECT_NAMES.indexOf(name)];
    await startAgent(byName("agent").client, byName("agent"), "emit a synthetic plan approval");
    await startAgent(byName("bible").client, byName("bible"), "keep streaming for the test");

    await gotoAppShell(page);
    await approveClientPluginsInUi(page, [PLUGIN_ID]);
    await openMobileAgentSidebar(page);
    // While the projects load, the sidebar shows placeholder rows; the loaded list then mounts the
    // icon row and the chips again. Measuring before that reads elements that are about to go.
    await expect(page.getByTestId("sidebar-project-workspace-list-scroll")).toBeVisible({
      timeout: 30_000,
    });
    await expect(
      page.locator(
        '[data-testid="sidebar-project-chip-scroll"]:visible [data-testid^="sidebar-project-chip-item-"]',
      ),
    ).toHaveCount(PROJECT_NAMES.length, { timeout: 30_000 });

    await test.step("the plugin items sit on one line as icon buttons, badges on their corners", async () => {
      const buttons = ITEM_IDS.map((id) => iconButton(page, id));
      for (const button of buttons) await expect(button).toBeVisible({ timeout: 30_000 });
      expect(new Set(await tops(buttons)).size).toBe(1);
      await expect(iconButton(page, "tasks")).toHaveAttribute("aria-label", "Tasks, 3");
      await expect(page.getByTestId(`plugin-sidebar-${PLUGIN_ID}-tasks-badge`)).toHaveText("3");
      await expect(page.getByTestId(`plugin-sidebar-${PLUGIN_ID}-approvals-badge`)).toBeVisible();
      // Badges hang over their buttons' corners; the row's scroll view must not cut them off.
      const iconScroll = page.locator('[data-testid="sidebar-phone-icon-scroll"]:visible');
      for (const id of ["approvals", "tasks"]) {
        await expectInside(page.getByTestId(`plugin-sidebar-${PLUGIN_ID}-${id}-badge`), iconScroll);
      }
      // The Plugins list is gone.
      await expect(page.locator('[data-testid="sidebar-plugins-header"]:visible')).toHaveCount(0);
    });

    await test.step("the chips fill two rows that scroll together", async () => {
      const scroll = page.locator('[data-testid="sidebar-project-chip-scroll"]:visible');
      const top = scroll.getByTestId("sidebar-project-chip-line-top");
      const bottom = scroll.getByTestId("sidebar-project-chip-line-bottom");
      await expect(top.getByTestId("sidebar-project-chip-needs-you")).toBeVisible();
      await expect(bottom.getByTestId("sidebar-project-chip-all")).toBeVisible();
      const chips = scroll.locator('[data-testid^="sidebar-project-chip-item-"]');
      await expect(chips).toHaveCount(PROJECT_NAMES.length, { timeout: 30_000 });
      const [topY, bottomY] = await tops([top, bottom]);
      expect(bottomY).toBeGreaterThan(topY);
      // The rows overlap neither the icon row above nor what follows.
      const rowBox = await page
        .locator('[data-testid="sidebar-phone-icon-row"]:visible')
        .boundingBox();
      expect(rowBox && rowBox.y + rowBox.height).toBeLessThanOrEqual(topY);
      // A waiting chip in the top row and a working chip in the bottom row show their status
      // marks whole.
      for (const name of ["agent", "bible"]) {
        const chip = chips.filter({ hasText: name });
        await expect(chip).toHaveAttribute("aria-label", /Asking you|Working/, { timeout: 30_000 });
        await expectInside(chip, scroll);
      }
      await page.screenshot({ path: info.outputPath("phone-sidebar-icon-row-chips.png") });
      const scrollBox = await scroll.boundingBox();
      if (!rowBox || !scrollBox) throw new Error("expected laid-out rows");
      await page.screenshot({
        path: info.outputPath("phone-sidebar-icon-row-chips-zoom.png"),
        clip: {
          x: 0,
          y: rowBox.y - 8,
          width: 390,
          height: scrollBox.y + scrollBox.height - rowBox.y + 16,
        },
      });
    });

    await test.step("a long press opens Buttons to show, and a hidden button leaves the row", async () => {
      await longPress(page, iconButton(page, "accounts"));
      const sheet = page.getByTestId("sidebar-nav-buttons-sheet");
      await expect(sheet).toBeVisible();
      await page.screenshot({ path: info.outputPath("phone-sidebar-buttons-to-show.png") });
      await page.getByTestId(`sidebar-nav-buttons-item-plugin:${PLUGIN_ID}:accounts`).tap();
      await page.keyboard.press("Escape");
      await expect(iconButton(page, "accounts")).toHaveCount(0);
      await expect(iconButton(page, "tasks")).toBeVisible();
    });

    await test.step("a tap on an icon opens its screen", async () => {
      await iconButton(page, "decisions").tap();
      await expect(page.getByText("Icon row screen body")).toBeVisible();
    });
  } finally {
    await client.removePlugin(PLUGIN_ID).catch(() => undefined);
    await client.patchDaemonConfig({ pluginsEnabled: config.config.pluginsEnabled });
    await client.close();
    await rm(directory, { recursive: true, force: true });
    for (const project of projects) await project.cleanup();
  }
});
