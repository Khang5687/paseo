import { chmod, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { PARENT_AGENT_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import type { AgentSnapshotPayload } from "@getpaseo/protocol/messages";
import { expect, test as base, type Page } from "../support/fixtures";
import { gotoAppShell } from "../support/helpers/app";
import { seedMockAgentWorkspace } from "../support/helpers/mock-agent";
import { seedWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";
import { waitForSettledPosition } from "../support/helpers/sheet-layout";
import { expectWorkspaceAbsentFromSidebar } from "../support/helpers/sidebar";
import { waitForSidebarHydration } from "../support/helpers/workspace-ui";

// Save before archive (owner decisions q298, q401, q402, Q307): archiving a workspace whose chat
// still lists open work asks to save it first. Save runs `agent-home retire check` on each chat and
// never wakes one; a chat the check cannot clear goes to a reader, and anything not saved keeps the
// workspace, marked "Not saved", where ⋯ › Archive now archives it anyway.
// A main agent with open work hands it to another chat first (owner Q450).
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

interface HandoverCheck {
  open: boolean;
  items: Array<{ kind: string; text: string }>;
  suggest: Array<{ id: string; title: string; why: string }>;
}

interface FakeAgentHome {
  dir: string;
  /** Makes `agent-home retire check <agentId>` print `line` (default: `sure`). */
  setCheck(agentId: string, line: string): Promise<void>;
  /** Makes `agent-home handover check <agentId>` print this; without it nothing is open. */
  setHandoverCheck(agentId: string, check: HandoverCheck): Promise<void>;
  /** Makes `agent-home handover status <agentId>` print this; `writing` until then. */
  setHandoverStatus(agentId: string, status: { stage: string; why?: string }): Promise<void>;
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
          'if [ "$1" = handover ]; then',
          '  case "$2" in',
          '    check) out="$dir/handover-$3"; none=\'{"open":false,"items":[],"suggest":[]}\';;',
          '    start|status) out="$dir/stage-$3"; none=\'{"stage":"writing"}\';;',
          "    *) exit 2;;",
          "  esac",
          '  if [ -f "$out" ]; then cat "$out"; else echo "$none"; fi',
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
          setHandoverCheck: (agentId, check) =>
            writeFile(path.join(dir, `handover-${agentId}`), JSON.stringify(check)),
          setHandoverStatus: async (agentId, status) => {
            // The daemon polls the file, so it must never read half of it.
            const next = path.join(dir, `next-${agentId}`);
            await writeFile(next, JSON.stringify(status));
            await rename(next, path.join(dir, `stage-${agentId}`));
          },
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

const MANAGER_CHECK: HandoverCheck = {
  open: true,
  items: [
    { kind: "question", text: "Q12 which icon does the release card get?" },
    { kind: "subagent", text: "Subagent “Windows build” is still running" },
    { kind: "timer", text: "Heartbeat: check the store review every morning" },
    {
      kind: "left-to-do",
      text: "Me: open the upstream PR for the sidebar order once its maintainer answers",
    },
    { kind: "left-to-do", text: "You: run C4 so the Mac app updates" },
    { kind: "promise", text: "Told Board it hears when the release is out" },
    { kind: "command", text: "C5 was never run" },
  ],
  suggest: [],
};

/** Two chats of another project, which `check` suggests as takers. The daemon refuses unknown ids. */
async function seedTakers(prefix: string) {
  const workspace = await seedWorkspace({ repoPrefix: `${prefix}takers-`, title: "Takers" });
  const seedChat = async (title: string) => {
    const { id } = await workspace.client.createAgent({
      provider: "mock",
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      title,
      modeId: "load-test",
      model: "e2e-fast-stream",
      initialPrompt: "Wait for work.",
      labels: { role: "main" },
    });
    await workspace.client.waitForFinish(id, 30_000);
    return id;
  };
  try {
    const paseo = await seedChat("Paseo manager");
    const board = await seedChat("Home board and the task cards on the Omen");
    const check: HandoverCheck = {
      ...MANAGER_CHECK,
      suggest: [
        { id: paseo, title: "Paseo manager", why: "Same project" },
        {
          id: board,
          title: "Home board and the task cards on the Omen",
          why: "Shares words: release, card, sidebar, store, maintainer",
        },
      ],
    };
    return { ...workspace, paseo, board, check };
  } catch (error) {
    await workspace.cleanup();
    throw error;
  }
}

/** A workspace whose main agent has open work, as `agent-home handover check` sees it. */
async function seedManager(input: { prefix: string; title: string }) {
  const workspace = await seedWorkspace({ repoPrefix: input.prefix, title: input.title });
  try {
    const { id: agentId } = await workspace.client.createAgent({
      provider: "mock",
      cwd: workspace.repoPath,
      workspaceId: workspace.workspaceId,
      title: input.title,
      modeId: "load-test",
      model: "e2e-fast-stream",
      initialPrompt: "Run the releases.",
      labels: { role: "main" },
      featureValues: { mockAssistantResponses: [OPEN_REPLY] },
    });
    await workspace.client.waitForFinish(agentId, 30_000);
    return { ...workspace, agentId };
  } catch (error) {
    await workspace.cleanup();
    throw error;
  }
}

async function shootRow(page: Page, name: string) {
  await expect(page.getByTestId("save-before-archive-save")).toHaveCount(0);
  // Hover fades a row's badge under its menu button.
  await page.mouse.move(0, 0);
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme });
    await page.screenshot({
      path: test.info().outputPath(`${name}-${colorScheme}.png`),
      animations: "disabled",
    });
  }
}

/** Shoots the box in both themes. Each opens its own: a theme change slides an open sheet in anew. */
async function shootBox(page: Page, name: string, open: () => Promise<void>) {
  for (const colorScheme of ["dark", "light"] as const) {
    await page.emulateMedia({ colorScheme });
    await open();
    await waitForSettledPosition(page.getByTestId("save-before-archive-save"));
    await page.screenshot({
      path: test.info().outputPath(`${name}-${colorScheme}.png`),
      animations: "disabled",
    });
    await tapInSettledSheet(page, "save-before-archive-cancel");
    await expect(page.getByTestId("save-before-archive-save")).toHaveCount(0);
  }
  await open();
}

const rowKey = (workspaceId: string) => `${getServerId()}:${workspaceId}`;

function saveBadge(page: Page, workspaceId: string) {
  return page.getByTestId(`sidebar-workspace-archive-save-${rowKey(workspaceId)}`);
}

async function openArchiveFromMenu(page: Page, workspaceId: string) {
  const key = rowKey(workspaceId);
  await page.getByTestId(`sidebar-workspace-row-${key}`).hover();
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

/** On hold until the handover starts: the box says so, offers no held taker, and pressing it wakes both. */
async function runHeldHandover(page: Page, fakeAgentHome: FakeAgentHome, width: 390 | 1440) {
  const prefix = `handover-held-${width}-`;
  const manager = await seedManager({ prefix, title: "Release manager" });
  const board = await seedManager({ prefix: `${prefix}taker-`, title: "Home board" });
  const takers = await seedTakers(prefix);
  await fakeAgentHome.setHandoverCheck(manager.agentId, {
    ...MANAGER_CHECK,
    suggest: [
      { id: board.agentId, title: "Home board", why: "Shares words: release, card" },
      { id: takers.paseo, title: "Paseo manager", why: "Same project" },
    ],
  });
  const pausedBy = async (agentId: string) => {
    const found = await manager.client.fetchAgent({ agentId });
    return (found?.agent as Pick<AgentSnapshotPayload, "pausedBy"> | undefined)?.pausedBy;
  };
  try {
    const subagent = await manager.client.createAgent({
      provider: "mock",
      cwd: manager.repoPath,
      workspaceId: manager.workspaceId,
      title: "Windows build",
      modeId: "load-test",
      model: "e2e-fast-stream",
      initialPrompt: "Build it.",
      labels: { [PARENT_AGENT_ID_LABEL]: manager.agentId },
    });
    await manager.client.waitForFinish(subagent.id, 30_000);
    await manager.client.setAgentPaused(manager.agentId, true);
    await board.client.setAgentPaused(board.agentId, true);
    await expect.poll(() => pausedBy(subagent.id)).toBe(manager.agentId);

    await gotoAppShell(page);
    if (width === 390) await page.getByRole("button", { name: "Open menu", exact: true }).tap();
    await waitForSidebarHydration(page);
    await shootBox(page, `handover-held-${width}`, async () => {
      await (await openArchiveFromMenu(page, manager.workspaceId)).tap();
      await expect(page.getByTestId(`archive-handover-on-hold-${manager.agentId}`)).toHaveText(
        "It is on hold. Handing over wakes it and its subagents first.",
        { timeout: 10_000 },
      );
    });
    await expect(page.getByTestId(`archive-handover-taker-${takers.paseo}`)).toBeVisible();
    await expect(page.getByTestId(`archive-handover-taker-${board.agentId}`)).toHaveCount(0);
    expect(await pausedBy(manager.agentId)).toBe(manager.agentId);

    await tapInSettledSheet(page, "save-before-archive-save");
    await expect(saveBadge(page, manager.workspaceId)).toHaveText("Handing over…");
    await expect.poll(() => pausedBy(manager.agentId)).toBeUndefined();
    await expect.poll(() => pausedBy(subagent.id)).toBeUndefined();
    await fakeAgentHome.setHandoverStatus(manager.agentId, {
      stage: "failed",
      why: "Paseo manager did not take Q12",
    });
    await expect(saveBadge(page, manager.workspaceId)).toHaveText("Not handed over", {
      timeout: 15_000,
    });
    expect(await pausedBy(manager.agentId)).toBeUndefined();
  } finally {
    await manager.cleanup();
    await board.cleanup();
    await takers.cleanup();
  }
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
    const key = rowKey(workspace.workspaceId);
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

  test("a main agent hands its open work to the chat you pick, then the workspace archives", async ({
    page,
    fakeAgentHome,
  }) => {
    const manager = await seedManager({ prefix: "handover-ok-", title: "Release manager" });
    const takers = await seedTakers("handover-ok-");
    await fakeAgentHome.setHandoverCheck(manager.agentId, takers.check);
    try {
      await gotoAppShell(page);
      await page.getByRole("button", { name: "Open menu", exact: true }).tap();
      await waitForSidebarHydration(page);

      await shootBox(page, "handover-box-390", async () => {
        await (await openArchiveFromMenu(page, manager.workspaceId)).tap();
        await expect(page.getByText("Who takes over?")).toBeVisible({ timeout: 10_000 });
      });
      await expect(page.getByText("Q12 which icon does the release card get?")).toBeVisible();
      await expect(page.getByText("and 2 more")).toBeVisible();
      const first = page.getByTestId(`archive-handover-taker-${takers.paseo}`);
      const second = page.getByTestId(`archive-handover-taker-${takers.board}`);
      await expect(first).toHaveAttribute("aria-checked", "true");
      await expect(page.getByTestId("archive-handover-taker-fresh")).toBeVisible();

      await tapInSettledSheet(page, `archive-handover-taker-${takers.board}`);
      await expect(second).toHaveAttribute("aria-checked", "true");
      await expect(first).toHaveAttribute("aria-checked", "false");
      await tapInSettledSheet(page, "save-before-archive-save");

      await expect(saveBadge(page, manager.workspaceId)).toHaveText("Handing over…");
      await expect
        .poll(() => fakeAgentHome.calls())
        .toContain(`handover start ${manager.agentId} --to ${takers.board} --no-archive --json`);
      await shootRow(page, "handover-running-390");
      await fakeAgentHome.setHandoverStatus(manager.agentId, { stage: "done" });
      await expectWorkspaceAbsentFromSidebar(page, manager.workspaceId);
    } finally {
      await manager.cleanup();
      await takers.cleanup();
    }
  });

  test("a chat of another project, found by name or pasted id, takes over", async ({
    page,
    fakeAgentHome,
  }) => {
    const manager = await seedManager({ prefix: "handover-other-", title: "Release manager" });
    const takers = await seedTakers("handover-other-");
    // Nobody is suggested: the box offers a fresh chat and the way to look one up.
    await fakeAgentHome.setHandoverCheck(manager.agentId, MANAGER_CHECK);
    const search = page.getByTestId("archive-handover-search");
    const row = (agentId: string) => page.getByTestId(`archive-handover-chat-${agentId}`);
    const picked = (agentId: string) => page.getByTestId(`archive-handover-taker-${agentId}`);
    try {
      await gotoAppShell(page);
      await page.getByRole("button", { name: "Open menu", exact: true }).tap();
      await waitForSidebarHydration(page);
      await (await openArchiveFromMenu(page, manager.workspaceId)).tap();
      await expect(picked("fresh")).toHaveAttribute("aria-checked", "true", { timeout: 10_000 });

      await page.getByTestId(`archive-handover-other-${manager.agentId}`).tap();
      await expect(row(takers.paseo)).toBeVisible();
      await expect(row(manager.agentId)).toHaveCount(0);
      // A phone shows the list first: the keyboard waits for a tap.
      await expect(search).not.toBeFocused();
      await search.fill("home board");
      await expect(row(takers.paseo)).toHaveCount(0);
      await row(takers.board).tap();
      await expect(picked(takers.board)).toHaveAttribute("aria-checked", "true");
      await expect(picked(takers.board)).toBeInViewport({ ratio: 1 });

      await page.getByTestId(`archive-handover-other-${manager.agentId}`).tap();
      await search.fill(manager.agentId);
      await expect(page.getByTestId("archive-handover-notice")).toHaveText(
        "That chat is being archived itself.",
      );
      await search.fill("ffffffff");
      await expect(page.getByTestId("archive-handover-notice")).toHaveText(
        "This host has no chat with that id.",
      );
      await search.fill(`paseo://h/${getServerId()}/agent/${takers.paseo}`);
      await row(takers.paseo).tap();
      await expect(picked(takers.paseo)).toHaveAttribute("aria-checked", "true");
      await expect(picked(takers.board)).toHaveCount(0);

      await tapInSettledSheet(page, "save-before-archive-save");
      await expect
        .poll(() => fakeAgentHome.calls())
        .toContain(`handover start ${manager.agentId} --to ${takers.paseo} --no-archive --json`);
      await fakeAgentHome.setHandoverStatus(manager.agentId, { stage: "done" });
      await expectWorkspaceAbsentFromSidebar(page, manager.workspaceId);
    } finally {
      await manager.cleanup();
      await takers.cleanup();
    }
  });

  test("a failed handover keeps the chat, says why, and the next archive asks again", async ({
    page,
    fakeAgentHome,
  }) => {
    const manager = await seedManager({ prefix: "handover-fail-", title: "Release manager" });
    await fakeAgentHome.setHandoverCheck(manager.agentId, MANAGER_CHECK);
    try {
      await gotoAppShell(page);
      await page.getByRole("button", { name: "Open menu", exact: true }).tap();
      await waitForSidebarHydration(page);
      await (await openArchiveFromMenu(page, manager.workspaceId)).tap();
      await tapInSettledSheet(page, "save-before-archive-save");
      await expect(saveBadge(page, manager.workspaceId)).toHaveText("Handing over…");

      await fakeAgentHome.setHandoverStatus(manager.agentId, {
        stage: "failed",
        why: "Paseo manager did not take Q12",
      });
      await expect(saveBadge(page, manager.workspaceId)).toHaveText("Not handed over", {
        timeout: 15_000,
      });
      await expect(page.getByTestId("app-toast-message")).toContainText(
        "was not handed over: Paseo manager did not take Q12. It stays.",
      );
      await shootRow(page, "handover-failed-390");

      const item = await openArchiveFromMenu(page, manager.workspaceId);
      await expect(item).not.toContainText("Archive now");
      await item.tap();
      await expect(page.getByText("Who takes over?")).toBeVisible();
      await tapInSettledSheet(page, "save-before-archive-now");
      await expectWorkspaceAbsentFromSidebar(page, manager.workspaceId);
    } finally {
      await manager.cleanup();
    }
  });

  test("the box says a main agent is on hold, and handing over wakes it", async ({
    page,
    fakeAgentHome,
  }) => {
    await runHeldHandover(page, fakeAgentHome, 390);
  });

  test("two selected main agents each get their own taker", async ({ page, fakeAgentHome }) => {
    const release = await seedManager({ prefix: "handover-two-a-", title: "Release manager" });
    const board = await seedManager({ prefix: "handover-two-b-", title: "Voice manager" });
    const takers = await seedTakers("handover-two-");
    await fakeAgentHome.setHandoverCheck(release.agentId, takers.check);
    await fakeAgentHome.setHandoverCheck(board.agentId, {
      open: true,
      items: [{ kind: "question", text: "Q31 which voice reads the alerts?" }],
      suggest: [],
    });
    try {
      await gotoAppShell(page);
      await page.getByRole("button", { name: "Open menu", exact: true }).tap();
      await waitForSidebarHydration(page);
      const firstKey = rowKey(release.workspaceId);
      await page.getByTestId(`sidebar-workspace-kebab-${firstKey}`).tap();
      await page.getByTestId(`sidebar-workspace-menu-select-${firstKey}`).tap();
      await page.getByTestId(`sidebar-workspace-row-${rowKey(board.workspaceId)}`).tap();
      await expect(page.getByTestId("workspace-selection-count")).toHaveText("2 selected");
      await shootBox(page, "handover-two-390", async () => {
        await page.getByTestId("workspace-selection-archive").tap();
        await expect(page.getByText("Who takes over?")).toHaveCount(2, { timeout: 10_000 });
      });
      await tapInSettledSheet(page, "save-before-archive-save");
      await expect(saveBadge(page, release.workspaceId)).toHaveText("Handing over…");
      await expect(saveBadge(page, board.workspaceId)).toHaveText("Handing over…");
      const start = (agentId: string, to: string) =>
        `handover start ${agentId} --to ${to} --no-archive --json`;
      const starts = async () =>
        (await fakeAgentHome.calls()).filter(
          (call) => call.includes(release.agentId) || call.includes(board.agentId),
        );
      await expect.poll(starts).toContain(start(release.agentId, takers.paseo));
      // One by one: the second waits for the first.
      expect(await starts()).not.toContain(start(board.agentId, "fresh"));
      await fakeAgentHome.setHandoverStatus(release.agentId, { stage: "done" });
      await expectWorkspaceAbsentFromSidebar(page, release.workspaceId);
      await expect.poll(starts).toContain(start(board.agentId, "fresh"));
      await fakeAgentHome.setHandoverStatus(board.agentId, { stage: "done" });
      await expectWorkspaceAbsentFromSidebar(page, board.workspaceId);
    } finally {
      await release.cleanup();
      await board.cleanup();
      await takers.cleanup();
    }
  });
});

test.describe("wide screen", () => {
  test.use({ viewport: { width: 1440, height: 900 }, hasTouch: true });

  test("the box says a main agent is on hold, and handing over wakes it", async ({
    page,
    fakeAgentHome,
  }) => {
    await runHeldHandover(page, fakeAgentHome, 1440);
  });

  test("a handed-over chat's row stays while its subagent works there, then goes by itself", async ({
    page,
    fakeAgentHome,
  }) => {
    const manager = await seedManager({ prefix: "handover-wide-", title: "Release manager" });
    await fakeAgentHome.setHandoverCheck(manager.agentId, MANAGER_CHECK);
    try {
      const subagent = await manager.client.createAgent({
        provider: "mock",
        cwd: manager.repoPath,
        workspaceId: manager.workspaceId,
        title: "Windows build",
        modeId: "load-test",
        model: "e2e-fast-stream",
        initialPrompt: "Build it.",
        labels: { [PARENT_AGENT_ID_LABEL]: manager.agentId },
      });
      await manager.client.waitForFinish(subagent.id, 30_000);
      await gotoAppShell(page);
      await waitForSidebarHydration(page);

      await shootBox(page, "handover-box-1440", async () => {
        await (await openArchiveFromMenu(page, manager.workspaceId)).tap();
        await expect(page.getByTestId("archive-handover-taker-fresh")).toHaveAttribute(
          "aria-checked",
          "true",
          { timeout: 10_000 },
        );
      });
      await tapInSettledSheet(page, "save-before-archive-save");
      await expect(saveBadge(page, manager.workspaceId)).toHaveText("Handing over…");
      await shootRow(page, "handover-running-1440");

      // The handover gives the subagent its new parent, then ends.
      await manager.client.updateAgent(subagent.id, {
        labels: { [PARENT_AGENT_ID_LABEL]: "taker-paseo" },
      });
      await fakeAgentHome.setHandoverStatus(manager.agentId, { stage: "done" });
      await expect(saveBadge(page, manager.workspaceId)).toHaveText("Handed over", {
        timeout: 15_000,
      });
      await expect(page.getByTestId("app-toast-message")).toContainText(
        "was handed over, but it stays: still working here: Windows build.",
      );
      await shootRow(page, "handover-kept-1440");

      await manager.client.archiveAgent(subagent.id);
      await expectWorkspaceAbsentFromSidebar(page, manager.workspaceId);
    } finally {
      await manager.cleanup();
    }
  });
});

// A touch screen counts as having no keyboard, so this one has a mouse.
test.describe("wide screen with a mouse", () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test("the keyboard finds and picks another chat, and Escape goes back to the box", async ({
    page,
    fakeAgentHome,
  }) => {
    const manager = await seedManager({ prefix: "handover-keys-", title: "Release manager" });
    const takers = await seedTakers("handover-keys-");
    await fakeAgentHome.setHandoverCheck(manager.agentId, MANAGER_CHECK);
    const other = page.getByTestId(`archive-handover-other-${manager.agentId}`);
    try {
      await gotoAppShell(page);
      await waitForSidebarHydration(page);
      const key = rowKey(manager.workspaceId);
      await page.getByTestId(`sidebar-workspace-row-${key}`).hover();
      await page.getByTestId(`sidebar-workspace-kebab-${key}`).click();
      await page.getByTestId(`sidebar-workspace-menu-archive-${key}`).click();
      await other.click();
      const search = page.getByTestId("archive-handover-search");
      await expect(search).toBeFocused();
      await page.keyboard.press("Escape");
      await expect(other).toBeVisible();

      await other.click();
      await expect(search).toBeFocused();
      await search.fill("paseo manager");
      await expect(page.getByTestId(`archive-handover-chat-${takers.paseo}`)).toBeVisible();
      await page.keyboard.press("Enter");
      await expect(page.getByTestId(`archive-handover-taker-${takers.paseo}`)).toHaveAttribute(
        "aria-checked",
        "true",
      );
    } finally {
      await manager.cleanup();
      await takers.cleanup();
    }
  });
});

