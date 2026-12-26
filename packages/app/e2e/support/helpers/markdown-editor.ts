import type { Locator, Page } from "@playwright/test";

/** The editable Markdown Preview of the visible file panel. */
export function markdownEditor(page: Page): Locator {
  return page.getByTestId("markdown-live-editor").filter({ visible: true });
}

/** A link drawn in the editor, found by its text. */
export function markdownEditorLink(page: Page, name: string): Locator {
  const exact = new RegExp(`^${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`);
  return markdownEditor(page).locator(".om-link").filter({ hasText: exact });
}

/**
 * Follows a link the way a desktop reader does: a plain click only places the cursor. The line
 * holding the cursor shows its raw Markdown, so the cursor moves to the last line first.
 */
export async function followMarkdownEditorLink(page: Page, name: string): Promise<void> {
  await markdownEditor(page).locator(".cm-line").last().click();
  await markdownEditorLink(page, name).click({ modifiers: ["ControlOrMeta"] });
}
