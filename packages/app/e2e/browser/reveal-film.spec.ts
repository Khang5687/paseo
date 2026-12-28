import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { submitMessage } from "../support/helpers/composer";
import { expect, test } from "../support/fixtures";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";

const OUT = path.resolve(process.env.FILM_OUT ?? "film");

test.use({
  headless: false,
  launchOptions: { args: ["--window-position=0,0", "--hide-scrollbars"] },
});

for (const size of [
  { name: "phone", width: 360, height: 792, text: 15 },
  { name: "phone18", width: 360, height: 792, text: 18 },
  { name: "mac", width: 1200, height: 780, text: 15 },
]) {
  test(`films a reply at ${size.name} size`, async ({ page }) => {
    test.setTimeout(180_000);
    await mkdir(OUT, { recursive: true });
    const agent = await seedMockAgentWorkspace({
      repoPrefix: "film-",
      title: "A reply",
      model: "thirty-minute-stream",
    });
    try {
      await page.setViewportSize({ width: size.width, height: size.height });
      await page.addInitScript((text) => {
        localStorage.setItem(
          "@paseo:app-settings",
          JSON.stringify({ chatDisplay: "full", theme: "dark", contentFontSize: text }),
        );
      }, size.text);
      await openAgentRoute(page, { workspaceId: agent.workspaceId, agentId: agent.agentId });
      await submitMessage(page, "Tell me about it");
      const reply = page.getByTestId("assistant-message").filter({ visible: true });
      await expect(reply.first()).toBeVisible({ timeout: 60_000 });

      const film = path.join(OUT, `${size.name}.mkv`);
      const recorder = spawn(
        "ffmpeg",
        [
          "-loglevel", "error", "-y",
          "-f", "x11grab", "-framerate", "60", "-video_size", "1440x900", "-draw_mouse", "0",
          "-i", process.env.DISPLAY ?? ":99",
          "-c:v", "libx264", "-preset", "ultrafast", "-crf", "12", film,
        ],
        { stdio: ["pipe", "inherit", "inherit"] },
      );
      const closed = new Promise((resolve) => recorder.once("close", resolve));
      await delay(1_000);
      // Where the page is on the screen, and how evenly the words came, by the page's own clock.
      const facts = await page.evaluate(async () => {
        const reveals: number[] = [];
        const observer = new MutationObserver(() => {
          const now = performance.now();
          if (now - (reveals.at(-1) ?? -100) > 4) reveals.push(Math.round(now));
        });
        observer.observe(document.body, { childList: true, characterData: true, subtree: true });
        // When each indicator shows its next step.
        const steps: Record<string, number[]> = {};
        const moving = document.getAnimations().map((animation) => (animation.effect as KeyframeEffect).target!);
        const named = moving.map((element) => element.closest("[data-testid]")?.getAttribute("data-testid") ?? "?");
        const last = new Map<Element, string>();
        let sampling = true;
        const sample = () => {
          const now = Math.round(performance.now() * 10) / 10;
          moving.forEach((element, index) => {
            const style = getComputedStyle(element);
            const shown = `${style.transform} ${style.opacity}`;
            if (last.get(element) !== shown) (steps[`${named[index]}#${index}`] ??= []).push(now);
            last.set(element, shown);
          });
          if (sampling) requestAnimationFrame(sample);
        };
        requestAnimationFrame(sample);
        await new Promise((resolve) => setTimeout(resolve, 10_000));
        sampling = false;
        observer.disconnect();
        return {
          left: window.screenX + (window.outerWidth - window.innerWidth) / 2,
          top: window.screenY + window.outerHeight - window.innerHeight,
          inner: [window.innerWidth, window.innerHeight],
          outer: [window.outerWidth, window.outerHeight],
          reveals,
          steps,
        };
      });
      recorder.stdin.write("q");
      await closed;
      await writeFile(path.join(OUT, `${size.name}.json`), JSON.stringify(facts));
      await page.screenshot({ path: path.join(OUT, `${size.name}.png`) });
    } finally {
      await agent.cleanup();
    }
  });
}
