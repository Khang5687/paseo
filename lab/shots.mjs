// shots.mjs <url> <world.json> <out>: Changes open at phone, tablet and Mac size, light and dark, as it stands after a tap.
import { mkdirSync, readFileSync } from "node:fs";
import { chromium } from "playwright";

const [url, worldFile, out] = process.argv.slice(2);
const { serverId, made: chats } = JSON.parse(readFileSync(worldFile, "utf8"));
mkdirSync(out, { recursive: true });
const chat = chats.find((one) => one.project === chats[0].project && one !== chats[3]);
const path = `/h/${serverId}/workspace/${chat.workspaceId}`;
const browser = await chromium.launch();
const sizes = {
  phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  tablet: { viewport: { width: 820, height: 1180 }, hasTouch: true, isMobile: true },
  mac: { viewport: { width: 1440, height: 900 } },
};
for (const [name, size] of Object.entries(sizes))
  for (const colorScheme of ["light", "dark"]) {
    const context = await browser.newContext({ ...size, colorScheme, deviceScaleFactor: 2 });
    const page = await context.newPage();
    try {
      for (let left = 4; ; left -= 1) {
        await page.goto(`${url}${path}`);
        const message = page.locator('[data-testid="assistant-message"]:visible').first();
        if (await message.waitFor({ timeout: 60_000 }).then(() => true, () => left === 0)) break;
      }
      await page.waitForTimeout(6000);
      await page.screenshot({ path: `${out}/${name}-${colorScheme}-chat.png` });
      const isOpen = () => page.locator('[data-testid="git-diff-scroll"]:visible').count();
      if (!(await isOpen())) {
        const toggle = page.locator('[data-testid="workspace-explorer-toggle"]:visible').first();
        await (size.hasTouch ? toggle.tap() : toggle.click());
      }
      if (size.hasTouch) {
        await page.waitForTimeout(260);
        await page.screenshot({ path: `${out}/${name}-${colorScheme}-just-open.png` });
      }
      await page.waitForTimeout(5000);
      await page.screenshot({ path: `${out}/${name}-${colorScheme}-changes.png` });
    } catch (error) {
      console.log(name, colorScheme, "FAILED", String(error).slice(0, 400));
      await page.screenshot({ path: `${out}/${name}-${colorScheme}-failed.png` }).catch(() => {});
    }
    await context.close();
  }
await browser.close();
