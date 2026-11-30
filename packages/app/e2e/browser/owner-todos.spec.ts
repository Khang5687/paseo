import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";

// Your to-dos (owner decisions Q277, Q278): the owner's own items from the `Left to do` section of
// every chat show on Needs you under the questions, with Run for the commands they name and Done.
// Done ticks one off on every device and tells the chat "done: <item>". To-dos never add to the
// purple count. See docs/owner-todos.md.

const TODO_REPLY = [
  "The demo page is ready.",
  "",
  "C1: prints a hello line",
  "```bash",
  "echo hello-from-todos",
  "```",
  "",
  "Done: no, because two steps are yours.",
  "",
  "Left to do:",
  "- **You:** answer Q277 from the demo page;",
  "- **You, from before:**",
  "  - run C1 (prints a hello line);",
  "  - install the phone app by hand once;",
  "- **Me:** start the build.",
].join("\n");

// Replies without a `Left to do` section leave the list as it was.
const ACK_REPLY = "Noted.";

async function seedTodoChat(prefix: string) {
  // A second project, because the project strip (rail, chips, Needs you entry) shows from two up.
  const idle = await seedMockAgentWorkspace({
    repoPrefix: `idle-${prefix}`,
    title: "Idle chat",
    initialPrompt: "Hello.",
    featureValues: { mockAssistantResponses: ["Hi."] },
  });
  const workspace = await seedMockAgentWorkspace({
    repoPrefix: prefix,
    title: "Demo page",
    initialPrompt: "Build the demo page.",
    featureValues: { mockAssistantResponses: [TODO_REPLY, ACK_REPLY] },
  });
  await workspace.client.waitForFinish(workspace.agentId, 30_000);
  const cleanup = async () => {
    await workspace.cleanup();
    await idle.cleanup();
  };
  return { workspace, cleanup };
}

function todoRow(page: Page, text: string) {
  return page.getByTestId("needs-you-todos").locator('[data-testid^="needs-you-todo-t"]', {
    hasText: text,
  });
}

// Run on the item that names C1 opens the chat's Run card under the row; its Run starts it.
async function runC1(page: Page, press: "tap" | "click") {
  const section = page.getByTestId("needs-you-todos");
  await section.getByTestId(/^needs-you-todo-run-t[0-9a-f]+-C1$/)[press]();
  const card = section.getByTestId("code-run-card");
  await card.getByTestId("code-run-confirm")[press]();
  await expect(card.getByText(/Done · exit 0/)).toBeVisible({ timeout: 20_000 });
  await expect(card.getByTestId("code-run-output")).toContainText("hello-from-todos");
}

test.describe("phone width", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("to-dos list every You item, run their command, and Done tells the chat", async ({
    page,
  }) => {
    const { workspace, cleanup } = await seedTodoChat("owner-todos-phone-");
    try {
      await openAgentRoute(page, workspace);
      await expect(page.getByText("install the phone app by hand once;")).toBeVisible({
        timeout: 30_000,
      });
      await page.getByRole("button", { name: "Open menu", exact: true }).tap();
      // To-dos are not questions: nothing is counted.
      await expect(page.getByTestId("sidebar-needs-you-count")).toHaveCount(0);
      await page.getByTestId("sidebar-project-chip-needs-you").tap();

      const section = page.getByTestId("needs-you-todos");
      await expect(section).toContainText("Your to-dos · 3", { timeout: 30_000 });
      await expect(section).toContainText("answer Q277 from the demo page");
      await expect(section).toContainText("run C1 (prints a hello line)");
      await expect(section).toContainText("install the phone app by hand once");
      await expect(section).not.toContainText("start the build");
      await expect(page.getByTestId("needs-you-empty")).toHaveCount(0);
      // The menu slides away after the tap; a trial tap waits until nothing covers the rows.
      await section
        .getByTestId(/^needs-you-todo-done-/)
        .first()
        .tap({ trial: true });
      await page.screenshot({ path: test.info().outputPath("owner-todos-phone.png") });

      await runC1(page, "tap");
      await page.screenshot({ path: test.info().outputPath("owner-todos-ran-phone.png") });

      await todoRow(page, "install the phone app by hand once")
        .getByTestId(/^needs-you-todo-done-/)
        .tap();
      await expect(page.getByText("Done on all your devices · chat told")).toBeVisible();
      await expect(section).toContainText("Your to-dos · 2", { timeout: 30_000 });
      await expect(section).not.toContainText("install the phone app by hand once");
      await page.screenshot({ path: test.info().outputPath("owner-todos-done-phone.png") });

      // The chat got the line, and its next reply (no `Left to do`) did not bring the item back.
      await workspace.client.waitForFinish(workspace.agentId, 30_000);
      await section.getByText("answer Q277 from the demo page").tap();
      await expect(
        page.getByText("done: install the phone app by hand once", { exact: true }),
      ).toBeVisible({ timeout: 30_000 });
      await page.screenshot({ path: test.info().outputPath("owner-todos-chat-phone.png") });
    } finally {
      await cleanup();
    }
  });
});

test("desktop lists to-dos under the questions and Done removes the row", async ({ page }) => {
  const { workspace, cleanup } = await seedTodoChat("owner-todos-desktop-");
  try {
    await openAgentRoute(page, workspace);
    const rail = page.getByTestId("sidebar-project-rail-needs-you");
    await expect(rail).toBeVisible({ timeout: 30_000 });
    await expect(rail.getByTestId("sidebar-needs-you-count")).toHaveCount(0);
    await rail.click();

    const section = page.getByTestId("needs-you-todos");
    await expect(section).toContainText("Your to-dos · 3", { timeout: 30_000 });
    await page.screenshot({ path: test.info().outputPath("owner-todos-desktop.png") });

    await runC1(page, "click");
    await page.screenshot({ path: test.info().outputPath("owner-todos-ran-desktop.png") });

    await todoRow(page, "answer Q277 from the demo page")
      .getByTestId(/^needs-you-todo-done-/)
      .click();
    await expect(section).toContainText("Your to-dos · 2", { timeout: 30_000 });
    await expect(section).not.toContainText("answer Q277 from the demo page");
    await page.screenshot({ path: test.info().outputPath("owner-todos-done-desktop.png") });
  } finally {
    await cleanup();
  }
});
