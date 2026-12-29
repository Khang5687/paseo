import { expect } from "@playwright/test";
import { expectComposerText } from "./support/composer.mjs";

const prompt = "Reply with COMPACT_OK only.";

export async function runCompactComposerRegression(page) {
  const composer = page
    .getByRole("textbox", { name: "Message agent..." })
    .filter({ visible: true });
  // Workspaces visited before stay mounted behind this one, each with its own header.
  await expect(
    page.getByTestId("workspace-header-menu-trigger").filter({ visible: true }),
  ).toBeVisible();

  await composer.fill(prompt);
  await composer.press("Shift+Enter");
  await expectComposerText(composer, `${prompt}\n`);

  await composer.press("Enter");
  await expectComposerText(composer, "");
  await expect(
    page.getByTestId("user-message").filter({ hasText: prompt, visible: true }),
  ).toBeVisible();
}
