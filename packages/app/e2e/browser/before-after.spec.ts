import path from "node:path";
import type { Browser, Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";

// Compare in an agent picture's big view (docs/photo-edit.md, "Before and after").

const PHONE = { width: 360, height: 792 };
const DESKTOP = { width: 1440, height: 900 };

/** A shop page as an agent would send it; `isNew` moves one button, and changes a price and a colour. */
function shopPage(isNew: boolean): string {
  const items = [
    "Sourdough loaf",
    "Oat flat white",
    "Almond croissant",
    "Seasonal jam",
    "Rye crackers",
    "Lemon tart",
  ];
  const rows = items.map((item, index) => {
    const price = isNew && index === 2 ? "3.20" : `${index + 2}.50`;
    return `<div class="row"><i></i><div><b>${item}</b><p>Baked this morning</p></div><span>€${price}</span></div>`;
  });
  return `<meta name="viewport" content="width=device-width">
  <style>
    body { margin: 0; font: 15px sans-serif; background: #fdfaf5; color: #222; }
    header { padding: 44px 20px 14px; background: ${isNew ? "#2f6f4e" : "#8a4b2a"}; color: #fff; font-size: 22px; }
    .row { display: flex; gap: 12px; align-items: center; margin: 14px 20px; padding: 12px; background: #fff; border-radius: 12px; }
    .row div { flex: 1 } p { margin: 4px 0 0; color: #777; font-size: 12px }
    i { width: 48px; height: 48px; border-radius: 8px; background: #e6c9a0 }
    button { margin: ${isNew ? "28px" : "8px"} 20px; padding: 14px 28px; border: 0; border-radius: 24px; background: #222; color: #fff; font-size: 16px }
  </style><header>Corner bakery</header>${rows.join("")}<button>Pay €16.00</button>`;
}

async function savePicture(
  browser: Browser,
  file: string,
  isNew: boolean,
  viewport: { width: number; height: number },
) {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 2 });
  await page.setContent(shopPage(isNew));
  await page.screenshot({ path: file });
  await page.close();
}

async function openReply(page: Page, browser: Browser) {
  const agent = await seedMockAgentWorkspace({
    repoPrefix: "before-after-",
    title: "Before and after",
    featureValues: {
      mockAssistantResponse: [
        "The pay button has more room, and the header is green.",
        "",
        "![Before: phone](old.png)",
        "",
        // A line of its own kind splits the reply into two parts; the pair is still one.
        '✅ Q7: answered, you said "green"',
        "",
        "![After: phone](new.png)",
        "",
        "![Before: other sizes](old.png)",
        "",
        "![After: other sizes](wide.png)",
        "",
        "![The plan](plan.png)",
      ].join("\n"),
    },
  });
  const file = (name: string) => path.join(agent.cwd, name);
  await savePicture(browser, file("old.png"), false, PHONE);
  await savePicture(browser, file("new.png"), true, PHONE);
  await savePicture(browser, file("wide.png"), true, { width: 900, height: 560 });
  await savePicture(browser, file("plan.png"), true, { width: 500, height: 400 });
  await agent.client.sendAgentMessage(agent.agentId, "Show me the shop page.");
  await agent.client.waitForFinish(agent.agentId, 30_000);
  await openAgentRoute(page, agent);
  return agent;
}

const LOOKS = [
  { name: "phone-15-dark", phone: true, theme: "dark", ui: 15, content: 16 },
  { name: "phone-18-light", phone: true, theme: "light", ui: 18, content: 18 },
  { name: "wide-dark", phone: false, theme: "dark", ui: 14, content: 15 },
  { name: "wide-light", phone: false, theme: "light", ui: 14, content: 15 },
] as const;

