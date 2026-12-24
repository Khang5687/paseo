import type { Locator, Page } from "@playwright/test";
import { expect } from "../fixtures";
import { openAgentRoute, type MockAgentWorkspace } from "./mock-agent";
import { getServerId } from "./server-id";

export function press(locator: Locator, tap: boolean): Promise<void> {
  return tap ? locator.tap() : locator.click();
}

/** A key inside a key is invalid HTML. React says so in development builds only; the page always can. */
export async function expectNoKeyInKey(page: Page): Promise<void> {
  await expect(page.getByTestId("board-screen").locator("button button")).toHaveCount(0);
}

/** Brings a chat into the big area: it is there already, or its Next up row focuses it. */
export async function focusChat(
  page: Page,
  chat: MockAgentWorkspace,
  tap: boolean,
): Promise<Locator> {
  const big = page.getByTestId(`board-chat-${chat.workspaceId}`);
  const row = page.getByTestId(`board-next-${chat.workspaceId}`);
  await expect(big.or(row).first()).toBeVisible({ timeout: 30_000 });
  if (!(await big.isVisible())) await press(row, tap);
  await expect(big).toBeVisible();
  await expectNoKeyInKey(page);
  return big;
}

export async function openBoard(page: Page, from: MockAgentWorkspace): Promise<void> {
  await openAgentRoute(page, from);
  await expect(page.getByTestId("user-message").first()).toBeVisible({ timeout: 30_000 });
  await boardButton(page).click();
  await expect(page.getByTestId("board-screen")).toBeVisible({ timeout: 30_000 });
}

/** The Board button in the sidebar's bottom bar: the phone's pill or the desktop footer. */
export function boardButton(page: Page): Locator {
  return page.locator('[data-testid="sidebar-board"]:visible');
}

/** The street (docs/control-board.md, "The street"). Auto leaves it off on a runner's software GPU. */
export async function pickGraphics(page: Page, level: "low" | "off", tap: boolean): Promise<void> {
  await press(page.getByTestId("board-settings-key"), tap);
  await press(page.getByTestId(`board-settings-graphics-${level}`), tap);
  await press(page.getByTestId("board-settings-close"), tap);
}

export async function expectStreetLive(page: Page): Promise<void> {
  await expect(page.getByTestId("board-scene-view")).toHaveCSS("opacity", "1", {
    timeout: 60_000,
  });
}

export async function expectNoStreet(page: Page): Promise<void> {
  await expect(page.getByTestId("board-scene")).toHaveCount(0);
  await expect(page.getByTestId("board-scene-view")).toHaveCount(0);
  await expect(page.getByTestId("board-street-size")).toHaveCount(0);
}

/** What the page says when he taps a person. Where they stand on the canvas is the street's own. */
export async function tapPerson(page: Page, chat: MockAgentWorkspace): Promise<void> {
  const id = `${getServerId()}:${chat.workspaceId}`;
  await page
    .frameLocator('[data-testid="board-scene-frame"]')
    .locator("body")
    .evaluate((_, person) => {
      window.parent.postMessage({ type: "tap", target: "chat", id: person }, "*");
    }, id);
}

export async function boxOf(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error("Expected the element to have a box");
  return box;
}

export async function expectInside(inner: Locator, outer: Locator): Promise<void> {
  const [a, b] = [await boxOf(inner), await boxOf(outer)];
  expect(a.x).toBeGreaterThanOrEqual(b.x - 1);
  expect(a.y).toBeGreaterThanOrEqual(b.y - 1);
  expect(a.x + a.width).toBeLessThanOrEqual(b.x + b.width + 1);
  expect(a.y + a.height).toBeLessThanOrEqual(b.y + b.height + 1);
}

/** The key is whole in the window, and a tap at its middle lands on it and not on what lies over it. */
export async function expectInReach(key: Locator): Promise<void> {
  await expect(key).toBeInViewport({ ratio: 1 });
  await expect
    .poll(() =>
      key.evaluate((element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        const hit = document.elementFromPoint(x + width / 2, y + height / 2);
        return element.contains(hit);
      }),
    )
    .toBe(true);
}
