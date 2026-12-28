import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { seedWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";
import { waitForSidebarHydration } from "../support/helpers/workspace-ui";

interface Point {
  x: number;
  y: number;
}

// An 11-inch iPad on its side.
test.use({ viewport: { width: 1194, height: 834 }, isMobile: true, hasTouch: true });

function resizeHandle(page: Page) {
  return page.getByTestId("left-sidebar-resize-handle").filter({ visible: true });
}

async function sidebarEdge(page: Page): Promise<number> {
  const box = (await resizeHandle(page).boundingBox())!;
  return box.x + box.width;
}

/** A row's ⋯ button that lies under the grip, and the middle of it. */
async function findMenuButtonUnderGrip(page: Page, workspaceIds: string[]) {
  const grip = (await resizeHandle(page).boundingBox())!;
  for (const workspaceId of workspaceIds) {
    const key = `${getServerId()}:${workspaceId}`;
    const box = await page.getByTestId(`sidebar-workspace-kebab-${key}`).boundingBox();
    if (!box) continue;
    const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    if (point.x >= grip.x && point.y >= grip.y && point.y <= grip.y + grip.height) {
      return { key, point };
    }
  }
  return null;
}

async function drag(page: Page, points: readonly Point[]): Promise<void> {
  const input = await page.context().newCDPSession(page);
  for (const [index, { x, y }] of points.entries()) {
    await input.send("Input.dispatchTouchEvent", {
      type: index === 0 ? "touchStart" : "touchMove",
      touchPoints: [{ x, y }],
    });
  }
  await input.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await input.detach();
}

test("a row's menu button under the sidebar's grip takes taps, and a drag from it resizes", async ({
  page,
  onCleanup,
}) => {
  test.setTimeout(180_000);
  const workspaces = await Promise.all(
    Array.from({ length: 6 }, (_, index) => seedWorkspace({ repoPrefix: `grip-taps-${index}-` })),
  );
  for (const workspace of workspaces) onCleanup(workspace.cleanup);
  const workspaceIds = workspaces.map((workspace) => workspace.workspaceId);

  await gotoAppShell(page);
  await waitForSidebarHydration(page);
  await expect(resizeHandle(page)).toBeVisible();
  await expect.poll(() => findMenuButtonUnderGrip(page, workspaceIds)).not.toBeNull();
  const { key, point } = (await findMenuButtonUnderGrip(page, workspaceIds))!;
  const menuItem = page.getByTestId(`sidebar-workspace-menu-copy-path-${key}`);
  const edge = await sidebarEdge(page);

  await test.step("a tap opens the menu", async () => {
    await page.touchscreen.tap(point.x, point.y);
    await expect(menuItem).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(menuItem).toHaveCount(0);
    expect(await sidebarEdge(page)).toBe(edge);
  });

  await test.step("a sideways drag resizes and opens nothing", async () => {
    await drag(
      page,
      Array.from({ length: 9 }, (_, step) => ({ x: point.x + step * 8, y: point.y })),
    );
    await expect.poll(async () => Math.abs((await sidebarEdge(page)) - edge - 64)).toBeLessThan(3);
    // Long enough for a late click to have opened it.
    await page.waitForTimeout(500);
    await expect(menuItem).toHaveCount(0);
  });

  await test.step("a slow press leaves the width alone", async () => {
    const widened = await sidebarEdge(page);
    const input = await page.context().newCDPSession(page);
    const touchPoints = [{ x: point.x + 64, y: point.y }];
    await input.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints });
    await page.waitForTimeout(1_000);
    await expect(page.getByTestId("left-sidebar-resize-handle-grip")).toHaveCSS("opacity", "0");
    await input.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await input.detach();
    await page.waitForTimeout(300);
    expect(await sidebarEdge(page)).toBe(widened);
  });

  await test.step("a row that is held, then moved sideways, leaves the width alone", async () => {
    const widened = await sidebarEdge(page);
    const input = await page.context().newCDPSession(page);
    const touch = (type: "touchStart" | "touchMove", x: number) =>
      input.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: [{ x: point.x + 64 + x, y: point.y }],
      });
    await touch("touchStart", 0);
    // Rows are picked up after 180 ms.
    await page.waitForTimeout(500);
    for (let x = 8; x <= 64; x += 8) await touch("touchMove", x);
    await input.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await input.detach();
    await page.waitForTimeout(500);
    expect(await sidebarEdge(page)).toBe(widened);
  });
});