for (const look of LOOKS) {
  test.describe(look.name, () => {
    test.describe.configure({ timeout: 180_000 });
    test.use({
      viewport: look.phone ? PHONE : DESKTOP,
      isMobile: look.phone,
      hasTouch: look.phone,
    });

    test("a picture opens big, and Compare is there only for a real pair", async ({
      page,
      browser,
    }) => {
      const press = look.phone ? "tap" : "click";
      await page.addInitScript(
        (value) => localStorage.setItem("@paseo:app-settings", JSON.stringify(value)),
        { theme: look.theme, uiBaseFontSize: look.ui, contentFontSize: look.content },
      );
      const agent = await openReply(page, browser);
      const shot = async (name: string) => {
        // The big view fades in.
        await page.waitForTimeout(500);
        await page.screenshot({ path: test.info().outputPath(`${look.name}-${name}.png`) });
      };
      const open = async (alt: string) => {
        const picture = page.getByRole("button", { name: alt, exact: true }).first();
        await expect(picture).toBeVisible({ timeout: 60_000 });
        await picture.scrollIntoViewIfNeeded();
        await picture[press]();
        await expect(page.getByTestId("attachment-lightbox-image")).toBeVisible();
      };
      const compareButton = page.getByTestId("attachment-lightbox-compare");
      const comparison = page.getByTestId("markup-before-after");
      const width = async (id: string) => (await page.getByTestId(id).boundingBox())!.width;
      const pictureOf = (side: "before" | "after") =>
        page.getByTestId(`markup-compare-${side}`).locator("img");
      try {
        await open("The plan");
        await page.waitForTimeout(1000);
        await expect(compareButton).toHaveCount(0);
        await page.getByTestId("attachment-lightbox-close")[press]();

        await open("After: phone");
        await expect(compareButton).toBeVisible();
        await expect(comparison).toHaveCount(0);
        await expect(page.getByTestId("zoomable-viewport-toolbar")).toHaveCount(look.phone ? 0 : 1);
        await shot("1-big-view");
        await compareButton[press]();
        await expect(comparison).toBeVisible();
        await expect(page.getByTestId("markup-compare-both")).toHaveCount(look.phone ? 0 : 1);
        await shot("2-slide");

        // Zoomed in, the handle still moves the split.
        await expect(comparison.getByTestId("zoomable-viewport-toolbar")).toHaveCount(
          look.phone ? 0 : 1,
        );
        const whole = (await pictureOf("after").boundingBox())!;
        await page.mouse.move(whole.x + whole.width * 0.4, whole.y + whole.height * 0.6);
        for (let notch = 0; notch < 3; notch += 1) await page.mouse.wheel(0, -100);
        await expect
          .poll(async () => (await pictureOf("after").boundingBox())!.width)
          .toBeGreaterThan(whole.width * 1.3);
        const before = await pictureOf("before").boundingBox();
        expect(before).toEqual(await pictureOf("after").boundingBox());
        const start = await width("markup-compare-before");
        const knob = (await page.getByTestId("markup-compare-handle").boundingBox())!;
        await page.mouse.move(knob.x + knob.width / 2, knob.y + knob.height / 2);
        await page.mouse.down();
        await page.mouse.move(knob.x + knob.width / 2 - 70, knob.y + knob.height / 2, { steps: 6 });
        await page.mouse.up();
        await expect
          .poll(async () => Math.round(start - (await width("markup-compare-before"))))
          .toBe(70);
        await shot("3-slide-zoomed");

        await page.getByTestId("markup-compare-flip")[press]();
        await expect(page.getByTestId("markup-compare-before")).toHaveCSS("opacity", "0");
        await shot("4-flip-after");
        await page.getByTestId("markup-compare-canvas")[press]();
        await expect(page.getByTestId("markup-compare-before")).toHaveCSS("opacity", "1");
        await expect(page.getByTestId("markup-compare-after")).toHaveCSS("opacity", "0");
        await shot("5-flip-before");
        if (!look.phone) {
          await page.keyboard.press("Space");
          await expect(page.getByTestId("markup-compare-after")).toHaveCSS("opacity", "1");
          await page.getByTestId("markup-compare-both").click();
          await shot("6-both");
        }
        await page.getByTestId("markup-before-after-close")[press]();
        await expect(page.getByTestId("attachment-lightbox-image")).toHaveCount(0);

        // It opens as a picture again. The last way he chose is kept, and two shapes have no Slide.
        await open("After: other sizes");
        await expect(comparison).toHaveCount(0);
        await compareButton[press]();
        await expect(page.getByTestId("markup-compare-slide")).toHaveCount(0);
        await page.getByTestId("markup-compare-both")[press]();
        await shot("7-other-shapes-both");
        await page.getByTestId("markup-compare-flip")[press]();
        await shot("8-other-shapes-flip");
        await page.keyboard.press("Escape");
        await expect(comparison).toHaveCount(0);
      } finally {
        await agent.cleanup();
      }
    });
  });
}
