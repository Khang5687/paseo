import { spawn, type ChildProcess } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import { expect, type Locator, type Page } from "@playwright/test";
import { test } from "../support/fixtures";
import { openAgentRoute } from "../support/helpers/mock-agent";
import { seedWorkspace, type SeededWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";
import { tapSheetBackdrop } from "../support/helpers/sheet";
import { waitForSettledPosition } from "../support/helpers/sheet-layout";

// Script jobs (owner decisions Q279, Q280, Q288): a long script an agent started shows in its chat
// as a pill with a bar and the time left, the log one tap away, the hourglass and "Waiting: <job>"
// on the sidebar row, and the agent's own to-do list as "3 of 7 steps". See docs/script-jobs.md.

type Press = "tap" | "click";

async function seedChat(prefix: string, prompt: string, responses?: string[]) {
  const workspace = await seedWorkspace({ repoPrefix: prefix });
  try {
    const created = await workspace.client.createAgent({
      provider: "mock",
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      title: "Build chat",
      modeId: "load-test",
      model: "e2e-fast-stream",
      initialPrompt: prompt,
      featureValues: responses ? { mockAssistantResponses: responses } : undefined,
    });
    return { workspace, agentId: created.id };
  } catch (error) {
    await workspace.cleanup();
    throw error;
  }
}

function workspaceRow(page: Page, workspace: SeededWorkspace): Locator {
  return page.getByTestId(`sidebar-workspace-row-${getServerId()}:${workspace.workspaceId}`);
}

function jobPill(page: Page, text: string | RegExp): Locator {
  return page.getByTestId("script-job").filter({ hasText: text });
}

async function shot(page: Page, name: string): Promise<void> {
  const path = test.info().outputPath(name);
  await page.screenshot({ path });
  await test.info().attach(name, { path, contentType: "image/png" });
}

/** The process whose life is the job's life, as the script that ran `paseo job start` would be. */
function startOwner(): ChildProcess {
  return spawn("sleep", ["600"], { stdio: "ignore" });
}

async function runJobFlow(page: Page, width: "phone" | "desktop", press: Press): Promise<void> {
  // A fresh name each run: the e2e daemon keeps estimates per name between runs.
  const name = `Fork build ${Date.now().toString(36).slice(-4)}`;
  const log = test.info().outputPath("job.log");
  writeFileSync(log, "\u001b[32mstep 1/3 typecheck\u001b[0m\nstep 2/3 lint\n");
  const { workspace, agentId } = await seedChat(`script-jobs-${width}-`, "Start the build.", [
    "The build runs in the background.",
  ]);
  const owners: ChildProcess[] = [];
  try {
    await workspace.client.waitForFinish(agentId, 30_000);
    await openAgentRoute(page, { workspaceId: workspace.workspaceId, agentId });
    await expect(page.getByText("The build runs in the background.")).toBeVisible({
      timeout: 30_000,
    });

    // First run: no history, so no bar; the pill counts up.
    const first = startOwner();
    owners.push(first);
    const started = await workspace.client.startScriptJob({
      agentId,
      name,
      logPath: log,
      pid: first.pid,
    });
    expect(started.estimateMs).toBeNull();
    const running = jobPill(page, `${name} · running <1 min`);
    await expect(running).toBeVisible({ timeout: 30_000 });

    // The sidebar row waits on the job by name, under the hourglass.
    if (width === "phone") {
      await page.getByRole("button", { name: "Open menu", exact: true }).tap();
    }
    const row = workspaceRow(page, workspace);
    await expect(row.getByTestId("workspace-status-indicator-waiting")).toBeVisible({
      timeout: 30_000,
    });
    await expect(row.getByTestId("sidebar-workspace-waiting")).toHaveText(`Waiting: ${name}`);
    await shot(page, `script-job-sidebar-${width}.png`);
    if (width === "phone") {
      await row[press]();
      await expect(running).toBeVisible({ timeout: 30_000 });
    }

    // The log is one tap away, colors stripped, newer lines arriving while it runs.
    await running[press]();
    const details = page.getByTestId("script-job-details");
    await expect(details).toBeVisible();
    await expect(details.getByTestId("script-job-details-log")).toContainText("step 2/3 lint");
    appendFileSync(log, "step 3/3 e2e\n");
    await expect(details.getByTestId("script-job-details-log")).toContainText("step 3/3 e2e", {
      timeout: 20_000,
    });
    await expect(details).not.toContainText("[32m");
    await expect(details).toContainText(log);
    if (width === "phone")
      await waitForSettledPosition(page.getByTestId("script-job-panel-content"));
    await shot(page, `script-job-log-${width}.png`);
    if (width === "phone") {
      await tapSheetBackdrop(page);
    } else {
      await page.keyboard.press("Escape");
      // Escape hands focus back to the pill; its focus ring is not part of what the shots show.
      await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    }
    await expect(details).toHaveCount(0);

    // The end turns the pill green, and the run becomes the name's history.
    await page.waitForTimeout(3_000);
    expect(
      await workspace.client.endScriptJob({ jobId: started.jobId, status: "ok", summary: "OK" }),
    ).toBe(true);
    await expect(jobPill(page, `${name} · done · <1 min`)).toBeVisible({ timeout: 30_000 });
    if (width === "phone") {
      // The closed sidebar is not kept current; it catches up when it opens.
      await page.getByRole("button", { name: "Open menu", exact: true }).tap();
      await expect(row.getByTestId("sidebar-workspace-waiting")).toHaveCount(0);
      await row.tap();
      await expect(row).not.toBeInViewport();
    } else {
      await expect(row.getByTestId("sidebar-workspace-waiting")).toHaveCount(0);
    }
    await shot(page, `script-job-done-${width}.png`);

    // Second run: the estimate is the first run's few seconds, so it soon runs long.
    const second = startOwner();
    owners.push(second);
    const again = await workspace.client.startScriptJob({
      agentId,
      name,
      logPath: log,
      pid: second.pid,
    });
    expect(again.estimateMs).toBeGreaterThan(2_000);
    const slow = jobPill(page, `${name} · longer than usual · <1 min`);
    await expect(slow).toBeVisible({ timeout: 40_000 });
    await expect(slow.locator('[data-striped="true"]')).toHaveCount(1);
    await shot(page, `script-job-slow-${width}.png`);

    // Back inside the estimate (the page clock set to a third of the way in): a part-full bar.
    const items = await workspace.client.listAgentBackgroundWork(agentId);
    const item = items.find((entry) => entry.job?.status === "running");
    expect(item).toBeDefined();
    await page.clock.setFixedTime(Date.parse(item!.startedAt) + (again.estimateMs ?? 0) / 3);
    const left = jobPill(page, `${name} · about 1 min left`);
    await expect(left).toBeVisible({ timeout: 30_000 });
    await expect(left.locator('[data-striped="false"]')).toHaveCount(1);
    await shot(page, `script-job-left-${width}.png`);

    // A script that dies without `job end` fails its job.
    second.kill("SIGKILL");
    await expect(jobPill(page, /failed · <1 min/)).toBeVisible({ timeout: 30_000 });
    await shot(page, `script-job-failed-${width}.png`);
  } finally {
    for (const owner of owners) owner.kill("SIGKILL");
    await workspace.cleanup();
  }
}

async function runStepsFlow(page: Page, width: "phone" | "desktop", press: Press): Promise<void> {
  const { workspace, agentId } = await seedChat(
    `script-jobs-steps-${width}-`,
    "Hold a todo list of 7 steps with 3 done.",
  );
  try {
    await openAgentRoute(page, { workspaceId: workspace.workspaceId, agentId });
    // The chat's own task pill shows first; the row says the same in words.
    await expect(page.getByText("3/7 tasks")).toBeVisible({ timeout: 30_000 });
    if (width === "phone") {
      await page.getByRole("button", { name: "Open menu", exact: true })[press]();
    }
    const row = workspaceRow(page, workspace);
    await expect(row.getByTestId("sidebar-workspace-steps")).toHaveText("3 of 7 steps", {
      timeout: 30_000,
    });
    await shot(page, `script-job-steps-${width}.png`);
  } finally {
    await workspace.cleanup();
  }
}

test.describe("Script jobs", () => {
  test.describe.configure({ timeout: 180_000 });

  test.describe("phone width", () => {
    test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });

    test("a job pill counts up, opens its log, ends, runs long, and fails when its script dies", async ({
      page,
    }) => {
      await runJobFlow(page, "phone", "tap");
    });

    test("a working chat's row says how far through its steps it is", async ({ page }) => {
      await runStepsFlow(page, "phone", "tap");
    });
  });

  test.describe("desktop", () => {
    test.use({ viewport: { width: 1440, height: 900 } });

    test("a job pill counts up, opens its log, ends, runs long, and fails when its script dies", async ({
      page,
    }) => {
      await runJobFlow(page, "desktop", "click");
    });

    test("a working chat's row says how far through its steps it is", async ({ page }) => {
      await runStepsFlow(page, "desktop", "click");
    });
  });
});
