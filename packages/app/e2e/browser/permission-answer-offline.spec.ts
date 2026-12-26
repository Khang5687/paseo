import { expect, test, type Page } from "../support/fixtures";
import { installDaemonWebSocketGate } from "../support/helpers/daemon-websocket-gate";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";
import {
  choosePermissionAction,
  permissionCard,
  waitForPermissionPrompt,
} from "../support/helpers/permissions";

const CHOICE = "Keep exact";

async function seedPermission() {
  return seedMockAgentWorkspace({
    repoPrefix: "permission-answer-offline-",
    title: "Permission answered offline",
    initialPrompt: "Emit a synthetic permission with long options.",
  });
}

async function answerWithNoHost(
  page: Page,
  gate: Awaited<ReturnType<typeof installDaemonWebSocketGate>>,
) {
  await gate.drop();
  await gate.waitForBlockedConnection();
  await choosePermissionAction(page, CHOICE);
  await expect(page.getByTestId("permission-answer-waiting")).toContainText("Goes out when");
  await expect(permissionCard(page).getByRole("button", { name: CHOICE })).toBeVisible();
}

test("an answer given with no host goes out by itself when the host is back", async ({ page }) => {
  test.setTimeout(180_000);
  await page.setViewportSize({ width: 390, height: 844 });
  const gate = await installDaemonWebSocketGate(page);
  const session = await seedPermission();
  try {
    await openAgentRoute(page, session);
    await waitForPermissionPrompt(page, 120_000);

    await answerWithNoHost(page, gate);
    gate.restore();

    await expect(page.getByTestId("permission-request-question")).toHaveCount(0, {
      timeout: 60_000,
    });
    expect(
      (await session.client.fetchAgent({ agentId: session.agentId }))?.agent.pendingPermissions,
    ).toEqual([]);
  } finally {
    await session.cleanup();
  }
});

test("an answer another device beat to it is not sent, and he hears that", async ({ page }) => {
  test.setTimeout(180_000);
  const gate = await installDaemonWebSocketGate(page);
  const session = await seedPermission();
  try {
    await openAgentRoute(page, session);
    await waitForPermissionPrompt(page, 120_000);
    const [request] =
      (await session.client.fetchAgent({ agentId: session.agentId }))?.agent.pendingPermissions ??
      [];
    if (!request) throw new Error("The chat has no open request");

    await answerWithNoHost(page, gate);
    await session.client.respondToPermission(session.agentId, request.id, { behavior: "allow" });
    await expect
      .poll(async () => {
        const result = await session.client.fetchAgent({ agentId: session.agentId });
        return result?.agent.pendingPermissions.length;
      })
      .toBe(0);
    gate.restore();

    // The whole sentence, with the name of the host in it.
    const word = page.getByText(
      /^Your answer was not sent: the question closed before [^{}]+ was back\.$/,
    );
    await expect(word).toBeVisible({ timeout: 60_000 });
    await expect(page.getByTestId("permission-request-question")).toHaveCount(0);
  } finally {
    await session.cleanup();
  }
});
