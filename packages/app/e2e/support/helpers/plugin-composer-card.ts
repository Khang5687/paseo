import { expect, type Page } from "@playwright/test";
import { openAgentRoute, seedMockAgentWorkspace } from "./mock-agent";
import { approveClientPluginsInUi } from "./plugin-execution-approval";
import { withInstalledDirectoryPlugins } from "./plugin-fixture";

const PLUGIN_ID = "composer-card";

const SOURCE = `import React from "react";
import { Pressable, Text, View } from "react-native";
import { useAgent } from "@getpaseo/plugin/client";
import { ScrollView } from "@getpaseo/plugin/client/ui";

function Card({ agentId, theme }) {
  const title = useAgent(agentId, (entry) => entry.title);
  if (title === "Card hidden") return null;
  const text = { color: theme.colors.foreground };
  return (
    <View
      testID="review-card"
      style={{ flexShrink: 1, minHeight: 0, marginBottom: 12, backgroundColor: theme.colors.surface1 }}
    >
      <ScrollView style={{ flexGrow: 0, flexShrink: 1 }}>
        {Array.from({ length: 80 }, (_, line) => (
          <Text key={line} style={text}>{"Line " + (line + 1)}</Text>
        ))}
      </ScrollView>
      <Pressable accessibilityRole="button" style={{ height: 44 }}>
        <Text style={text}>Approve</Text>
      </Pressable>
    </View>
  );
}

export default function contribute(client) {
  return client.addComposerCard({ id: "review", Component: Card });
}`;

/** The card stays in view above the message box, scrolls inside its cap, and leaves no gap. */
export async function verifyComposerCardJourney(page: Page): Promise<void> {
  const agent = await seedMockAgentWorkspace({
    repoPrefix: "composer-card-",
    title: "Card hidden",
  });
  try {
    for (let turn = 1; turn <= 6; turn += 1) {
      await agent.client.sendAgentMessage(agent.agentId, `Turn ${turn}: fill the chat`);
      await agent.client.waitForFinish(agent.agentId, 30_000);
    }
    await openAgentRoute(page, agent);
    const messageBox = page.getByRole("textbox", { name: "Message agent..." });
    await expect(messageBox).toBeVisible();
    const messageBoxTop = async () => (await messageBox.boundingBox())!.y;
    const topWithoutPlugin = await messageBoxTop();

    await withInstalledDirectoryPlugins([{ id: PLUGIN_ID, source: SOURCE }], async () => {
      await approveClientPluginsInUi(page, [PLUGIN_ID]);
      const card = page.getByTestId("review-card");
      const approve = card.getByRole("button", { name: "Approve" });
      const firstLine = card.getByText("Line 1", { exact: true });
      const lastLine = card.getByText("Line 80", { exact: true });

      for (const viewport of [
        { width: 360, height: 792 },
        { width: 1280, height: 720 },
      ]) {
        await page.setViewportSize(viewport);
        await agent.client.updateAgent(agent.agentId, { name: "Card shown" });
        await expect(approve).toBeInViewport({ ratio: 1 });
        await expect(firstLine).toBeInViewport();
        await expect(lastLine).not.toBeInViewport();
        const box = (await card.boundingBox())!;
        const chat = page.locator('[data-testid="agent-chat-scroll"]:visible').first();
        if (viewport.width < 768) {
          const chatHeight = (await chat.boundingBox())!.height;
          expect(chatHeight).toBeGreaterThanOrEqual(43);
          expect(chatHeight).toBeLessThan(60);
        } else {
          expect(box.height).toBeLessThanOrEqual(viewport.height * 0.6);
        }
        expect(box.y + box.height).toBeLessThanOrEqual(await messageBoxTop());

        await chat.evaluate((element) => element.scrollTo({ top: 0 }));
        await expect(approve).toBeInViewport({ ratio: 1 });

        await lastLine.scrollIntoViewIfNeeded();
        await expect(lastLine).toBeInViewport();
        await expect(approve).toBeInViewport({ ratio: 1 });
        await agent.client.updateAgent(agent.agentId, { name: "Card hidden" });
        await expect(card).toHaveCount(0);
      }
      await expect.poll(messageBoxTop).toBe(topWithoutPlugin);
    });
  } finally {
    await agent.cleanup();
  }
}