// PICTURES, lab only.
const LOOKS = {
  dark: { colorScheme: "dark", skin: "off" },
  light: { colorScheme: "light", skin: "off" },
  picture: { colorScheme: "dark", skin: "bright" },
} as const;
const DEVICES = {
  phone: { size: { width: 360, height: 792 }, keyboard: 300, text: 15, touch: true },
  phone18: { size: { width: 360, height: 792 }, keyboard: 300, text: 18, touch: true },
  ipad: { size: { width: 820, height: 1180 }, keyboard: 400, text: 15, touch: true },
  mac: { size: { width: 1440, height: 900 }, keyboard: 0, text: 14, touch: false },
};
for (const [device, { size, keyboard, text, touch }] of Object.entries(DEVICES).filter(
  ([name]) => name !== "ipad",
)) {
  test.describe(`pictures ${device}`, () => {
    test.use({ viewport: size, isMobile: touch, hasTouch: true, deviceScaleFactor: 2 });
    for (const [look, { colorScheme, skin }] of Object.entries(LOOKS)) {
      test(`pictures ${device} ${look}`, async ({ page, fakeAgentHome }) => {
        test.setTimeout(240_000);
        const { seedWorld, VIETNAMESE, LONG } = await import("../../../../lab/world.mjs");
        const seeding = await seedWorkspace({ repoPrefix: "pictures-", title: "Notes" });
        const root = await mkdtemp(path.join(tmpdir(), "pictures-"));
        const world = await seedWorld(seeding.client, root);
        const release = world.chats["Release manager"];
        const school = world.chats["School manager"];
        await fakeAgentHome.setHandoverCheck(release.id, world.check(["Manager", "Same project"]));
        await fakeAgentHome.setHandoverCheck(school.id, world.check());
        const dir = path.resolve(__dirname, "../../test-results/pictures");
        let step = 0;
        const shoot = async (name: string) => {
          await page.waitForTimeout(700);
          step += 1;
          await page.screenshot({
            path: path.join(dir, `${device}-${look}-${String(step).padStart(2, "0")}-${name}.png`),
          });
        };
        const other = (id: string) => page.getByTestId(`archive-handover-other-${id}`);
        const row = (title: string) => page.getByTestId(`archive-handover-chat-${world.id(title)}`);
        const search = page.getByTestId("archive-handover-search");
        const list = page.getByTestId("archive-handover-list");
        const openSidebar = async () => {
          const key = rowKey(release.workspaceId);
          const inView = await page
            .getByTestId(`sidebar-workspace-row-${key}`)
            .isVisible()
            .catch(() => false);
          if (touch && !inView) await page.getByRole("button", { name: "Open menu", exact: true }).tap();
          await waitForSidebarHydration(page);
        };
        try {
          await page.emulateMedia({ colorScheme });
          await page.addInitScript(
            ([labSkin, size]) => {
              localStorage.setItem("lab-skin", String(labSkin));
              const key = "@paseo:app-settings";
              const kept = JSON.parse(localStorage.getItem(key) ?? "{}");
              localStorage.setItem(
                key,
                JSON.stringify({ ...kept, uiBaseFontSize: size, contentFontSize: Math.max(16, Number(size)) }),
              );
            },
            [skin, text] as const,
          );
          await gotoAppShell(page);
          // Shift says there is a keyboard.
          if (!touch) await page.keyboard.press("Shift");
          await openSidebar();
          await (await openArchiveFromMenu(page, release.workspaceId)).tap();
          await expect(other(release.id)).toBeVisible({ timeout: 10_000 });
          await shoot("box");
          await other(release.id).scrollIntoViewIfNeeded();
          await shoot("box-bottom");
          await other(release.id).tap();
          await expect(row("Manager")).toBeVisible();
          await shoot("list");
          await list.evaluate((el) => (el.scrollTop = el.scrollHeight));
          await shoot("list-end");
          await search.tap();
          if (keyboard) await page.setViewportSize({ ...size, height: size.height - keyboard });
          await search.fill("ban dich");
          await expect(row(VIETNAMESE)).toBeVisible();
          await shoot("search-vietnamese");
          await search.fill("fretz shop");
          await expect(row(LONG)).toBeVisible();
          await search.fill("");
          await shoot("keyboard-list");
          await search.fill("ffffffff");
          await expect(page.getByTestId("archive-handover-notice")).toBeVisible();
          await shoot("unknown-id");
          await search.fill(world.id("Old feed ideas"));
          await expect(page.getByTestId("archive-handover-notice")).toHaveText("That chat is archived.");
          await shoot("archived-id");
          await search.fill(world.id("Windows build"));
          await expect(row("Windows build")).toBeVisible();
          await shoot("subagent-id");
          await search.fill(world.id(LONG).slice(0, 8));
          await expect(row(LONG)).toBeVisible();
          await shoot("short-id");
          await page.setViewportSize(size);
          await row(LONG).tap();
          await expect(other(release.id)).toBeVisible();
          await page.mouse.move(0, 0);
          await shoot("picked");
          if (!touch) {
            await page.keyboard.press("Shift");
            await other(release.id).click();
            await expect(search).toBeFocused();
            await page.keyboard.press("ArrowDown");
            await page.keyboard.press("ArrowDown");
            await shoot("arrow-keys");
            await page.keyboard.press("Escape");
          }
          await tapInSettledSheet(page, "save-before-archive-cancel");

          // Two at once, with nobody suggested for the second.
          await openSidebar();
          const key = rowKey(release.workspaceId);
          await page.getByTestId(`sidebar-workspace-row-${key}`).hover();
          await page.getByTestId(`sidebar-workspace-kebab-${key}`).tap();
          await page.getByTestId(`sidebar-workspace-menu-select-${key}`).tap();
          await page.getByTestId(`sidebar-workspace-row-${rowKey(school.workspaceId)}`).tap();
          await page.getByTestId("workspace-selection-archive").tap();
          await expect(other(school.id)).toBeVisible({ timeout: 10_000 });
          await shoot("two-box");
          await other(school.id).tap();
          await expect(row("Manager")).toBeVisible();
          await shoot("two-list");
          await row(VIETNAMESE).tap();
          await expect(other(school.id)).toBeInViewport({ ratio: 1 });
          await shoot("two-back-at-second");
        } finally {
          await world.cleanup();
          await seeding.cleanup();
          await rm(root, { recursive: true, force: true });
        }
      });
    }
  });
}
