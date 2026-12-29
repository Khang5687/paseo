import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { getOrInstallDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import { addConnectedHostAndReload } from "../support/helpers/hosts";
import { startIsolatedHostDaemon } from "../support/helpers/isolated-host-daemon";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";

// "Tell the agent when it ends", the switch on the Run box (docs/run-tells.md).

const PHONE = { width: 360, height: 792 };
const DESKTOP = { width: 1440, height: 900 };

async function openChat(page: Page, reply: string[]) {
  const agent = await seedMockAgentWorkspace({
    repoPrefix: "run-tells-",
    title: "Run tells",
    initialPrompt: "Show the commands.",
    featureValues: { mockAssistantResponses: [reply.join("\n"), "I saw it end.", "Noted."] },
  });
  await agent.client.waitForFinish(agent.agentId, 30_000);
  await openAgentRoute(page, agent);
  return agent;
}

async function setLook(
  page: Page,
  look: { theme: "light" | "dark"; uiBaseFontSize?: number; contentFontSize?: number },
) {
  await page.addInitScript(
    (value) => localStorage.setItem("@paseo:app-settings", JSON.stringify(value)),
    look,
  );
}

/** A bright photo-like picture behind the whole app. */
async function addBrightPicture(page: Page) {
  await page.goto("/settings");
  const sidebar = page.getByTestId("settings-sidebar");
  await expect(sidebar).toBeVisible({ timeout: 60_000 });
  await sidebar.getByRole("button", { name: "Appearance", exact: true }).click();
  const dataUrl = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 720;
    canvas.height = 1584;
    const context = canvas.getContext("2d")!;
    const sky = context.createLinearGradient(0, 0, 720, 1584);
    for (const [at, color] of ["#fff3b0", "#ffd166", "#ff9fb2", "#9be7ff", "#ffffff"].entries())
      sky.addColorStop(at / 4, color);
    context.fillStyle = sky;
    context.fillRect(0, 0, 720, 1584);
    return canvas.toDataURL("image/png");
  });
  const chooser = page.waitForEvent("filechooser", { timeout: 10_000 });
  await page.getByTestId("settings-background-add").click();
  await (
    await chooser
  ).setFiles({
    name: "bright.png",
    mimeType: "image/png",
    buffer: Buffer.from(dataUrl.split(",")[1], "base64"),
  });
  await expect(page.getByTestId("settings-background-undo")).toBeVisible({ timeout: 15_000 });
}

const LOOKS = [
  { name: "phone-15-light", phone: true, theme: "light", ui: 15, content: 16 },
  { name: "phone-18-dark", phone: true, theme: "dark", ui: 18, content: 18 },
  { name: "phone-picture-light", phone: true, theme: "light", ui: 15, content: 16, picture: true },
  { name: "phone-picture-dark", phone: true, theme: "dark", ui: 15, content: 16, picture: true },
  { name: "mac-light", phone: false, theme: "light" },
  { name: "mac-dark", phone: false, theme: "dark" },
] as const;

for (const look of LOOKS) {
  test.describe(look.name, () => {
    test.describe.configure({ timeout: 180_000 });
    test.use({
      viewport: look.phone ? PHONE : DESKTOP,
      isMobile: look.phone,
      hasTouch: look.phone,
    });

    test("the marked block tells the agent once, and the chat shows it closed to one line", async ({
      page,
    }) => {
      const press = look.phone ? "tap" : "click";
      await setLook(page, {
        theme: look.theme,
        ...("ui" in look ? { uiBaseFontSize: look.ui, contentFontSize: look.content } : {}),
      });
      if ("picture" in look) await addBrightPicture(page);
      const command = "sleep 6; seq 1 50; exit_code() { return 3; }; exit_code";
      const agent = await openChat(page, [
        "This takes a while. I look at the result as soon as it ends.",
        "",
        "C6: builds the shop page",
        "```bash tell=agent",
        command,
        "```",
      ]);
      const shot = async (name: string) => {
        await page.screenshot({ path: test.info().outputPath(`${look.name}-${name}.png`) });
      };
      try {
        if (!look.phone) await page.getByText(command, { exact: true }).first().hover();
        await page.getByTestId("code-block-run").first()[press]();
        const card = page.getByTestId("code-run-card");
        const toggle = card.getByTestId("code-run-tell");
        await expect(toggle).toHaveAttribute("aria-checked", "true");
        await expect(toggle).toHaveText("Tell the agent when it ends");
        const box = await toggle.boundingBox();
        if (look.phone) expect(box!.height).toBeGreaterThanOrEqual(44);
        await card.scrollIntoViewIfNeeded();
        await shot("1-before");

        await card.getByTestId("code-run-confirm")[press]();
        await expect(card.getByText(/^Running/)).toBeVisible({ timeout: 20_000 });
        await expect(toggle).toHaveAttribute("aria-checked", "true");
        await shot("2-running");

        const notice = page
          .getByTestId("tool-call-badge")
          .filter({ hasText: "C6 failed (exit 3)" });
        await expect(notice).toBeVisible({ timeout: 40_000 });
        await expect(page.getByText("I saw it end.")).toBeVisible({ timeout: 30_000 });
        await expect(card.getByText(/The agent was told/)).toBeVisible();
        await expect(toggle).toHaveCount(0);
        await expect(page.getByText("Command output, sent by Paseo")).toHaveCount(0);
        await shot("3-ended");
        await card
          .getByText(/^Failed/)
          .evaluate((node) => node.scrollIntoView({ block: "center" }));
        await shot("3b-told");

        await notice[press]();
        const text = page.getByTestId("command-end");
        await expect(text).toContainText("C6 failed with exit code 3 after");
        await expect(text).toContainText("Last 40 lines");
        await expect(text).not.toContainText("```");
        if (look.phone)
          await expect(page.getByTestId("tool-call-sheet-state")).toHaveText(
            /^Failed, exit 3, \d+s$/,
          );
        // A phone opens it in a sheet that slides up.
        let top = -1;
        await expect
          .poll(async () => {
            const last = top;
            top = (await text.boundingBox())!.y;
            return top === last;
          })
          .toBe(true);
        await shot("4-notice-open");
        await expect(text.getByTestId("code-run-copy-output")).toBeVisible();
        await expect(notice).toHaveCount(1);
      } finally {
        await agent.cleanup();
      }
    });
  });
}

