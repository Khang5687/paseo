# Lab only: a spec that runs the Command Center's "Go to what waits for me" over and over, with Enter
# pressed ever earlier, and writes down where the keyboard went when the box did not get it.
open('packages/app/e2e/browser/lab-altj.spec.ts', 'w').write(r'''import { expect } from "@playwright/test";
import { test } from "../support/fixtures";
import { composerLocator } from "../support/helpers/composer";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";
import { questionsReply } from "../support/helpers/control-board-chats";

const VARIANTS = [
  { name: "to and fro, picture", slow: 1, picture: true, early: false },
  { name: "to and fro", slow: 1, picture: false, early: true },
  { name: "to and fro, picture, slow", slow: 4, picture: true, early: false },
  { name: "to and fro, slow", slow: 4, picture: false, early: true },
  { name: "to and fro, very slow", slow: 10, picture: false, early: true },
];

test.use({ viewport: { width: 1000, height: 800 } });

for (const variant of VARIANTS) {
  test(`lab ${variant.name}`, async ({ page }) => {
    test.setTimeout(900_000);
    const plan = await seedMockAgentWorkspace({
      repoPrefix: "jump-plan-",
      title: "Plan work",
      initialPrompt: "emit a synthetic plan approval",
    });
    const asks = await seedMockAgentWorkspace({
      repoPrefix: "jump-asks-",
      title: "Asking work",
      initialPrompt: "Plan the colors.",
      featureValues: {
        mockAssistantResponses: [
          questionsReply([
            { label: "Q700", title: "Color", pick: "blue" },
            { label: "Q701", title: "Font", pick: "serif" },
          ]),
          "Thanks.",
        ],
      },
    });
    const box = page.getByTestId("waiting-permission-box").filter({ visible: true });
    const panel = page.getByTestId("command-center-panel");
    const firstAnswer = page.getByTestId("open-question-Q700-text");
    let bad = 0;
    let done = 0;
    const kinds: Record<string, number> = {};
    try {
      await page.addInitScript(() => {
        const log: string[] = [];
        (window as unknown as { __focusLog: string[] }).__focusLog = log;
        const name = (node: EventTarget | null) =>
          node instanceof Element
            ? `${node.tagName}#${node.getAttribute("data-testid") ?? node.getAttribute("aria-label") ?? ""}`
            : String(node);
        const told = (label: string, node: Node) => {
          if (!(node instanceof Element)) return;
          const found = node.matches('[data-testid="waiting-permission-box"]')
            ? node
            : node.querySelector('[data-testid="waiting-permission-box"]');
          if (found) log.push(`${Math.round(performance.now())} BOX ${label}`);
        };
        new MutationObserver((records) => {
          for (const record of records) {
            for (const node of record.addedNodes) told("added", node);
            for (const node of record.removedNodes) told("removed", node);
          }
        }).observe(document, { childList: true, subtree: true });
        for (const type of ["focusin", "focusout", "keydown", "pointerdown"]) {
          window.addEventListener(
            type,
            (event) =>
              log.push(
                `${Math.round(performance.now())} ${type} ${(event as KeyboardEvent).key ?? ""} ${name(event.target)} palette=${document.querySelector('[data-testid="command-center-panel"]') !== null}`,
              ),
            true,
          );
        }
      });
      await openAgentRoute(page, plan);
      await expect(box).toBeVisible({ timeout: 30_000 });
      // The first round goes there and back, so that the address is the one a jump leaves.
      await box.focus();
      await page.keyboard.press("Alt+J");
      await expect(firstAnswer).toBeFocused({ timeout: 30_000 });
      await page.keyboard.press("Alt+J");
      await expect(box).toBeFocused({ timeout: 30_000 });
      const planUrl = page.url();
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: variant.slow });
      for (let index = 0; index < 50; index += 1) {
        await box.focus();
        await page.keyboard.press("Alt+J");
        await expect(firstAnswer).toBeFocused({ timeout: 30_000 });
        await page.waitForTimeout((index % 5) * 40);
        await page.keyboard.press("Alt+J");
        await expect.poll(() => page.url(), { timeout: 30_000 }).toBe(planUrl);
        await expect(box).toBeFocused({ timeout: 30_000 });
        await composerLocator(page).filter({ visible: true }).click();
        await page.getByTestId("sidebar-search").click();
        await expect(panel).toBeVisible();
        await page.keyboard.type("waits");
        if (!variant.early) {
          await expect(panel.getByText("Go to what waits for me")).toBeVisible();
        }
        if (variant.picture) {
          await page.screenshot({ path: test.info().outputPath(`palette.png`) });
        }
        await page.keyboard.press("Enter");
        done += 1;
        try {
          await expect(box).toBeFocused({ timeout: 6_500 });
        } catch {
          bad += 1;
          await page.screenshot({ path: test.info().outputPath(`no-focus-${index}.png`) });
          const told = await page.evaluate(() => {
            const active = document.activeElement;
            const field = document.querySelector<HTMLInputElement>('[data-testid="command-center-input"]');
            return {
              now: Math.round(performance.now()),
              url: location.pathname,
              active: active?.getAttribute("data-testid") ?? active?.outerHTML.slice(0, 200),
              palette: document.querySelector('[data-testid="command-center-panel"]') !== null,
              typed: field ? (field.value ?? field.textContent) : null,
              log: (window as unknown as { __focusLog: string[] }).__focusLog.slice(-45),
            };
          });
          const kind = `${told.palette ? `palette still open, typed ${JSON.stringify(told.typed)}` : "palette closed"}, ${page.url() === planUrl ? "same chat" : "other chat"}, focus on ${told.active}`;
          kinds[kind] = (kinds[kind] ?? 0) + 1;
          if (bad <= 4) console.log(`NOFOCUS ${JSON.stringify({ variant: variant.name, index, ...told })}`);
          if (told.palette) await page.keyboard.press("Escape");
          if (page.url() !== planUrl) {
            await openAgentRoute(page, plan);
            await expect(box).toBeVisible({ timeout: 30_000 });
          }
        }
      }
    } finally {
      console.log(`TALLY ${JSON.stringify({ variant: variant.name, done, bad, kinds })}`);
      await plan.cleanup();
      await asks.cleanup();
    }
  });
}
''')
