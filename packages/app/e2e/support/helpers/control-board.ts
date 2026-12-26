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

/** Opens SEND's review and presses SEND there. The review closes at once: it never shows up empty. */
export async function sendFromReview(page: Page, tap: boolean): Promise<void> {
  await press(page.getByTestId("board-send-review"), tap);
  const review = page.getByTestId("board-review");
  await expect(review).toBeVisible();
  await review.evaluate((element) => {
    // Every commit, so a page that shows for one frame counts too.
    new MutationObserver(() => {
      const shown = document.querySelector('[data-testid="board-review"]');
      if (shown?.textContent?.includes("Nothing to send yet")) {
        document.body.dataset.emptyReview = "seen";
      }
    }).observe(element.ownerDocument.body, { childList: true, subtree: true, characterData: true });
  });
  await press(page.getByTestId("board-send"), tap);
  await expect(review).toHaveCount(0);
  // The SEND is over once its count is gone.
  await expect(page.getByTestId("board-send-review").filter({ hasText: /[1-9]/ })).toHaveCount(0, {
    timeout: 30_000,
  });
  await expect(page.locator("body")).not.toHaveAttribute("data-empty-review", "seen");
}

/** No word of the chat's last reply is painted past the chat's right edge. */
export async function expectReplyInsideChat(chat: Locator): Promise<void> {
  const reply = chat.getByTestId("assistant-message").last();
  await expect(reply).toBeVisible({ timeout: 30_000 });
  const { x, width } = await boxOf(chat);
  const right = await reply.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return Math.max(...[...range.getClientRects()].map((rect) => rect.right));
  });
  expect(right).toBeLessThanOrEqual(x + width);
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

/** The words of a part drawn at less than 4.5 to 1 on what is behind them. Dead keys may look dead. */
function listWeakWords(part: Element): string[] {
  const context = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("No canvas to read colours with");
  const read = (color: string): number[] => {
    context.clearRect(0, 0, 1, 1);
    context.fillStyle = color;
    context.fillRect(0, 0, 1, 1);
    return [...context.getImageData(0, 0, 1, 1).data];
  };
  const lay = ([red, green, blue, alpha]: number[], under: number[]): number[] =>
    [red, green, blue].map((value, index) => (value * alpha + under[index] * (255 - alpha)) / 255);
  const brightness = (color: number[]): number => {
    const [red, green, blue] = color.map((value) => {
      const share = value / 255;
      return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  };
  const backOf = (element: Element | null): number[] =>
    element
      ? lay(read(getComputedStyle(element).backgroundColor), backOf(element.parentElement))
      : [255, 255, 255];
  return [...part.querySelectorAll("*")].flatMap((element) => {
    const words = [...element.childNodes]
      .filter((node) => node.nodeType === Node.TEXT_NODE)
      .map((node) => node.textContent?.trim())
      .join("");
    const isShown = element.checkVisibility({ opacityProperty: true, visibilityProperty: true });
    if (!words || !isShown || element.closest("[aria-disabled=true]")) return [];
    const back = backOf(element);
    const ink = lay(read(getComputedStyle(element).color), back);
    const [dark, light] = [brightness(ink), brightness(back)].sort((a, b) => a - b);
    const contrast = (light + 0.05) / (dark + 0.05);
    return contrast < 4.5 ? [`${words}: ${contrast.toFixed(1)}`] : [];
  });
}

/** Every word of the part can be read. */
export async function expectWordsRead(part: Locator): Promise<void> {
  await expect.poll(() => part.evaluate(listWeakWords)).toEqual([]);
}
