import { mkdir } from "node:fs/promises";
import path from "node:path";
import { expect, type Locator, type Page } from "@playwright/test";
import { buildHostWorkspaceRoute } from "../../src/utils/host-routes";
import { test } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { openCommandCenterWithShortcut } from "../support/helpers/command-center";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import { projectEquivalenceViewKey } from "../support/helpers/project-view-key";
import { seedWorkspace, type SeededWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";
import { createTempDirectory } from "../support/helpers/workspace";

/** A project with this many chats in all; the seeded one is the oldest, so it lists last. */
async function seedProject(name: string, chats: number): Promise<SeededWorkspace> {
  const project = await seedWorkspace({ repoPrefix: `${name}-`, title: `${name} chat 1` });
  for (let n = 2; n <= chats; n += 1) {
    const { error } = await project.client.createWorkspace({
      source: { kind: "directory", path: project.repoPath, projectId: project.projectId },
      title: `${name} chat ${n}`,
    });
    expect(error).toBeNull();
  }
  return project;
}

function row(page: Page, project: SeededWorkspace): Locator {
  return page
    .locator(
      `[data-testid="sidebar-workspace-row-${getServerId()}:${project.workspaceId}"]:visible`,
    )
    .first();
}

function testIds(elements: Locator): Promise<(string | null)[]> {
  return elements.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-testid")));
}

async function openChat(page: Page, project: SeededWorkspace): Promise<void> {
  await page.goto(buildHostWorkspaceRoute(getServerId(), project.workspaceId));
}

test.describe("Finding a chat", () => {
  test.describe.configure({ timeout: 240_000 });

  test("a start shows the open chat's row, and a chat opened elsewhere keeps the last one listed", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1440, height: 600 });
    const long = await seedProject("long", 12);
    const others = [await seedProject("shop", 7), await seedProject("blog", 7)];
    try {
      await openChat(page, long);
      await expect(row(page, long)).toBeInViewport({ ratio: 0.99, timeout: 60_000 });
      // Eleven newer chats of the project fill its folded list: the open one still shows.
      await openChat(page, others[0]!);
      await expect(row(page, others[0]!)).toBeInViewport({ ratio: 0.99, timeout: 60_000 });
      await expect(row(page, long)).toBeAttached();
    } finally {
      for (const project of [...others, long]) await project.cleanup();
    }
  });

  test("on a phone the list opens with the chosen project's chip in view", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const names = ["shop", "blog", "api", "docs", "games", "music", "maps", "mail", "bank"];
    const projects: SeededWorkspace[] = [];
    try {
      for (const name of names) projects.push(await seedProject(name, 1));
      await gotoAppShell(page);
      const openList = () => page.getByRole("button", { name: "Open menu", exact: true }).click();
      const idOf = (project: SeededWorkspace) =>
        `sidebar-project-chip-item-${projectEquivalenceViewKey(project.projectKey)}`;
      await openList();
      for (const project of projects) {
        await expect(page.getByTestId(idOf(project))).toBeAttached({ timeout: 60_000 });
      }
      const shown = await testIds(
        page.locator('[data-testid^="sidebar-project-chip-item-"]:visible'),
      );
      // The chip farthest from the left end, where the rows start.
      const chosen = projects.reduce((far, project) =>
        shown.indexOf(idOf(project)) > shown.indexOf(idOf(far)) ? project : far,
      );
      const chip = page.getByTestId(idOf(chosen));
      await chip.scrollIntoViewIfNeeded();
      await chip.click();
      await expect(row(page, chosen)).toBeVisible();

      // A fresh start: the chip rows begin at their left end again.
      await openChat(page, chosen);
      await openList();
      await expect(chip).toBeInViewport({ ratio: 0.99, timeout: 60_000 });
    } finally {
      for (const project of projects) await project.cleanup();
    }
  });

  test("a link that leads nowhere says so, and New chat fills in no other project", async ({
    page,
  }) => {
    const project = await seedProject("shop", 1);
    try {
      await openChat(page, project);
      await expect(row(page, project)).toBeVisible({ timeout: 60_000 });
      for (const [link, says] of [
        [`/h/srv_nope/workspace/${project.workspaceId}`, "dead-link-unknownHost"],
        [`/h/${getServerId()}/agent/nope-nope`, "dead-link-agentNotFound"],
        [`/h/${getServerId()}/workspace/b64_!!!`, "dead-link-brokenWorkspace"],
        ["/nope/nope", "dead-link-unknownPage"],
      ] as const) {
        await page.goto(link);
        await expect(page.getByTestId(says)).toBeVisible({ timeout: 60_000 });
      }

      await page.goto(`/new?serverId=${getServerId()}&dir=/nope/nope`);
      await expect(row(page, project)).toBeVisible({ timeout: 60_000 });
      await expect(page.getByTestId("new-workspace-project-picker-trigger")).toContainText(
        "Choose project",
      );
    } finally {
      await project.cleanup();
    }
  });

  test("search says No matches once it looked everywhere, and tells two garden folders apart", async ({
    page,
  }) => {
    const gate = await installDaemonWebSocketGate(page);
    const project = await seedProject("shop", 1);
    const parents = [await createTempDirectory("work-"), await createTempDirectory("home-")];
    const gardens: string[] = [];
    try {
      for (const parent of parents) {
        const folder = path.join(parent.path, "garden");
        await mkdir(folder);
        const { project: garden } = await project.client.addProject(folder);
        gardens.push(garden!.projectId);
        await project.client.createWorkspace({
          source: { kind: "directory", path: folder, projectId: garden!.projectId },
          title: "Water the plants",
        });
      }
      await openChat(page, project);
      await expect(row(page, project)).toBeVisible({ timeout: 60_000 });
      await openCommandCenterWithShortcut(page);
      const panel = page.getByTestId("command-center-panel");
      const input = panel.getByTestId("command-center-input");

      await input.fill("water the plants");
      for (const parent of parents) {
        await expect(panel).toContainText(path.basename(parent.path), { timeout: 30_000 });
      }

      gate.holdNextClientRequest("agent.messages.search.request");
      await input.fill("xyzzy");
      await gate.waitForHeldClientRequest();
      await expect(panel.getByText("No matches", { exact: true })).toHaveCount(0);
      gate.releaseHeldClientRequest();
      await expect(panel.getByText("No matches", { exact: true })).toBeVisible({ timeout: 30_000 });
    } finally {
      for (const id of gardens) await project.client.removeProject(id);
      for (const parent of parents) await parent.cleanup();
      await project.cleanup();
    }
  });
});
