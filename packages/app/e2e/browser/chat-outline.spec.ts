import { expect, test, type Page } from "../support/fixtures";
import { scrollChatAwayFromBottom } from "../support/helpers/agent-bottom-anchor";
import { trackPromptJumpRequests } from "../support/helpers/agent-timeline-gate";
import {
  chatOutlineList,
  clickChatOutlineListPrompt,
  clickChatOutlineRowEdge,
  disableChatOutline,
  expectActiveChatOutlinePrompt,
  expectActiveChatOutlinePromptMovedFrom,
  expectChatOutlinePreview,
  expectChatOutlinePrompts,
  expectChatOutlinePromptToRemainBare,
  expectLiveTurnPromptAboveFoldAndActive,
  expectNoChatOutlinePreviewWhileCrossingToSidebar,
  expectNoChatOutline,
  expectNoChatOutlinePreview,
  expectOneActiveChatOutlinePrompt,
  focusChatOutlinePrompt,
  hoverChatOutlinePrompt,
  chatOutlineRail,
  movePointerOffChatOutline,
  observePromptIndexRequests,
  openChatOutlineListAtPosition,
  pointAtChatOutlineRowEdge,
  pressEnterOnFocusedPrompt,
  splitCurrentPanelRight,
  withStreamingMarkdownOutline,
  expectReadingStreamedMarkdown,
} from "../support/helpers/chat-outline";
import { createCreationScenario } from "../support/helpers/creation";
import { approveClientPluginsInUi } from "../support/helpers/plugin-execution-approval";
import {
  PROMPT_PLUGIN_ID,
  attachPromptTimelineEvidence,
  expectPromptsDrawnByPlugin,
  expectVirtualizedPluginPromptVisible,
  withPromptTimelinePlugin,
} from "../support/helpers/plugin-timeline";
import { openAgentChat } from "../support/helpers/mock-agent";
import {
  expectTimelineAtMaximumScrollWithPromptVisible,
  expectTimelinePromptNotMounted,
  expectTimelinePromptLandedBelowTop,
  expectTimelinePromptVisible,
  holdOlderHistoryPages,
  scrollThroughOlderHistoryPages,
  scrollTimelineToNewestLoadedEdge,
  seedLongMockAgentTimeline,
  type LongTimelineAgent,
  expectTimelineBackAtPrompt,
} from "../support/helpers/timeline-pagination";

// Wide enough that the timeline panel clears the rail's MIN_PANEL_WIDTH with room
// to spare. At 1280 the panel measures 960, which sits too close to the threshold
// for chrome-width changes elsewhere to stay out of these tests.
const WIDE_VIEWPORT = { width: 1440, height: 900 };
const LOADED_TURNS = 16;

