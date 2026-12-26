// Lab only. Pictures of what stood solid over a background picture.
import { mkdirSync } from "node:fs";
import { test } from "../support/fixtures";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";
import { createWorkspaceTabs } from "../support/helpers/workspace-tabs-wheel-scroll";
import { waitForSidebarHydration } from "../support/helpers/workspace-ui";

const OUT = "/tmp/pictures";
const QUESTIONS = [1, 2, 3]
  .map((n) => `❓ **Q${n}** - **Question ${n}**: which way?\n\n➡️ My pick: I take the first way.\n\n---`)
  .concat(["C1: shows the build", "```bash\necho state\n```", "C2: cleans up", "```bash\necho clean\n```"])
  .join("\n\n");

for (const theme of ["dark", "light"] as const)
  for (const skin of ["bright", "dark", "off"]) {
    test(`${theme} ${skin}`, async ({ page }) => {
      test.setTimeout(300_000);
      mkdirSync(OUT, { recursive: true });
      const shot = async (name: string) => {
        await page.waitForTimeout(1500);
        await page.screenshot({ path: `${OUT}/${name}-${theme}-${skin}.png`, scale: "device" });
      };
      const ask = await seedMockAgentWorkspace({
        repoPrefix: "pictures-ask-",
        title: "Asks you",
        initialPrompt: "Plan it.",
        featureValues: { mockAssistantResponses: [QUESTIONS] },
      });
      await ask.client.waitForFinish(ask.agentId, 30_000);
      const work = await seedMockAgentWorkspace({
        repoPrefix: "pictures-work-",
        title: "Works",
        initialPrompt: "keep streaming for the test",
        model: "thirty-minute-stream",
      });
      const done = await seedMockAgentWorkspace({
        repoPrefix: "pictures-done-",
        title: "Done",
        initialPrompt: "Hello.",
        featureValues: { mockAssistantResponses: ["Hi."] },
      });
      try {
        await page.addInitScript((value) => localStorage.setItem("lab-skin", value), skin);
        await page.emulateMedia({ colorScheme: theme });
        await page.setViewportSize({ width: 1280, height: 800 });
        await openAgentRoute(page, ask);
        await waitForSidebarHydration(page);
        await shot("mac-chat");
        await openAgentRoute(page, work);
        await shot("mac-working");
        // The first moment of a page: what covers the chat until its words are there.
        await page.reload({ waitUntil: "commit" });
        for (let at = 0; at < 8; at += 1) {
          await page.waitForTimeout(250);
          await page.screenshot({ path: `${OUT}/mac-open${at}-${theme}-${skin}.png` });
        }
        await createWorkspaceTabs(page, 24);
        await shot("mac-tabs-end");
        await page.getByTestId("workspace-tabs-scroll").evaluate((strip) => (strip.scrollLeft = 300));
        await shot("mac-tabs-middle");
        await page.goto("/needs-you");
        await shot("mac-needs-you");
        await page.setViewportSize({ width: 390, height: 844 });
        await shot("phone-needs-you");
        await openAgentRoute(page, ask);
        await shot("phone-chat");
      } finally {
        for (const seeded of [ask, work, done]) await seeded.cleanup().catch(() => undefined);
      }
    });
  }
