import { expect, test } from "../support/fixtures";
import {
  COMPOSER_TEST_IMAGE_BASE64,
  attachImageFromMenu,
  expectComposerDraftSelection,
  expectComposerText,
  fillComposerDraft,
  visibleComposerLocator,
} from "../support/helpers/composer";
import { openAgentChat } from "../support/helpers/mock-agent";
import { seedWorkspace } from "../support/helpers/seed-client";
import { openSheetAsTab } from "../support/helpers/sheet";
import { seedParentWithSubagent } from "../support/helpers/subagents";

const HELD = "Send me the list first.";
const MISPLACED = "Try it again with the lid closed";

test("a message typed to a subagent by mistake moves to its parent, and back with Undo", async ({
  page,
}) => {
  const workspace = await seedWorkspace({ repoPrefix: "subagent-recipient-" });
  try {
    const { parent, child, workspaceId } = await seedParentWithSubagent(workspace, {
      parentTitle: "Bible Instead: manager",
      childTitle: "battery on the Mac",
    });
    const line = page.getByTestId("subagent-recipient").filter({ visible: true });
    const pictures = page.getByTestId("composer-image-attachment-pill").filter({ visible: true });

    await openAgentChat(page, { workspaceId, agentId: parent.id });
    await expect(visibleComposerLocator(page)).toBeEditable();
    await expect(line).toHaveCount(0);
    await fillComposerDraft(page, HELD);

    await openAgentChat(page, { workspaceId, agentId: child.id });
    await expect(line).toContainText("To subagent: battery on the Mac");
    await fillComposerDraft(page, MISPLACED);
    await attachImageFromMenu(page, {
      name: "lid.png",
      mimeType: "image/png",
      buffer: Buffer.from(COMPOSER_TEST_IMAGE_BASE64, "base64"),
    });
    await expect(pictures).toHaveCount(1);
    const text = await visibleComposerLocator(page).innerText();
    expect(text).toContain(MISPLACED);
    await page
      .getByRole("button", { name: "To Bible Instead: manager instead", exact: true })
      .click();

    await expect(page.getByTestId(`workspace-tab-agent_${parent.id}`)).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(line).toHaveCount(0);
    await expect(visibleComposerLocator(page)).toContainText(MISPLACED);
    await expect(visibleComposerLocator(page)).toContainText(HELD);
    await expect(pictures).toHaveCount(1);
    await expect(visibleComposerLocator(page)).toBeFocused();

    await page.getByTestId("move-to-parent-undo").click();
    await expect(line).toContainText("To subagent: battery on the Mac");
    await expect(visibleComposerLocator(page)).toContainText(MISPLACED);
    await expect(pictures).toHaveCount(1);

    await page.getByTestId(`workspace-tab-agent_${parent.id}`).click();
    await expectComposerText(page, HELD);
    await expect(pictures).toHaveCount(0);
  } finally {
    await workspace.cleanup();
  }
});

test("on a phone, a tap moves it with the cursor behind the last word", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 792 });
  const workspace = await seedWorkspace({ repoPrefix: "subagent-recipient-phone-" });
  try {
    const { child, workspaceId } = await seedParentWithSubagent(workspace, {
      parentTitle: "Bible Instead: manager",
      childTitle: "battery on the Mac",
    });
    await openAgentChat(page, { workspaceId, agentId: child.id });
    // A phone looks at a subagent in a sheet, which has no message box; its tab has one.
    await openSheetAsTab(page, "battery on the Mac");
    await fillComposerDraft(page, MISPLACED);
    await page.getByTestId("subagent-recipient-move").click();
    await expect(page.getByTestId("subagent-recipient").filter({ visible: true })).toHaveCount(0);
    await expectComposerText(page, MISPLACED);
    await expectComposerDraftSelection(page, MISPLACED.length, MISPLACED.length);
  } finally {
    await workspace.cleanup();
  }
});