test.describe("desktop chat outline", () => {
  test("keeps the prompt marked while reading split Markdown blocks and after completion", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const prompt = "Explain in several paragraphs.";
    await withStreamingMarkdownOutline(async (agent) => {
      await agent.client.sendAgentMessage(agent.agentId, "Earlier prompt.");
      await agent.client.waitForFinish(agent.agentId, 30_000);
      await page.setViewportSize(WIDE_VIEWPORT);
      await openAgentChat(page, agent);
      await agent.client.sendAgentMessage(agent.agentId, prompt);
      await expectChatOutlinePrompts(page, 2);

      await expectReadingStreamedMarkdown(page, prompt);
      await expectActiveChatOutlinePrompt(page, 2);
      await agent.client.waitForFinish(agent.agentId, 30_000);
      await expectActiveChatOutlinePrompt(page, 2);

      await page.reload({ waitUntil: "domcontentloaded" });
      await expectActiveChatOutlinePrompt(page, 2);
      await clickChatOutlineRowEdge(page, 2);
      await expectTimelinePromptLandedBelowTop(page, prompt);
    });
  });

  test("indexes unloaded prompts and jumps with one bounded merged page", async ({ page }) => {
    test.setTimeout(120_000);
    const agent = await seedLongMockAgentTimeline({ turns: 80 });
    try {
      const jumps = await trackPromptJumpRequests(page, agent.agentId);
      await page.setViewportSize(WIDE_VIEWPORT);
      await openAgentChat(page, agent);

      const rail = chatOutlineRail(page);
      await expectChatOutlinePrompts(page, 24);
      await expectTimelinePromptNotMounted(page, agent.oldestPrompt);

      await clickChatOutlineListPrompt(page, 40, 80);
      await expectTimelinePromptLandedBelowTop(page, agent.prompts[39]);
      await expect.poll(() => jumps.requests()).toHaveLength(1);
      expect(jumps.requests()[0]).toMatchObject({ limit: 40, mergeWindow: true });

      await page.getByTestId("scroll-to-bottom-button").click();
      await expectTimelinePromptVisible(page, agent.newestPrompt);

      const requestsBeforeLoadedJump = jumps.requests().length;
      await rail.getByRole("tab").last().click();
      await expectTimelinePromptVisible(page, agent.newestPrompt);
      expect(jumps.requests()).toHaveLength(requestsBeforeLoadedJump);

      await rail.getByRole("tab").first().click();
      await expectTimelinePromptVisible(page, agent.oldestPrompt);
      await agent.client.sendAgentMessage(agent.agentId, "live prompt while viewing old history");
      await agent.client.waitForFinish(agent.agentId, 15_000);
      await expectTimelinePromptVisible(page, agent.oldestPrompt);
    } finally {
      await agent.cleanup();
    }
  });

  test("scrubs the 24-tick outline list, freezes on entry, and dismisses cleanly", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const agent = await seedLongMockAgentTimeline({ turns: 40 });
    try {
      await page.setViewportSize(WIDE_VIEWPORT);
      await openAgentChat(page, agent);
      await expectChatOutlinePrompts(page, 24);

      await openChatOutlineListAtPosition(page, 16, 40);
      const list = chatOutlineList(page);
      await expect(list.getByRole("option", { name: /^16 of 40:/ })).toBeVisible();

      await list.hover();
      await expect(list).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(list).toBeHidden();
    } finally {
      await agent.cleanup();
    }
  });

  test("jumps to prompts a timeline plugin draws", async ({ page }) => {
    test.setTimeout(180_000);
    const agent = await seedLongMockAgentTimeline({ turns: 80 });
    try {
      await withPromptTimelinePlugin(async () => {
        await page.setViewportSize(WIDE_VIEWPORT);
        await openAgentChat(page, agent);
        await approveClientPluginsInUi(page, [PROMPT_PLUGIN_ID]);
        await expectChatOutlinePrompts(page, 24);
        await expectPromptsDrawnByPlugin(page);
        await expectTimelinePromptNotMounted(page, agent.prompts[39]);

        // Unloaded, then loaded, then near the newest edge.
        await clickChatOutlineListPrompt(page, 40, 80);
        await expectTimelinePromptLandedBelowTop(page, agent.prompts[39]);
        await attachPromptTimelineEvidence(page, test.info());
        await clickChatOutlineListPrompt(page, 45, 80);
        await expectTimelinePromptLandedBelowTop(page, agent.prompts[44]);
        await clickChatOutlineListPrompt(page, 78, 80);
        await expectTimelineAtMaximumScrollWithPromptVisible(page, agent.prompts[77]);
        await expectPromptsDrawnByPlugin(page);
      });
    } finally {
      await agent.cleanup();
    }
  });

  test("jumps to a loaded virtualized prompt a timeline plugin draws without fetching", async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const agent = await seedLongMockAgentTimeline({ turns: 80 });
    const prompt = agent.prompts[29]!;
    try {
      await withPromptTimelinePlugin(async () => {
        const history = await holdOlderHistoryPages(page, agent);
        await page.setViewportSize(WIDE_VIEWPORT);
        await openAgentChat(page, agent);
        await approveClientPluginsInUi(page, [PROMPT_PLUGIN_ID]);
        await expectChatOutlinePrompts(page, 24);
        await scrollThroughOlderHistoryPages(page, 2, history);
        await scrollTimelineToNewestLoadedEdge(page);
        await expectTimelinePromptNotMounted(page, prompt);
        const requestsBeforeJump = history.requestCount();

        await clickChatOutlineListPrompt(page, 30, 80);
        await expectTimelinePromptLandedBelowTop(page, prompt);
        await expectVirtualizedPluginPromptVisible(page, prompt);
        await attachPromptTimelineEvidence(page, test.info());
        expect(history.requestCount()).toBe(requestsBeforeJump);
      }, [prompt]);
    } finally {
      await agent.cleanup();
    }
  });

  test.describe("with the whole conversation loaded", () => {
    let agent: LongTimelineAgent;

    test.beforeAll(async () => {
      test.setTimeout(120_000);
      agent = await seedLongMockAgentTimeline({ turns: LOADED_TURNS });
    });

    test.afterAll(async () => {
      await agent.cleanup();
    });

    test.beforeEach(async ({ page }) => {
      await page.setViewportSize(WIDE_VIEWPORT);
      await openAgentChat(page, agent);
      await expectChatOutlinePrompts(page, LOADED_TURNS);
    });

    test("previews the prompt under the pointer, anywhere across its row", async ({ page }) => {
      await hoverChatOutlinePrompt(page, 2);
      await expectChatOutlinePreview(page, agent.prompts[1]);

      await pointAtChatOutlineRowEdge(page, 7);
      await expectChatOutlinePreview(page, agent.prompts[6]);

      await movePointerOffChatOutline(page);
      await expectNoChatOutlinePreview(page);
    });

    test("does not preview while crossing the rail toward the sidebar", async ({ page }) => {
      await expectNoChatOutlinePreviewWhileCrossingToSidebar(page);
    });

    test("previews and jumps to the focused prompt from the keyboard", async ({ page }) => {
      await focusChatOutlinePrompt(page, 1);
      await expectChatOutlinePreview(page, agent.prompts[0]);
      await expectTimelinePromptNotMounted(page, agent.oldestPrompt);

      await pressEnterOnFocusedPrompt(page);
      await expectTimelinePromptLandedBelowTop(page, agent.oldestPrompt);
      await expectActiveChatOutlinePrompt(page, 1);
    });

    test("tracks the active prompt as the reader jumps with the pointer and scrolls", async ({
      page,
    }) => {
      await expectOneActiveChatOutlinePrompt(page);
      await clickChatOutlineRowEdge(page, 4);
      await expectChatOutlinePromptToRemainBare(page, 4);

      await movePointerOffChatOutline(page);
      await expectNoChatOutlinePreview(page);
      await expectTimelinePromptLandedBelowTop(page, agent.prompts[3]);
      await expectActiveChatOutlinePrompt(page, 4);

      await scrollTimelineToNewestLoadedEdge(page);
      await expectTimelinePromptVisible(page, agent.newestPrompt);
      await expectActiveChatOutlinePromptMovedFrom(page, 4);
    });

    test("clamps the newest prompt at maximum scroll while keeping it visible", async ({
      page,
    }) => {
      await clickChatOutlineRowEdge(page, LOADED_TURNS);

      await expectTimelineAtMaximumScrollWithPromptVisible(page, agent.newestPrompt);
    });

    test("keeps the current prompt active throughout a long live assistant turn", async ({
      page,
    }) => {
      const prompt = "chat outline live turn reading position";
      await agent.client.sendAgentMessage(agent.agentId, prompt);
      try {
        await expectLiveTurnPromptAboveFoldAndActive(page, prompt, LOADED_TURNS + 1);
      } finally {
        await agent.client.waitForFinish(agent.agentId, 15_000);
      }
    });
  });

  test.describe("with virtualized loaded history", () => {
    let agent: LongTimelineAgent;

    test.beforeAll(async () => {
      test.setTimeout(120_000);
      agent = await seedLongMockAgentTimeline({ turns: 80 });
    });

    test.afterAll(async () => {
      await agent.cleanup();
    });

    test.beforeEach(async ({ page }) => {
      await page.setViewportSize(WIDE_VIEWPORT);
    });

    test("pins a loaded prompt inside the virtualized block without fetching", async ({ page }) => {
      const history = await holdOlderHistoryPages(page, agent);
      await openAgentChat(page, agent);
      await expectChatOutlinePrompts(page, 24);
      await scrollThroughOlderHistoryPages(page, 2, history);
      await scrollTimelineToNewestLoadedEdge(page);
      const requestsBeforeJump = history.requestCount();

      await clickChatOutlineListPrompt(page, 30, 80);
      await expectTimelinePromptLandedBelowTop(page, agent.prompts[29]);

      expect(history.requestCount()).toBe(requestsBeforeJump);
    });

    test("pins a newer loaded prompt when jumping downward from old history", async ({ page }) => {
      const history = await holdOlderHistoryPages(page, agent);
      await openAgentChat(page, agent);
      await expectChatOutlinePrompts(page, 24);
      await scrollThroughOlderHistoryPages(page, 2, history);
      await scrollTimelineToNewestLoadedEdge(page);

      await clickChatOutlineListPrompt(page, 30, 80);
      await expectTimelinePromptLandedBelowTop(page, agent.prompts[29]);

      await clickChatOutlineListPrompt(page, 60, 80);

      await expectTimelinePromptLandedBelowTop(page, agent.prompts[59]);
    });
  });

  test("hides the rail when a split makes its panel narrow", async ({ page }) => {
    const agent = await seedLongMockAgentTimeline({ turns: 2 });
    try {
      await page.setViewportSize(WIDE_VIEWPORT);
      await openAgentChat(page, agent);

      await splitCurrentPanelRight(page);

      await expectNoChatOutline(page);
    } finally {
      await agent.cleanup();
    }
  });

  test("can be disabled from Chat settings", async ({ page }) => {
    const agent = await seedLongMockAgentTimeline({ turns: 2 });
    try {
      await page.setViewportSize(WIDE_VIEWPORT);
      await openAgentChat(page, agent);

      await disableChatOutline(page);

      await expectNoChatOutline(page);
    } finally {
      await agent.cleanup();
    }
  });
});