test.describe("the switch", () => {
  test.describe.configure({ timeout: 180_000 });
  test.use({ viewport: PHONE, isMobile: true, hasTouch: true });

  test("starts off without the mark, keeps his flip after a reload, and off sends nothing", async ({
    page,
  }) => {
    const agent = await openChat(page, ["```bash", "sleep 5; echo done-now", "```"]);
    try {
      const card = page.getByTestId("code-run-card");
      const toggle = card.getByTestId("code-run-tell");
      await page.getByTestId("code-block-run").first().tap();
      await expect(toggle).toHaveAttribute("aria-checked", "false");
      await toggle.tap();
      await expect(toggle).toHaveAttribute("aria-checked", "true");
      await expect
        .poll(
          async () =>
            (await agent.client.fetchAgent({ agentId: agent.agentId }))?.agent.runTells?.[0]?.tell,
        )
        .toBe(true);

      await page.reload();
      await page.getByTestId("code-block-run").first().tap();
      await expect(toggle).toHaveAttribute("aria-checked", "true", { timeout: 30_000 });

      await card.getByTestId("code-run-confirm").tap();
      await expect(card.getByText(/^Running/)).toBeVisible({ timeout: 20_000 });
      await toggle.tap();
      await expect(toggle).toHaveAttribute("aria-checked", "false");
      await expect(card.getByText(/Done · exit 0/)).toBeVisible({ timeout: 20_000 });
      await expect(card.getByText(/The agent was told/)).toHaveCount(0);
      await page.waitForTimeout(2_000);
      await expect(page.getByTestId("tool-call-badge")).toHaveCount(0);
      await expect(page.getByText("I saw it end.")).toHaveCount(0);
    } finally {
      await agent.cleanup();
    }
  });

  test("a host without the feature shows no switch, and Run works", async ({ page }) => {
    const gate = await getOrInstallDaemonWebSocketGate(page);
    gate.setServerMessageTransformer((message) => {
      const payload = message.payload as
        | { status?: unknown; features?: Record<string, unknown> }
        | undefined;
      if (message.type !== "status" || payload?.status !== "server_info" || !payload.features)
        return false;
      delete payload.features.runTells;
      return true;
    });
    const agent = await openChat(page, ["```bash tell=agent", "echo old-host", "```"]);
    try {
      const card = page.getByTestId("code-run-card");
      await page.getByTestId("code-block-run").first().tap();
      await expect(card.getByTestId("code-run-confirm")).toBeVisible();
      await expect(card.getByTestId("code-run-tell")).toHaveCount(0);
      await card.getByTestId("code-run-confirm").tap();
      await expect(card.getByText(/Done · exit 0/)).toBeVisible({ timeout: 20_000 });
      await page.waitForTimeout(1_000);
      await expect(page.getByTestId("tool-call-badge")).toHaveCount(0);
    } finally {
      await agent.cleanup();
    }
  });

  test("says why when the chat's host cannot reach the run's host", async ({ page }) => {
    const host = await startIsolatedHostDaemon(
      `srv_run_${randomUUID().replaceAll("-", "").slice(0, 12)}`,
    );
    const agent = await openChat(page, [
      `\`\`\`bash tell=agent host=${host.serverId} cwd=/tmp`,
      "echo far",
      "```",
    ]);
    try {
      await addConnectedHostAndReload(page, {
        serverId: host.serverId,
        label: "Second box",
        port: host.port,
      });
      const card = page.getByTestId("code-run-card");
      await page.getByTestId("code-block-run").first().tap();
      await expect(card.getByTestId("code-run-tell-blocked")).toContainText(
        /The agent can’t be told: .* does not reach Second box\./,
        { timeout: 30_000 },
      );
      await expect(card.getByTestId("code-run-tell")).toHaveCount(0);
      await page.screenshot({ path: test.info().outputPath("blocked.png") });
      await card.getByTestId("code-run-confirm").tap();
      await expect(card.getByText(/Done · exit 0/)).toBeVisible({ timeout: 30_000 });
    } finally {
      await agent.cleanup();
      await host.close();
    }
  });
});
