# Lab only: a spec that runs the Command Center's "Go to what waits for me" over and over, with Enter
# pressed ever earlier, and writes down where the keyboard went when the box did not get it.
open('packages/app/e2e/browser/lab-altj.spec.ts', 'w').write(r'''import { expect } from "@playwright/test";
import { test } from "../support/fixtures";
import { composerLocator } from "../support/helpers/composer";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";
import { questionsReply } from "../support/helpers/control-board-chats";

const VARIANTS = [
  { name: "as the test, no picture", early: false, slow: 1 },
  { name: "Enter right after the words", early: true, slow: 1 },
  { name: "as the test, slow machine", early: false, slow: 6 },
  { name: "Enter right after the words, slow machine", early: true, slow: 6 },
  { name: "words and Enter in one go before the field", early: true, slow: 6, blind: true },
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
      const planUrl = page.url();
      await expect(box).toBeVisible({ timeout: 30_000 });
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Emulation.setCPUThrottlingRate", { rate: variant.slow });
      for (let index = 0; index < 60; index += 1) {
        await composerLocator(page).filter({ visible: true }).click();
        await page.getByTestId("sidebar-search").click();
        if (!variant.blind) await expect(panel).toBeVisible();
        await page.waitForTimeout(variant.blind ? 0 : (index % 12) * 15);
        await page.keyboard.type("waits");
        if (!variant.early) {
          await expect(panel.getByText("Go to what waits for me")).toBeVisible();
        }
        await page.keyboard.press("Enter");
        done += 1;
        try {
          await expect(box).toBeFocused({ timeout: 6_500 });
        } catch {
          bad += 1;
          const told = await page.evaluate(() => {
            const active = document.activeElement;
            const field = document.querySelector<HTMLInputElement>('[data-testid="command-center-input"]');
            return {
              now: Math.round(performance.now()),
              url: location.pathname,
              active: active?.getAttribute("data-testid") ?? active?.outerHTML.slice(0, 200),
              palette: document.querySelector('[data-testid="command-center-panel"]') !== null,
              typed: field ? (field.value ?? field.textContent) : null,
              log: (window as unknown as { __focusLog: string[] }).__focusLog.slice(-26),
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
