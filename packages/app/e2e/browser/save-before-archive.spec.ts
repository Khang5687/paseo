import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test as base, type Page } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { seedMockAgentWorkspace } from "../support/helpers/mock-agent";
import { getServerId } from "../support/helpers/server-id";
import { waitForSettledPosition } from "../support/helpers/sheet-layout";
import { expectWorkspaceAbsentFromSidebar } from "../support/helpers/sidebar";
import { waitForSidebarHydration } from "../support/helpers/workspace-ui";

// Save before archive (owner decisions q298, q401, q402, Q307): archiving a workspace whose chat
// still lists open work asks to save it first. Save runs `agent-home retire check` on each chat and
// never wakes one; a chat the check cannot clear goes to a reader, and anything not saved keeps the
// workspace, marked "Not saved", where ⋯ › Archive now archives it anyway.
// See docs/save-before-archive.md.

const OPEN_REPLY = [
  "The fork build is green.",
  "",
  "Done: no, because the install is yours.",
  "",
  "Left to do:",
  "- **You:** install the Mac app (C4);",
  "- **Me:** open the upstream PR.",
].join("\n");

interface FakeAgentHome {
  dir: string;
  /** Makes `agent-home retire check <agentId>` print `line` (default: `sure`). */
  setCheck(agentId: string, line: string): Promise<void>;
  /** Every command the daemon ran, one line each. */
  calls(): Promise<string[]>;
}

