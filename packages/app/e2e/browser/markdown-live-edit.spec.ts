import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test, type Page } from "../support/fixtures";
import {
  expectFileTabOpen,
  openFileExplorer,
  openFileFromExplorer,
} from "../support/helpers/file-explorer";
import { markdownEditor } from "../support/helpers/markdown-editor";

// CRLF and the double space prove the save keeps every byte nobody edited.
const NOTES = [
  "# Plan",
  "",
  "Ship  it.",
  "",
  "| Task | Done |",
  "| --- | :-: |",
  "| Ship | [ ] |",
  "",
  "end",
  "",
].join("\r\n");

async function openNotes(
  page: Page,
  withWorkspace: (options?: {
    prefix?: string;
  }) => Promise<{ repoPath: string; navigateTo(): Promise<void> }>,
): Promise<string> {
  const workspace = await withWorkspace({ prefix: "markdown-live-edit-" });
  const notesPath = path.join(workspace.repoPath, "notes.md");
  await writeFile(notesPath, NOTES);
  await workspace.navigateTo();
  await openFileExplorer(page);
  await openFileFromExplorer(page, "notes.md");
  await expectFileTabOpen(page, "notes.md");
  await expect(markdownEditor(page)).toContainText("Ship  it.");
  return notesPath;
}

async function expectSaved(page: Page, notesPath: string, content: string): Promise<void> {
  await expect.poll(() => readFile(notesPath, "utf8"), { timeout: 15_000 }).toBe(content);
  await expect(page.getByTestId("workspace-tab-modified-file_notes.md")).not.toBeVisible();
}

test("edits a Markdown file in its Preview and saves only the changed bytes", async ({
  page,
  withWorkspace,
}) => {
  test.setTimeout(90_000);
  const notesPath = await openNotes(page, withWorkspace);
  const editor = markdownEditor(page);

  await editor.locator(".cm-line", { hasText: "end" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" here");
  let expected = NOTES.replace("\r\nend\r\n", "\r\nend here\r\n");
  await expectSaved(page, notesPath, expected);

  // A tick in a table cell changes one character.
  await editor.locator('td .pmd-cell-box[data-state="unchecked"]').click();
  expected = expected.replace("| Ship | [ ] |", "| Ship | [x] |");
  await expectSaved(page, notesPath, expected);

  await page.getByTestId("markdown-editor-add-row").click();
  expected = expected.replace("| Ship | [x] |", "| Ship | [x] |\r\n|  |  |");
  await expectSaved(page, notesPath, expected);

  // The insert menu opens on a typed slash at the start of a line.
  await editor.locator(".cm-line", { hasText: "end here" }).click();
  await page.keyboard.press("End");
  await page.keyboard.press("Enter");
  await page.keyboard.type("/quo");
  await expect(page.getByTestId("markdown-editor-slash-menu")).toBeVisible();
  await page.keyboard.press("Enter");
  await page.keyboard.type("Quoted");
  expected = expected.replace("\r\nend here\r\n", "\r\nend here\r\n> Quoted\r\n");
  await expectSaved(page, notesPath, expected);

  // Source shows the same buffer.
  await page.getByTestId("file-mode-source").click();
  await expect(page.getByTestId("file-source-editor").filter({ visible: true })).toContainText(
    "> Quoted",
  );
});

// Skill files start this way. Only the app's own bundle showed the crash, so it is checked here.
test("opens and edits a Markdown file that starts with properties", async ({
  page,
  withWorkspace,
}) => {
  test.setTimeout(90_000);
  const content = "---\nname: demo\ndescription: First\n---\n\n# Demo\n\nBody text.\n";
  const workspace = await withWorkspace({ prefix: "markdown-properties-" });
  const notesPath = path.join(workspace.repoPath, "notes.md");
  await writeFile(notesPath, content);
  await workspace.navigateTo();
  await openFileExplorer(page);
  await openFileFromExplorer(page, "notes.md");
  const editor = markdownEditor(page);
  await expect(editor).toContainText("Body text.");
  await expect(editor.locator(".om-props")).toContainText("description");
  await page.screenshot({ path: test.info().outputPath("markdown-properties.png") });

  await editor.locator(".om-prop-value", { hasText: "First" }).click();
  await page.keyboard.press("End");
  await page.keyboard.type(" one");
  await expectSaved(page, notesPath, content.replace("First", "First one"));
});

test.describe("on a phone", () => {
  test.use({ hasTouch: true, isMobile: true });

  test("formats from the bar above the keyboard", async ({ page, withWorkspace }) => {
    test.setTimeout(90_000);
    const notesPath = await openNotes(page, withWorkspace);
    await page.setViewportSize({ width: 390, height: 844 });
    const editor = markdownEditor(page);
    await expect(editor).toBeVisible();

    await editor.locator(".cm-line", { hasText: "end" }).tap();
    const bar = page.getByTestId("markdown-editor-keyboard-bar");
    await expect(bar).toBeVisible();
    await page.keyboard.press("End");
    await page.keyboard.type(" ");
    await bar.getByTestId("markdown-editor-bar-bold").tap();
    await page.keyboard.type("now");
    await bar.getByTestId("markdown-editor-bar-checkbox").tap();
    await expectSaved(page, notesPath, NOTES.replace("\r\nend\r\n", "\r\n- [ ] end **now**\r\n"));
    await page.screenshot({ path: test.info().outputPath("markdown-live-edit-phone.png") });

    await bar.getByTestId("markdown-editor-bar-hide").tap();
    await expect(bar).not.toBeVisible();
  });
});