test("indexes a new agent's prompts only once the agent exists", async ({ page }) => {
  const promptIndex = await observePromptIndexRequests(page);
  const creation = await createCreationScenario(page);
  try {
    await page.setViewportSize(WIDE_VIEWPORT);
    await creation.openAgentDraft();
    await creation.submitPrompt("Start an agent with an outline.");
    await creation.expectPromptVisible();

    const agentIds = await creation.agentIds();
    expect(agentIds).toHaveLength(1);
    await promptIndex.waitForRequestFor(agentIds[0]!);
    expect(promptIndex.requestedAgentIds()).toEqual(agentIds);
  } finally {
    await creation.cleanup();
  }
});

test.describe("your messages on a phone", () => {
  const TURNS = 60;
  const SCRIPT_MESSAGE =
    '<system-agent-home kind="script">\nThe nightly check is green.\n</system-agent-home>';

  test.use({ viewport: { width: 390, height: 844 } });

  test("a handle shows while the chat moves, and a drag goes to an unloaded message and back", async ({
    page,
  }) => {
    test.setTimeout(150_000);
    const agent = await seedLongMockAgentTimeline({ turns: TURNS });
    try {
      const indexRequests = await observePromptIndexRequests(page);
      await openAgentChat(page, agent);
      await expectTimelinePromptVisible(page, agent.newestPrompt);
      const handle = page.getByTestId("chat-outline-handle");
      await expect(handle).toHaveCount(0);
      expect(indexRequests.requestedAgentIds()).toEqual([]);

      const scrollUp = async () => {
        await page.mouse.move(150, 300);
        // A chat that just opened moves by itself, so its first moves wake nothing.
        await expect(async () => {
          await page.mouse.wheel(0, -900);
          await expect(handle).toBeVisible({ timeout: 700 });
        }).toPass();
      };
      await scrollUp();
      await indexRequests.waitForRequestFor(agent.agentId);
      await expect(handle).toHaveCount(0, { timeout: 5_000 });

      await scrollUp();
      const box = await handle.boundingBox();
      if (!box) throw new Error("The handle has no place");
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x, y - 10);
      await page.mouse.move(x, y - 60, { steps: 5 });
      const bubble = page.getByTestId("chat-outline-bubble");
      await expect(bubble).toBeVisible();
      // Dropped where it began.
      await page.mouse.move(x, y - 10, { steps: 5 });
      await page.mouse.up();
      await expect(bubble).toHaveCount(0);
      await expect(page.getByTestId("chat-outline-back")).toHaveCount(0);

      // Taken away, as a call or a second gesture does.
      await page.mouse.down();
      await page.mouse.move(x, y - 10);
      await page.mouse.move(x, 20, { steps: 12 });
      await expect(bubble).toContainText(agent.oldestPrompt);
      await handle.dispatchEvent("pointercancel", { pointerId: 1, pointerType: "mouse" });
      await expect(bubble).toHaveCount(0);
      await page.mouse.up();
      await expect(page.getByTestId("chat-outline-back")).toHaveCount(0);
      await expectTimelinePromptNotMounted(page, agent.oldestPrompt);

      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x, y - 10);
      await page.mouse.move(x, 20, { steps: 12 });
      await expect(bubble).toContainText(agent.oldestPrompt);
      await expectTimelinePromptNotMounted(page, agent.oldestPrompt);
      await page.mouse.up();
      await expect(bubble).toHaveCount(0);
      await expect(page.getByTestId("chat-outline-sheet")).toHaveCount(0);
      await expectTimelinePromptLandedBelowTop(page, agent.oldestPrompt);

      await page.getByTestId("chat-outline-back").click();
      await expect(page.getByTestId("chat-outline-back")).toHaveCount(0);
      await expect(
        page
          .locator('[data-testid="agent-chat-scroll"]:visible')
          .first()
          .getByText(agent.oldestPrompt, { exact: true }),
      ).not.toBeInViewport();
    } finally {
      await agent.cleanup();
    }
  });

  test("the arrow to the end gives up a jump whose message still loads", async ({ page }) => {
    test.setTimeout(150_000);
    const agent = await seedLongMockAgentTimeline({ turns: TURNS });
    try {
      const jumps = await trackPromptJumpRequests(page, agent.agentId);
      await openAgentChat(page, agent);
      await expectTimelinePromptVisible(page, agent.newestPrompt);
      const arrow = page.getByTestId("scroll-to-bottom-button");
      await page.mouse.move(150, 300);
      await expect(async () => {
        await page.mouse.wheel(0, -900);
        await expect(arrow).toBeVisible({ timeout: 700 });
      }).toPass();

      jumps.hold();
      await page.getByTestId("workspace-header-menu-trigger").click();
      await page.getByTestId("workspace-header-own-messages").click();
      await page.getByTestId("chat-outline-messages").hover();
      const fifth = page.getByRole("button", { name: /^Message 5, / });
      await expect(async () => {
        await page.mouse.wheel(0, -4_000);
        await expect(fifth).toBeInViewport({ timeout: 500 });
      }).toPass();
      await fifth.click();
      await expect.poll(() => jumps.heldCount()).toBe(1);
      await arrow.click();
      await expect(arrow).toHaveCount(0);

      jumps.release();
      // The answer still joins the chat, and a jump would follow within a few frames.
      await page.waitForTimeout(1_500);
      await expectTimelinePromptVisible(page, agent.newestPrompt);
      await expect(arrow).toHaveCount(0);
      await expectTimelinePromptNotMounted(page, agent.prompts[4]);
    } finally {
      await agent.cleanup();
    }
  });

  /** Opens a chat whose old place, his message 5, is still on its way until `release`. */
  async function openBeforeOldPlace(page: Page, agent: LongTimelineAgent) {
    const jumps = await trackPromptJumpRequests(page, agent.agentId);
    await openAgentChat(page, agent);
    await expectTimelinePromptVisible(page, agent.newestPrompt);
    await scrollChatAwayFromBottom(page, { deltaY: -1_500, minDistanceFromBottom: 600 });
    const readPlaces = () => page.evaluate(() => localStorage.getItem("chat-reading-places") ?? "");
    await expect.poll(readPlaces).toContain(agent.agentId);
    // A jump would leave its page on the device, so the place is written by hand.
    const places = (await readPlaces()).replace(/"seq":\d+/, '"seq":9');
    await page.evaluate((value) => localStorage.setItem("chat-reading-places", value), places);

    jumps.hold();
    await page.reload();
    await expect.poll(() => jumps.heldCount(), { timeout: 60_000 }).toBe(1);
    return jumps;
  }

  test("a tap in the list holds while the place the chat was read at still loads", async ({
    page,
  }) => {
    test.setTimeout(150_000);
    const agent = await seedLongMockAgentTimeline({ turns: TURNS });
    try {
      const jumps = await openBeforeOldPlace(page, agent);
      const target = Math.round(TURNS / 2);
      await page.getByTestId("workspace-header-menu-trigger").click();
      await page.getByTestId("workspace-header-own-messages").click();
      await page.getByTestId("chat-outline-messages").hover();
      const row = page.getByRole("button", { name: new RegExp(`^Message ${target}, `) });
      await expect(async () => {
        await page.mouse.wheel(0, -200);
        await expect(row).toBeInViewport({ timeout: 300 });
      }).toPass();
      await row.click();
      await expect(page.getByTestId("chat-outline-messages")).toHaveCount(0);

      // The ask for the tapped message's page waits in line behind the held one.
      jumps.release();
      await expectTimelinePromptLandedBelowTop(page, agent.prompts[target - 1]);
      // The older rows come in after the jump has landed.
      await page.waitForTimeout(1_500);
      await expectTimelinePromptLandedBelowTop(page, agent.prompts[target - 1]);
    } finally {
      await agent.cleanup();
    }
  });

  test("a found message holds while the place the chat was read at still loads", async ({
    page,
  }) => {
    test.setTimeout(150_000);
    const agent = await seedLongMockAgentTimeline({ turns: TURNS });
    try {
      const jumps = await openBeforeOldPlace(page, agent);
      const prompt = agent.prompts[Math.round(TURNS / 2) - 1];
      await page.getByTestId("workspace-header-menu-trigger").click();
      await page.getByTestId("workspace-header-find").click();
      await page.getByRole("textbox", { name: "Find in this chat", exact: true }).fill(prompt);
      // The host has named the match, and the ask for its page waits in line behind the held one.
      const status = page.getByRole("status", { name: "Find matches" });
      await expect(status).toHaveText(/loading/i);

      jumps.release();
      await expect(status).toHaveText(/^1 of/, { timeout: 30_000 });
      const message = page.getByTestId("user-message").filter({ hasText: prompt, visible: true });
      await expect(message).toBeInViewport();
      // The older rows come in after the match has landed.
      await page.waitForTimeout(1_500);
      await expect(message).toBeInViewport();
    } finally {
      await agent.cleanup();
    }
  });

  test("the chat menu opens the list, and scripts are out of it until asked for", async ({
    page,
  }, testInfo) => {
    test.setTimeout(150_000);
    const agent = await seedLongMockAgentTimeline({ turns: TURNS });
    try {
      await agent.client.sendAgentMessage(agent.agentId, SCRIPT_MESSAGE);
      await agent.client.waitForFinish(agent.agentId, 15_000);
      await openAgentChat(page, agent);
      const openList = async () => {
        await page.getByTestId("workspace-header-menu-trigger").click();
        await page.getByTestId("workspace-header-own-messages").click();
        await expect(page.getByTestId("chat-outline-messages")).toBeVisible();
      };
      await openList();
      const newest = page.getByRole("button", { name: new RegExp(`^Message ${TURNS}, `) });
      await expect(newest).toBeInViewport();
      await expect(newest).toHaveAttribute("aria-current", "true");
      const scriptRow = page.getByRole("button", { name: /The nightly check is green/ });
      await expect(scriptRow).toHaveCount(0);
      await testInfo.attach("your messages, phone", {
        body: await page.screenshot(),
        contentType: "image/png",
      });

      await page.getByTestId("chat-outline-scripts").click();
      await expect(scriptRow).toBeInViewport();
      await expect(scriptRow).not.toContainText("system-agent-home");
      await page.getByTestId("chat-outline-scripts").click();
      await expect(scriptRow).toHaveCount(0);

      const goToFifth = async () => {
        await page.getByTestId("chat-outline-messages").hover();
        const fifth = page.getByRole("button", { name: /^Message 5, / });
        await expect(async () => {
          await page.mouse.wheel(0, -4_000);
          await expect(fifth).toBeInViewport({ timeout: 500 });
        }).toPass();
        await fifth.click();
        await expect(page.getByTestId("chat-outline-messages")).toHaveCount(0);
        await expectTimelinePromptLandedBelowTop(page, agent.prompts[4]);
      };
      await goToFifth();
      // From the end, the arrow is the way back.
      await expect(page.getByTestId("chat-outline-back")).toHaveCount(0);
      await expect(page.getByTestId("scroll-to-bottom-button")).toBeVisible();

      await openList();
      await expect(page.getByRole("button", { name: /^Message 5, / })).toHaveAttribute(
        "aria-current",
        "true",
      );
      await page.getByTestId("chat-outline-search").click();
      const closeFind = page.getByRole("button", { name: "Close Find", exact: true });
      await expect(closeFind).toBeVisible();
      const handle = page.getByTestId("chat-outline-handle");
      await page.mouse.move(150, 400);
      for (let step = 0; step < 4; step += 1) {
        await page.mouse.wheel(0, 500);
        await page.waitForTimeout(400);
        // Read at once: a handle that did wake would be gone again before `expect` gives up.
        expect(await handle.count()).toBe(0);
      }
      await closeFind.click();
      await expect(async () => {
        await page.mouse.wheel(0, 500);
        await expect(handle).toBeVisible({ timeout: 700 });
      }).toPass();

      // Opened again, the chat holds its newest messages and has to load the place it was read at.
      await openList();
      await goToFifth();
      // The place is kept a moment after the scroll rests.
      await page.waitForTimeout(1_000);
      await page.reload();
      await expectTimelineBackAtPrompt(page, agent.prompts[4]);
      await openList();
      await expect(page.getByText(`Messages: ${TURNS}`, { exact: true })).toBeVisible();
      await expect(newest).toHaveCount(0);
      await page.getByTestId("chat-outline-messages").hover();
      await expect(async () => {
        await page.mouse.wheel(0, 4_000);
        await expect(newest).toBeInViewport({ timeout: 500 });
      }).toPass();
    } finally {
      await agent.cleanup();
    }
  });
});
