import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { focusChat, openBoard } from "../support/helpers/control-board";
import { seedAsking, seedFinished, seedPermission } from "../support/helpers/control-board-chats";
import type { MockAgentWorkspace } from "../support/helpers/mock-agent";

const BODY = ["which one opens the last chat?", "", "## Part 1", "", "- **A.** Straight to `the last chat`, see [the notes](https://example.com/notes).", "- [x] done", "- [ ] open", "", "| way | taps |", "| --- | --- |", "| A | 1 |", "| B | 2 |", "", "> A quote he can copy.", "", "```ts", "const back = \"home\"; // a note", "```", "", "```sh", "npm run check", "```"].join("\n");
const PICK = "**A**, straight to the `last chat`, see [the notes](https://example.com/notes).";

function scan(page: Page, testId: string) {
  return page.evaluate((id) => {
    const canvas = document.createElement("canvas"); canvas.width = canvas.height = 1;
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!;
    const rgba = (c: string) => { ctx.clearRect(0,0,1,1); ctx.fillStyle = "#000"; ctx.fillStyle = c; ctx.fillRect(0,0,1,1); const d = ctx.getImageData(0,0,1,1).data; return [d[0], d[1], d[2], d[3] / 255]; };
    const over = (t: number[], b: number[]) => [0,1,2].map((i) => t[i] * t[3] + b[i] * (1 - t[3])).concat(1);
    const lum = (c: number[]) => { const [r,g,b] = c.slice(0,3).map((v) => { const s = v / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; }); return 0.2126*r + 0.7152*g + 0.0722*b; };
    const out: unknown[] = [];
    for (const root of document.querySelectorAll(`[data-testid="${id}"]`)) for (const el of [root, ...root.querySelectorAll("*")]) {
      const own = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent!.trim()).join(" ").trim();
      const value = el instanceof HTMLTextAreaElement ? el.value || "(placeholder)" : "";
      if (!(own || value) || !el.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || el.tagName === "STYLE") continue;
      const chain: Element[] = []; for (let at: Element | null = el; at; at = at.parentElement) chain.push(at);
      let back = [0,0,0,1];
      for (const at of chain.reverse()) back = over(rgba(getComputedStyle(at).backgroundColor), back);
      const ink = over(rgba(getComputedStyle(el).color), back);
      const [a, b] = [lum(ink), lum(back)].sort((x, y) => y - x);
      out.push([Math.round(((a + 0.05) / (b + 0.05)) * 10) / 10, own || value, getComputedStyle(el).color, back.slice(0,3).map(Math.round).join(",")]);
    }
    return out;
  }, testId);
}
const say = async (page: Page, name: string, testId: string) => {
  const rows = (await scan(page, testId)) as [number, string, string, string][];
  console.log("SCAN", name, testId, "rows", rows.length, "bad", JSON.stringify(rows.filter((r) => r[0] < 4.5)), "min", Math.min(...rows.map((r) => r[0])));
  if (name.includes("first")) console.log("ALL", JSON.stringify(rows));
  await page.screenshot({ path: test.info().outputPath(`${name}-${testId}.png`) });
};

for (const theme of ["light", "dark"]) for (const [size, viewport] of [["phone", { width: 390, height: 844 }], ["ipad", { width: 1180, height: 820 }]] as const) {
  test(`probe ${theme} ${size}`, async ({ page }) => {
    test.setTimeout(300_000);
    await page.setViewportSize(viewport);
    await page.addInitScript((theme) => localStorage.setItem("@paseo:app-settings", JSON.stringify({ theme })), theme);
    const made: MockAgentWorkspace[] = [];
    try {
      const ask = await seedAsking("p-ask-", "Rich ask", [{ label: "Q1", title: "Which way", body: BODY, pick: PICK }, { label: "Q2", title: "Plain", body: "just words here", pick: "the first" }]); made.push(ask);
      const perm = await seedPermission("p-perm-"); made.push(perm);
      const cmd = await seedPermission("p-cmd-", "Emit a synthetic permission for a long command."); made.push(cmd);
      const plan = await seedPermission("p-plan-", "Emit a synthetic plan approval."); made.push(plan);
      const box = await seedPermission("p-box-", "Emit synthetic questions: two free-write questions."); made.push(box);
      const done = await seedFinished("p-done-", "Done chat", `Done: yes\n\n${BODY}`); made.push(done);
      if (size === "phone") { const { openAgentRoute } = await import("../support/helpers/mock-agent"); await openAgentRoute(page, ask); await expect(page.getByTestId("user-message").first()).toBeVisible({ timeout: 30_000 }); await page.goto("/board"); } else await openBoard(page, ask);
      const n = (s: string) => `${theme}-${size}-${s}`;
      const Q = "board-question-Q1";
      await focusChat(page, ask, false);
      await expect(page.getByTestId(Q)).toBeVisible();
      await page.waitForTimeout(1500);
      await say(page, n("first"), Q);
      for (const words of ["const back", "npm run check", "A quote he can", "the notes"]) { await page.getByTestId(Q).getByText(words).first().hover().catch(() => {}); await page.waitForTimeout(700); }
      await say(page, n("hovered"), Q);
      await page.getByTestId(`${Q}-text`).click(); await page.getByTestId(`${Q}-text`).fill("half a word"); await page.waitForTimeout(500);
      await say(page, n("typing"), Q);
      await page.getByTestId(`${Q}-text`).fill(""); await page.waitForTimeout(300);
      for (const [name, chat] of [["perm", perm], ["cmd", cmd], ["plan", plan], ["box", box]] as const) {
        await focusChat(page, chat, false); await page.waitForTimeout(1200);
        await say(page, n(`${name}-first`), `board-chat-${chat.workspaceId}`.replace("board-chat", "board-chat"));
        const big = page.getByTestId(`board-chat-${chat.workspaceId}`);
        for (const b of await big.getByRole("button").all()) { await b.hover({ timeout: 500 }).catch(() => {}); }
        const t = big.locator("textarea, input").first(); if (await t.count()) { await t.click({ timeout: 1000 }).catch(() => {}); await page.keyboard.type("half"); }
        await page.waitForTimeout(400);
        await say(page, n(`${name}-after`), `board-chat-${chat.workspaceId}`);
      }
      await focusChat(page, ask, false); await page.waitForTimeout(800);
      await say(page, n("back"), Q);
      // The app opened straight on the board: the Markdown parser is not loaded yet.
      await page.reload(); await expect(page.getByTestId("board-screen")).toBeVisible({ timeout: 30_000 });
      await focusChat(page, ask, false); await page.waitForTimeout(2500);
      await say(page, n("cold-first"), Q);
      // An iPad turned or a Mac's day turning to night.
      await page.getByTestId("board-count-ready").first().click().catch(() => {}); await page.waitForTimeout(1000);
      await say(page, n("ready-first"), "board-screen");
      const reply = page.getByTestId(`board-ready-reply-text-${done.workspaceId}`); if (await reply.count()) { await reply.fill("half"); await page.waitForTimeout(300); await say(page, n("ready-typing"), "board-screen"); }
    } finally { for (const chat of made) await chat.cleanup(); }
  });
}