// The daemon finds agent-home through PASEO_AGENT_HOME_BIN; this fake answers the checks.
const test = base.extend<object, { fakeAgentHome: FakeAgentHome }>({
  fakeAgentHome: [
    // oxlint-disable-next-line no-empty-pattern -- Playwright requires destructuring for fixture dependency discovery.
    async ({}, provide) => {
      const dir = await mkdtemp(path.join(tmpdir(), "paseo-e2e-agent-home-"));
      const bin = path.join(dir, "agent-home");
      await writeFile(
        bin,
        [
          "#!/bin/sh",
          `dir='${dir}'`,
          'echo "$*" >> "$dir/calls"',
          'if [ "$1" = retire ] && [ "$2" = check ]; then',
          '  if [ -f "$dir/check-$3" ]; then cat "$dir/check-$3"; else echo sure; fi',
          "  exit 0",
          "fi",
          'echo "unexpected: $*" >&2',
          "exit 2",
          "",
        ].join("\n"),
      );
      await chmod(bin, 0o755);
      try {
        await provide({
          dir,
          setCheck: (agentId, line) => writeFile(path.join(dir, `check-${agentId}`), `${line}\n`),
          calls: async () =>
            (await readFile(path.join(dir, "calls"), "utf8").catch(() => ""))
              .split("\n")
              .filter(Boolean),
        });
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
    { scope: "worker" },
  ],
  e2eDaemonEnvironment: [
    async ({ fakeAgentHome }, provide) => {
      await provide({ PASEO_AGENT_HOME_BIN: path.join(fakeAgentHome.dir, "agent-home") });
    },
    { scope: "worker" },
  ],
});

async function seedOpenChat(prefix: string) {
  const workspace = await seedMockAgentWorkspace({
    repoPrefix: prefix,
    title: "Fork build",
    initialPrompt: "Run the fork build.",
    featureValues: { mockAssistantResponses: [OPEN_REPLY] },
  });
  await workspace.client.waitForFinish(workspace.agentId, 30_000);
  return workspace;
}

async function openArchiveFromMenu(page: Page, workspaceId: string) {
  const key = `${getServerId()}:${workspaceId}`;
  await page.getByTestId(`sidebar-workspace-kebab-${key}`).tap();
  const item = page.getByTestId(`sidebar-workspace-menu-archive-${key}`);
  await expect(item).toBeVisible();
  return item;
}

/**
 * Taps a button of the box once its sheet has brought it on screen and stopped moving. A tap while
 * the sheet is still sliding up lands where the button no longer is.
 */
async function tapInSettledSheet(page: Page, testId: string) {
  const button = page.getByTestId(testId);
  await expect(button).toBeInViewport({ ratio: 1 });
  await waitForSettledPosition(button);
  await button.tap();
}

test.describe("phone width", () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

  test("Save, then archive archives the workspace once the check clears its chat, waking no chat", async ({
    page,
    fakeAgentHome,
  }) => {
    const workspace = await seedOpenChat("save-archive-ok-");
    try {
      await gotoAppShell(page);
      await page.getByRole("button", { name: "Open menu", exact: true }).tap();
      await waitForSidebarHydration(page);

      await (await openArchiveFromMenu(page, workspace.workspaceId)).tap();
      const box = page.getByTestId("save-before-archive");
      await expect(box).toBeVisible({ timeout: 10_000 });
      await expect(box).toContainText("Archive “main”?");
      // The sheet renders its body outside the element that carries the test id.
      await expect(page.getByText("Its last reply still lists open work:")).toBeVisible();
      await expect(page.getByText("You: install the Mac app (C4);")).toBeVisible();
      await expect(page.getByText("Me: open the upstream PR.")).toBeVisible();
      await expect(page.getByText(/without waking it, then it is archived/)).toBeVisible();
      await page.screenshot({ path: test.info().outputPath("save-before-archive-box-phone.png") });

      await tapInSettledSheet(page, "save-before-archive-save");
      await expect(page.getByText("Its last reply still lists open work:")).toHaveCount(0);
      await expectWorkspaceAbsentFromSidebar(page, workspace.workspaceId);
      expect(await fakeAgentHome.calls()).toContain(`retire check ${workspace.agentId}`);
      await page.screenshot({ path: test.info().outputPath("save-before-archive-done-phone.png") });
    } finally {
      await workspace.cleanup();
    }
  });

  test("a chat nothing can save keeps the workspace, Not saved, and Archive now archives it", async ({
    page,
    fakeAgentHome,
  }) => {
    const workspace = await seedOpenChat("save-archive-fail-");
    await fakeAgentHome.setCheck(workspace.agentId, "needs-reader: no transcript: e2e chat");
    const key = `${getServerId()}:${workspace.workspaceId}`;
    try {
      await gotoAppShell(page);
      await page.getByRole("button", { name: "Open menu", exact: true }).tap();
      await waitForSidebarHydration(page);

      await (await openArchiveFromMenu(page, workspace.workspaceId)).tap();
      await tapInSettledSheet(page, "save-before-archive-save");
      await expect(page.getByText("Its last reply still lists open work:")).toHaveCount(0);

      await expect(page.getByTestId(`sidebar-workspace-archive-save-${key}`)).toHaveText(
        "Not saved",
        { timeout: 30_000 },
      );
      await expect(page.getByTestId("app-toast-message")).toContainText(
        "was not saved: Fork build has no transcript Paseo can read, and its provider has no cheap model to wake it on.",
      );
      await expect(page.getByTestId(`sidebar-workspace-row-${key}`)).toBeVisible();
      await page.screenshot({
        path: test.info().outputPath("save-before-archive-failed-phone.png"),
      });

      const item = await openArchiveFromMenu(page, workspace.workspaceId);
      await expect(item).toContainText("Archive now");
      await item.tap();
      await expect(page.getByTestId("save-before-archive")).toHaveCount(0);
      await expectWorkspaceAbsentFromSidebar(page, workspace.workspaceId);
    } finally {
      await workspace.cleanup();
    }
  });

  test("Cancel keeps the workspace and checks nothing", async ({ page, fakeAgentHome }) => {
    const workspace = await seedOpenChat("save-archive-cancel-");
    try {
      await gotoAppShell(page);
      await page.getByRole("button", { name: "Open menu", exact: true }).tap();
      await waitForSidebarHydration(page);

      await (await openArchiveFromMenu(page, workspace.workspaceId)).tap();
      await tapInSettledSheet(page, "save-before-archive-cancel");
      await expect(page.getByTestId("save-before-archive")).toHaveCount(0);
      await expect(
        page.getByTestId(`sidebar-workspace-row-${getServerId()}:${workspace.workspaceId}`),
      ).toBeVisible();
      await expect(
        page.getByTestId(
          `sidebar-workspace-archive-save-${getServerId()}:${workspace.workspaceId}`,
        ),
      ).toHaveCount(0);
      expect(await fakeAgentHome.calls()).not.toContain(`retire check ${workspace.agentId}`);
    } finally {
      await workspace.cleanup();
    }
  });
});
