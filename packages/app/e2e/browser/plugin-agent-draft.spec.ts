import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "../support/fixtures";
import { expectComposerDraft } from "../support/helpers/composer";
import { connectNewWorkspaceDaemonClient } from "../support/helpers/new-workspace";
import { approveClientPluginsInUi } from "../support/helpers/plugin-execution-approval";
import { pluginRequirements } from "../support/helpers/plugin-fixture";
import { seedWorkspace, type SeededWorkspace } from "../support/helpers/seed-client";
import { getServerId } from "../support/helpers/server-id";

const PLUGIN_ID = "agent-draft-e2e";
const COMPACT = { width: 390, height: 844 };
const DRAFT_TEXT = "Fix the login page\n\nLinks: https://home.example/#task/HOME-7";
const LABELS = { project: "home", task: "HOME-7" };

function pluginClientSource(workspaceId: string): string {
  return `import React from "react";
import { Pressable, Text, View } from "react-native";

function StartScreen({ navigation }) {
  const openAgentDraft = navigation?.openAgentDraft;
  if (!openAgentDraft) return <Text>Drafts unavailable</Text>;
  return <View>
    <Pressable accessibilityRole="button" onPress={() => openAgentDraft({
      workspaceId: ${JSON.stringify(workspaceId)},
      text: ${JSON.stringify(DRAFT_TEXT)},
      labels: ${JSON.stringify(LABELS)},
    })}><Text>Work on this with an agent</Text></Pressable>
  </View>;
}

export default function contribute(client) {
  client.addScreen({ id: "start", title: "Start", Component: StartScreen });
  return () => {};
}`;
}

async function withDraftPlugin(run: (workspace: SeededWorkspace) => Promise<void>): Promise<void> {
  const workspace = await seedWorkspace({ repoPrefix: "plugin-agent-draft-" });
  const directory = await mkdtemp(path.join(tmpdir(), "paseo-plugin-agent-draft-"));
  const client = await connectNewWorkspaceDaemonClient({ ownProjects: false });
  const previous = await client.getDaemonConfig();
  try {
    await writeFile(
      path.join(directory, "paseo-plugin.json"),
      JSON.stringify({ id: PLUGIN_ID, name: "Agent draft", requirements: pluginRequirements }),
    );
    await writeFile(
      path.join(directory, "index.client.tsx"),
      pluginClientSource(workspace.workspaceId),
    );
    await writeFile(
      path.join(directory, "index.server.ts"),
      "export default function contribute() { return () => {}; }\n",
    );
    await client.patchDaemonConfig({ pluginsEnabled: true });
    await client.installDirectoryPlugin(directory);
    await run(workspace);
  } finally {
    await client.removePlugin(PLUGIN_ID).catch(() => undefined);
    await client.patchDaemonConfig({ pluginsEnabled: previous.config.pluginsEnabled ?? false });
    await client.close();
    await rm(directory, { recursive: true, force: true });
    await workspace.cleanup();
  }
}

async function workspaceAgents(workspace: SeededWorkspace) {
  const { entries } = await workspace.client.fetchAgents({ scope: "active" });
  return entries
    .map((entry) => entry.agent)
    .filter((agent) => agent.workspaceId === workspace.workspaceId);
}

async function workspaceAgentLabels(workspace: SeededWorkspace) {
  const agents = await workspaceAgents(workspace);
  return agents.map((agent) => agent.labels);
}

test("a plugin opens a labelled chat draft that creates its agent only on Send", async ({
  page,
}, testInfo) => {
  test.setTimeout(180_000);
  await withDraftPlugin(async (workspace) => {
    await page.setViewportSize(COMPACT);
    await page.goto(`/h/${encodeURIComponent(getServerId())}/plugin/${PLUGIN_ID}/surface/start`);
    await approveClientPluginsInUi(page, [PLUGIN_ID]);

    await page.getByRole("button", { name: "Work on this with an agent", exact: true }).click();

    // The draft opens in the workspace with the text typed in, and no agent exists yet.
    await expect(page).toHaveURL(new RegExp(`/workspace/${workspace.workspaceId}`));
    await expectComposerDraft(page, DRAFT_TEXT);
    await page.screenshot({ path: testInfo.outputPath("draft-open.png") });
    expect(await workspaceAgents(workspace)).toEqual([]);

    // Send creates the agent with the plugin's labels.
    await page.getByRole("button", { name: "Send message", exact: true }).click();
    await expect
      .poll(() => workspaceAgentLabels(workspace), { timeout: 30_000 })
      .toEqual([expect.objectContaining(LABELS)]);
    await page.screenshot({ path: testInfo.outputPath("draft-sent.png") });
  });
});
