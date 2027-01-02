import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import pino from "pino";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  DEFAULT_NOTIFICATION_PREFERENCES,
  type NotificationKind,
} from "@getpaseo/protocol/notification-preferences";
import { createTestPaseoDaemon, type TestPaseoDaemon } from "./test-utils/paseo-daemon.js";
import { DaemonClient } from "./test-utils/daemon-client.js";
import type { AgentStreamEventPayload } from "@getpaseo/protocol/messages";
import { SCREEN_CHECK_DELAY_MS, SCREEN_CHECK_TIMEOUT_MS } from "./screen-checks.js";
import type { AgentSnapshotPayload } from "./messages.js";
import {
  createPushNotifications,
  type PushNotificationSender,
  type PushPayload,
} from "./push/index.js";
import { PRESENCE_THRESHOLD_MS } from "./agent-attention-policy.js";

class RecordingPushNotificationSender implements PushNotificationSender {
  readonly sent: PushPayload[] = [];
  readonly sentWithKind: Array<{ payload: PushPayload; kind?: NotificationKind }> = [];

  async send(payload: PushPayload, kind?: NotificationKind): Promise<void> {
    this.sent.push(payload);
    this.sentWithKind.push({ payload, kind });
  }
}

/**
 * Tests for client activity tracking and smart notifications.
 *
 * Core UX principle: The user is ONE person across all devices.
 * We want to notify them where they'll see it.
 *
 * Rules:
 * 1. If a present client is focused on the agent → no notification
 * 2. Otherwise, notify the most recently active present client. A phone the user left is none: it
 *    shows alerts only as pushes
 * 3. If no client is present → send push for non-error attention
 *
 * Heartbeat contains:
 * - deviceType: "web" | "mobile"
 * - focusedAgentId: which agent they're looking at (null if app not visible)
 * - lastActivityAt: timestamp of last user interaction
 * - appVisible: whether the app/tab is in foreground
 */
function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function expectOnePush(sender: RecordingPushNotificationSender): Promise<void> {
  await expect.poll(() => sender.sent.length, { timeout: 10_000 }).toBe(1);
}

describe("client activity tracking", () => {
  const TEST_PROVIDER = "claude";
  const TEST_MODEL = "haiku";
  const TEST_CWD = "/tmp";
  let daemon: TestPaseoDaemon;
  let client1: DaemonClient;
  let client2: DaemonClient;
  let pushNotifications: RecordingPushNotificationSender;

  beforeEach(async () => {
    pushNotifications = new RecordingPushNotificationSender();
    daemon = await createTestPaseoDaemon({ pushNotificationSender: pushNotifications });
  });

  afterEach(async () => {
    if (client1) await client1.close().catch(() => {});
    if (client2) await client2.close().catch(() => {});
    await daemon.close();
  }, 30000);

  async function createClient(clientId?: string): Promise<DaemonClient> {
    const client = new DaemonClient({
      ...(clientId ? { clientId } : {}),
      url: `ws://127.0.0.1:${daemon.port}/ws`,
      messageQueueLimit: null,
    });
    await client.connect();
    await client.observeEvents(["agent_attention_required"], { notifications: true }).ready;
    return client;
  }

  /** A desktop app; null does not answer. Returns the questions it got. */
  async function answerScreenChecks(
    client: DaemonClient,
    locked: boolean | null,
  ): Promise<string[]> {
    const asked: string[] = [];
    const feed = client.observeEvents(["client.screen.check.request"]);
    feed.subscribe({
      snapshot: () => {},
      update: (message) => {
        if (message.type !== "client.screen.check.request") return;
        asked.push(message.payload.requestId);
        if (locked !== null) client.answerScreenCheck(message.payload.requestId, locked);
      },
    });
    await feed.ready;
    return asked;
  }

  async function createAgent(params: {
    client: DaemonClient;
    title: string;
  }): Promise<AgentSnapshotPayload> {
    return params.client.createAgent({
      provider: TEST_PROVIDER,
      model: TEST_MODEL,
      cwd: TEST_CWD,
      title: params.title,
      labels: { surface: "activity-test" },
    });
  }

  function waitForAttentionRequired(
    client: DaemonClient,
    agentId: string,
    timeout = 60000,
  ): Promise<Extract<AgentStreamEventPayload, { type: "attention_required" }>> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`Timeout waiting for attention_required (${timeout}ms)`));
      }, timeout);

      const cleanup = client.onAgentAttentionRequired((notification) => {
        if (notification.agentId !== agentId) return;
        clearTimeout(timer);
        cleanup();
        resolve({ type: "attention_required", ...notification });
      });
    });
  }

  function waitForRunning(client: DaemonClient, agentId: string): Promise<AgentSnapshotPayload> {
    return client.waitForAgentUpsert(agentId, (snapshot) => snapshot.status === "running");
  }

  function waitForAssistantTimeline(
    client: DaemonClient,
    agentId: string,
    timeout = 60000,
  ): Promise<string> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`Timeout waiting for assistant timeline (${timeout}ms)`));
      }, timeout);

      const cleanup = client.subscribeAgentTimeline(agentId, (msg) => {
        if (msg.type !== "agent_stream") return;
        if (msg.payload.agentId !== agentId) return;
        if (msg.payload.event.type !== "timeline") return;
        const item = msg.payload.event.item;
        if (item.type !== "assistant_message") return;

        clearTimeout(timer);
        cleanup();
        resolve(item.text);
      });
    });
  }

  // ===========================================================================
  // SINGLE CLIENT SCENARIOS
  // ===========================================================================

  describe("single client - basic cases", () => {
    test("no notification when actively focused on agent", async () => {
      client1 = await createClient();

      const agent = await createAgent({
        client: client1,
        title: "Active Focus Test",
      });

      client1.sendHeartbeat({
        deviceType: "web",
        focusedAgentId: agent.id,
        lastActivityAt: new Date().toISOString(),
        appVisible: true,
      });

      await new Promise((r) => setTimeout(r, 100));

      const attentionPromise = waitForAttentionRequired(client1, agent.id);
      await client1.sendMessage(agent.id, "Say 'hello' and nothing else");

      const attention = await attentionPromise;

      expect(attention.reason).toBe("finished");
      expect(attention.shouldNotify).toBe(false);
    }, 120000);

    test("notification when focused on different agent", async () => {
      client1 = await createClient();

      const agent1 = await createAgent({ client: client1, title: "Agent 1" });

      const agent2 = await createAgent({ client: client1, title: "Agent 2" });

      // User is looking at agent2, not agent1
      client1.sendHeartbeat({
        deviceType: "web",
        focusedAgentId: agent2.id,
        lastActivityAt: new Date().toISOString(),
        appVisible: true,
      });

      await new Promise((r) => setTimeout(r, 100));

      const attentionPromise = waitForAttentionRequired(client1, agent1.id);
      await client1.sendMessage(agent1.id, "Say 'hello' and nothing else");

      const attention = await attentionPromise;

      expect(attention.reason).toBe("finished");
      expect(attention.shouldNotify).toBe(true);
    }, 120000);

    test("notification when app is not visible but activity is recent", async () => {
      client1 = await createClient();

      const agent = await createAgent({
        client: client1,
        title: "App Hidden Test",
      });

      // User switched away from the app but was active recently.
      client1.sendHeartbeat({
        deviceType: "web",
        focusedAgentId: null, // null because app not visible
        lastActivityAt: new Date().toISOString(),
        appVisible: false,
      });

      await new Promise((r) => setTimeout(r, 100));

      const attentionPromise = waitForAttentionRequired(client1, agent.id);
      await client1.sendMessage(agent.id, "Say 'hello' and nothing else");

      const attention = await attentionPromise;

      expect(attention.reason).toBe("finished");
      expect(attention.shouldNotify).toBe(true);
    }, 120000);

    test("push fallback when activity is stale beyond the presence threshold", async () => {
      client1 = await createClient();

      const agent = await createAgent({
        client: client1,
        title: "Stale Activity Test",
      });

      // User had agent focused but no activity beyond the presence threshold.
      const staleTime = new Date(Date.now() - PRESENCE_THRESHOLD_MS - 5_000).toISOString();
      client1.sendHeartbeat({
        deviceType: "web",
        focusedAgentId: agent.id,
        lastActivityAt: staleTime,
        appVisible: true,
      });

      await new Promise((r) => setTimeout(r, 100));

      const attentionPromise = waitForAttentionRequired(client1, agent.id);
      await client1.sendMessage(agent.id, "Say 'hello' and nothing else");

      const attention = await attentionPromise;

      expect(attention.reason).toBe("finished");
      expect(attention.shouldNotify).toBe(false);
      expect(pushNotifications.sent).toHaveLength(1);
    }, 120000);

    test("notification when no heartbeat received (legacy/new client)", async () => {
      client1 = await createClient();

      const agent = await createAgent({
        client: client1,
        title: "No Heartbeat Test",
      });

      // Don't send any heartbeat - simulate legacy client

      const attentionPromise = waitForAttentionRequired(client1, agent.id);
      await client1.sendMessage(agent.id, "Say 'hello' and nothing else");

      const attention = await attentionPromise;

      expect(attention.reason).toBe("finished");
      expect(attention.shouldNotify).toBe(false);
      expect(pushNotifications.sent).toHaveLength(1);
    }, 120000);

    test("no push when the user cancels a running turn", async () => {
      client1 = await createClient();

      const agent = await createAgent({
        client: client1,
        title: "Cancel Push Test",
      });

      await client1.sendMessage(agent.id, "Wait until interrupted");
      await waitForRunning(client1, agent.id);
      await client1.cancelAgent(agent.id);
      expect((await client1.waitForFinish(agent.id, 10000)).status).toBe("idle");
      expect((await client1.fetchAgent(agent.id))?.agent.requiresAttention).toBe(false);
      expect(pushNotifications.sent).toHaveLength(0);

      // A turn that runs to its end afterwards still pushes, and its push is the only one.
      const attention = waitForAttentionRequired(client1, agent.id);
      await client1.sendMessage(agent.id, "Say 'hello' and nothing else");
      expect((await attention).reason).toBe("finished");
      expect(pushNotifications.sent).toHaveLength(1);
      expect((await client1.fetchAgent(agent.id))?.agent.attentionReason).toBe("finished");
    }, 120000);
  });

  // ===========================================================================
  // TWO CLIENTS - SAME DEVICE TYPE (e.g., two browser tabs)
  // ===========================================================================

  describe("two web clients", () => {
    test("no notification when other web client is active on agent", async () => {
      client1 = await createClient();
      client2 = await createClient();

      const agent = await createAgent({
        client: client1,
        title: "Two Tabs Test",
      });

      // Client 1: not focused on agent
      client1.sendHeartbeat({
        deviceType: "web",
        focusedAgentId: null,
        lastActivityAt: new Date().toISOString(),
        appVisible: false,
      });

      // Client 2: actively focused on agent
      client2.sendHeartbeat({
        deviceType: "web",
        focusedAgentId: agent.id,
        lastActivityAt: new Date().toISOString(),
        appVisible: true,
      });

      await new Promise((r) => setTimeout(r, 100));

      const attention1Promise = waitForAttentionRequired(client1, agent.id);
      const attention2Promise = waitForAttentionRequired(client2, agent.id);
      await client1.sendMessage(agent.id, "Say 'hello' and nothing else");

      const [attention1, attention2] = await Promise.all([attention1Promise, attention2Promise]);

      // Neither should notify - user is actively watching on client2
      expect(attention1.shouldNotify).toBe(false);
      expect(attention2.shouldNotify).toBe(false);
    }, 120000);

    test("pushes when both web clients are inactive", async () => {
      client1 = await createClient();
      client2 = await createClient();

      const agent = await createAgent({
        client: client1,
        title: "Both Inactive Test",
      });

      const staleTime = new Date(Date.now() - PRESENCE_THRESHOLD_MS - 5_000).toISOString();

      // Both clients stale
      client1.sendHeartbeat({
        deviceType: "web",
        focusedAgentId: null,
        lastActivityAt: staleTime,
        appVisible: false,
      });

      client2.sendHeartbeat({
        deviceType: "web",
        focusedAgentId: null,
        lastActivityAt: staleTime,
        appVisible: false,
      });

      await new Promise((r) => setTimeout(r, 100));

      const attention1Promise = waitForAttentionRequired(client1, agent.id);
      const attention2Promise = waitForAttentionRequired(client2, agent.id);
      await client1.sendMessage(agent.id, "Say 'hello' and nothing else");

      const [attention1, attention2] = await Promise.all([attention1Promise, attention2Promise]);

      // No stale client is selected for in-app; push handles the fallback.
      expect(attention1.shouldNotify).toBe(false);
      expect(attention2.shouldNotify).toBe(false);
      expect(pushNotifications.sent).toHaveLength(1);
    }, 120000);

    test("notifies only the present Electron-style web client when Firefox is stale", async () => {
      client1 = await createClient();
      client2 = await createClient();

      const agent = await createAgent({
        client: client1,
        title: "Stale Firefox Present Electron Test",
      });

      client1.sendHeartbeat({
        deviceType: "web",
        focusedAgentId: agent.id,
        lastActivityAt: new Date(Date.now() - PRESENCE_THRESHOLD_MS - 60_000).toISOString(),
        appVisible: false,
      });

      client2.sendHeartbeat({
        deviceType: "web",
        focusedAgentId: null,
        lastActivityAt: new Date(Date.now() - 1_000).toISOString(),
        appVisible: false,
      });

      await new Promise((r) => setTimeout(r, 100));

      const attention1Promise = waitForAttentionRequired(client1, agent.id);
      const attention2Promise = waitForAttentionRequired(client2, agent.id);
      await client1.sendMessage(agent.id, "Say 'hello' and nothing else");

      const [attention1, attention2] = await Promise.all([attention1Promise, attention2Promise]);

      expect(attention1.shouldNotify).toBe(false);
      expect(attention2.shouldNotify).toBe(true);
      expect(pushNotifications.sent).toEqual([]);
    }, 120000);
  });

  // ===========================================================================
  // WEB + MOBILE - DEVICE PRIORITY SCENARIOS
  // ===========================================================================

  describe("web and mobile clients", () => {
    test("mobile stream delivery does not depend on heartbeat focus", async () => {
      client1 = await createClient(); // web
      client2 = await createClient(); // mobile

      const agent = await createAgent({
        client: client1,
        title: "Mobile Stale Focus Stream Test",
      });

      client2.sendHeartbeat({
        deviceType: "mobile",
        focusedAgentId: null,
        lastActivityAt: new Date(Date.now() - PRESENCE_THRESHOLD_MS - 60_000).toISOString(),
        appVisible: false,
        appVisibilityChangedAt: new Date(Date.now() - 120_000).toISOString(),
      });

      await new Promise((r) => setTimeout(r, 100));

      const mobileStream = waitForAssistantTimeline(client2, agent.id);
      await client1.sendMessage(agent.id, "Say 'hello' and nothing else");

      await expect(mobileStream).resolves.toMatch(/hello/i);
    }, 120000);

    test("no notification to either when user actively on agent (web)", async () => {
      client1 = await createClient(); // web
      client2 = await createClient(); // mobile

      const agent = await createAgent({
        client: client1,
        title: "Web Active Test",
      });

      // Web: actively focused
      client1.sendHeartbeat({
        deviceType: "web",
        focusedAgentId: agent.id,
        lastActivityAt: new Date().toISOString(),
        appVisible: true,
      });

      // Mobile: app in background
      client2.sendHeartbeat({
        deviceType: "mobile",
        focusedAgentId: null,
        lastActivityAt: new Date(Date.now() - PRESENCE_THRESHOLD_MS - 60_000).toISOString(),
        appVisible: false,
      });

      await new Promise((r) => setTimeout(r, 100));

      const attention1Promise = waitForAttentionRequired(client1, agent.id);
      const attention2Promise = waitForAttentionRequired(client2, agent.id);
      await client1.sendMessage(agent.id, "Say 'hello' and nothing else");

      const [attention1, attention2] = await Promise.all([attention1Promise, attention2Promise]);

      // Neither should notify - user sees it on web
      expect(attention1.shouldNotify).toBe(false);
      expect(attention2.shouldNotify).toBe(false);
    }, 120000);

    test("no notification to either when user actively on agent (mobile)", async () => {
      client1 = await createClient(); // web
      client2 = await createClient(); // mobile

      const agent = await createAgent({
        client: client1,
        title: "Mobile Active Test",
      });

      // Web: tab hidden, stale
      client1.sendHeartbeat({
        deviceType: "web",
        focusedAgentId: null,
        lastActivityAt: new Date(Date.now() - PRESENCE_THRESHOLD_MS - 5_000).toISOString(),
        appVisible: false,
      });

      // Mobile: actively focused on agent
      client2.sendHeartbeat({
        deviceType: "mobile",
        focusedAgentId: agent.id,
        lastActivityAt: new Date().toISOString(),
        appVisible: true,
      });

      await new Promise((r) => setTimeout(r, 100));

      const attention1Promise = waitForAttentionRequired(client1, agent.id);
      const attention2Promise = waitForAttentionRequired(client2, agent.id);
      await client1.sendMessage(agent.id, "Say 'hello' and nothing else");

      const [attention1, attention2] = await Promise.all([attention1Promise, attention2Promise]);

      // Neither should notify - user sees it on mobile
      expect(attention1.shouldNotify).toBe(false);
      expect(attention2.shouldNotify).toBe(false);
    }, 120000);

    test("pushes when web is stale and the user just left the app on mobile", async () => {
      client1 = await createClient(); // web
      client2 = await createClient(); // mobile

      const agent = await createAgent({
        client: client1,
        title: "Web Stale Test",
      });

      // Web: stale (user walked away from computer)
      client1.sendHeartbeat({
        deviceType: "web",
        focusedAgentId: agent.id, // was looking at agent
        lastActivityAt: new Date(Date.now() - PRESENCE_THRESHOLD_MS - 5_000).toISOString(),
        appVisible: true,
      });

      // Mobile: still connected, but the app is away
      client2.sendHeartbeat({
        deviceType: "mobile",
        focusedAgentId: null,
        lastActivityAt: new Date().toISOString(),
        appVisible: false,
      });

      await new Promise((r) => setTimeout(r, 100));

      const attention1Promise = waitForAttentionRequired(client1, agent.id);
      const attention2Promise = waitForAttentionRequired(client2, agent.id);
      await client1.sendMessage(agent.id, "Say 'hello' and nothing else");

      const [attention1, attention2] = await Promise.all([attention1Promise, attention2Promise]);

      expect(attention1.shouldNotify).toBe(false);
      expect(attention2.shouldNotify).toBe(false);
      expect(pushNotifications.sent).toHaveLength(1);
    }, 120000);

    test.each(["he left the app", "the connection was gone"])(
      "pushes an alert that went to an open phone when it turns out that %s",
      async (reason) => {
        client1 = await createClient(); // the sender, never a recipient: no heartbeat
        client2 = await createClient(); // mobile

        const agent = await createAgent({ client: client1, title: "Open Phone Test" });
        const phone = {
          deviceType: "mobile" as const,
          focusedAgentId: null,
          lastActivityAt: new Date().toISOString(),
        };
        client2.sendHeartbeat({ ...phone, appVisible: true });
        await wait(100);

        const attentionPromise = waitForAttentionRequired(client2, agent.id);
        await client1.sendMessage(agent.id, "Say 'hello' and nothing else");
        expect((await attentionPromise).shouldNotify).toBe(true);
        expect(pushNotifications.sent).toEqual([]);

        if (reason === "he left the app") client2.sendHeartbeat({ ...phone, appVisible: false });
        else await client2.close();

        await expectOnePush(pushNotifications);
      },
      120000,
    );

    test.each([
      { screen: "is locked", locked: true, watching: false, pushes: 1 },
      { screen: "is locked with the chat open", locked: true, watching: true, pushes: 1 },
      { screen: "can be seen", locked: false, watching: false, pushes: 0 },
      { screen: "does not answer", locked: null, watching: false, pushes: 1 },
    ])(
      "$pushes push for an alert that went to a computer whose screen $screen",
      async ({ locked, watching, pushes }) => {
        client1 = await createClient(); // the sender, never a recipient: no heartbeat
        client2 = await createClient();
        const asked = await answerScreenChecks(client2, locked);
        const agent = await createAgent({ client: client1, title: "Screen Check Test" });
        client2.sendHeartbeat({
          deviceType: "web",
          focusedAgentId: watching ? agent.id : null,
          lastActivityAt: new Date().toISOString(),
          appVisible: true,
        });
        await wait(100);

        const attentionPromise = waitForAttentionRequired(client2, agent.id);
        await client1.sendMessage(agent.id, "Say 'hello' and nothing else");
        expect((await attentionPromise).shouldNotify).toBe(!watching);
        await wait(SCREEN_CHECK_DELAY_MS + 500);
        expect(asked).toHaveLength(1);
        if (locked === null) await wait(SCREEN_CHECK_TIMEOUT_MS);
        expect(pushNotifications.sent).toHaveLength(pushes);
      },
      120000,
    );

    test.each([
      { stays: true, pushes: 0 },
      { stays: false, pushes: 1 },
    ])(
      "$pushes push when the computer is locked and he watches the chat on his phone (stays: $stays)",
      async ({ stays, pushes }) => {
        client1 = await createClient(); // the sender, never a recipient: no heartbeat
        client2 = await createClient(); // desktop app
        const phone = await createClient();
        const asked = await answerScreenChecks(client2, true);
        const agent = await createAgent({ client: client1, title: "Both Watch Test" });
        const watching = {
          focusedAgentId: agent.id,
          lastActivityAt: new Date().toISOString(),
          appVisible: true,
        };
        client2.sendHeartbeat({ deviceType: "web", ...watching });
        phone.sendHeartbeat({ deviceType: "mobile", ...watching });
        await wait(100);
        await alertedBy(agent.id, "Say 'hello' and nothing else");
        if (!stays) phone.sendHeartbeat({ deviceType: "mobile", ...watching, appVisible: false });
        await wait(SCREEN_CHECK_DELAY_MS + 500);
        expect(asked).toHaveLength(1);
        expect(pushNotifications.sent).toHaveLength(pushes);
        await phone.close();
      },
      120000,
    );

    test("does not push an alert he read on the phone before he left the app", async () => {
      client1 = await createClient(); // the sender, never a recipient: no heartbeat
      client2 = await createClient(); // mobile

      const agent = await createAgent({ client: client1, title: "Read On Phone Test" });
      const phone = {
        deviceType: "mobile" as const,
        focusedAgentId: null,
        lastActivityAt: new Date().toISOString(),
      };
      client2.sendHeartbeat({ ...phone, appVisible: true });
      await wait(100);

      const attentionPromise = waitForAttentionRequired(client2, agent.id);
      await client1.sendMessage(agent.id, "Say 'hello' and nothing else");
      expect((await attentionPromise).shouldNotify).toBe(true);

      await client2.clearAgentAttention(agent.id);
      client2.sendHeartbeat({ ...phone, appVisible: false });
      await wait(300);
      expect(pushNotifications.sent).toEqual([]);
    }, 120000);

    // The phone is open on another chat, so it gets each alert and shows no banner.
    async function openPhone(title: string) {
      client1 = await createClient(); // the sender, never a recipient: no heartbeat
      client2 = await createClient("phone");
      const agent = await createAgent({ client: client1, title });
      const phone = {
        deviceType: "mobile" as const,
        focusedAgentId: null as string | null,
        lastActivityAt: new Date().toISOString(),
      };
      client2.sendHeartbeat({ ...phone, appVisible: true });
      await wait(100);
      return { agent, phone };
    }

    async function alertedBy(agentId: string, message: string) {
      const attention = waitForAttentionRequired(client2, agentId);
      await client1.sendMessage(agentId, message);
      return attention;
    }

    test("pushes when he leaves the app from the chat itself just as it finishes", async () => {
      const { agent, phone } = await openPhone("Left The Chat Test");
      client2.sendHeartbeat({ ...phone, focusedAgentId: agent.id, appVisible: true });
      await wait(100);

      const attention = await alertedBy(agent.id, "Say 'hello' and nothing else");
      expect(attention.shouldNotify).toBe(false);
      client2.sendHeartbeat({ ...phone, focusedAgentId: agent.id, appVisible: false });
      await expectOnePush(pushNotifications);
    }, 120000);

    test("goes by the phone's newest connection while an old one lingers", async () => {
      const { agent, phone } = await openPhone("New Connection Test");
      client2.sendHeartbeat({ ...phone, focusedAgentId: agent.id, appVisible: true });
      await wait(100);
      const newConnection = await createClient("phone");
      try {
        newConnection.sendHeartbeat({ ...phone, focusedAgentId: agent.id, appVisible: false });
        await wait(100);

        await alertedBy(agent.id, "Say 'hello' and nothing else");
        await expectOnePush(pushNotifications);
      } finally {
        await newConnection.close();
      }
    }, 120000);

    test("a late push leaves out the finish he already read", async () => {
      const { agent, phone } = await openPhone("Two Finishes Test");
      await alertedBy(agent.id, "Say 'hello' and nothing else");
      await client2.clearAgentAttention(agent.id);
      await alertedBy(agent.id, "Say 'bye' and nothing else");

      client2.sendHeartbeat({ ...phone, appVisible: false });
      await wait(300);
      expect(pushNotifications.sent).toHaveLength(1);
    }, 120000);

    test("a late push leaves out the request he already answered", async () => {
      const { agent, phone } = await openPhone("Answered Request Test");
      await client1.setAgentMode(agent.id, "default");
      const askFirst = "Use your Bash tool to run `rm -f permission.txt` and then stop.";
      expect((await alertedBy(agent.id, askFirst)).reason).toBe("permission");
      const waiting = await client1.waitForFinish(agent.id, 10_000);
      const finished = waitForAttentionRequired(client2, agent.id);
      await client1.respondToPermission(agent.id, waiting.final!.pendingPermissions[0].id, {
        behavior: "allow",
      });
      await finished;
      await client2.clearAgentAttention(agent.id);
      expect((await alertedBy(agent.id, askFirst)).reason).toBe("permission");

      client2.sendHeartbeat({ ...phone, appVisible: false });
      await wait(300);
      expect(pushNotifications.sent).toMatchObject([{ data: { reason: "permission" } }]);
    }, 120000);

    test("pushes what the open phone has not confirmed when the daemon stops", async () => {
      const { agent } = await openPhone("Daemon Stop Test");
      await alertedBy(agent.id, "Say 'hello' and nothing else");
      expect(pushNotifications.sent).toEqual([]);

      await daemon.close();
      expect(pushNotifications.sent).toHaveLength(1);
      daemon = await createTestPaseoDaemon({ pushNotificationSender: pushNotifications });
    }, 120000);

    test("notify web when user active on web but looking at different agent", async () => {
      client1 = await createClient(); // web
      client2 = await createClient(); // mobile

      const agent1 = await createAgent({ client: client1, title: "Agent 1" });

      const agent2 = await createAgent({ client: client1, title: "Agent 2" });

      // Web: active but looking at agent2
      client1.sendHeartbeat({
        deviceType: "web",
        focusedAgentId: agent2.id,
        lastActivityAt: new Date().toISOString(),
        appVisible: true,
      });

      // Mobile: not active
      client2.sendHeartbeat({
        deviceType: "mobile",
        focusedAgentId: null,
        lastActivityAt: new Date(Date.now() - PRESENCE_THRESHOLD_MS - 60_000).toISOString(),
        appVisible: false,
      });

      await new Promise((r) => setTimeout(r, 100));

      const attention1Promise = waitForAttentionRequired(client1, agent1.id);
      const attention2Promise = waitForAttentionRequired(client2, agent1.id);
      await client1.sendMessage(agent1.id, "Say 'hello' and nothing else");

      const [attention1, attention2] = await Promise.all([attention1Promise, attention2Promise]);

      // User is active on web, notify them there (they'll see it)
      expect(attention1.shouldNotify).toBe(true);
      // Don't also notify mobile - user is at the computer
      expect(attention2.shouldNotify).toBe(false);
    }, 120000);

    test("pushes when both devices are inactive and no one is watching agent", async () => {
      client1 = await createClient(); // web
      client2 = await createClient(); // mobile

      const agent = await createAgent({
        client: client1,
        title: "Both Inactive Test",
      });

      const staleTime = new Date(Date.now() - PRESENCE_THRESHOLD_MS - 5_000).toISOString();

      // Web: stale
      client1.sendHeartbeat({
        deviceType: "web",
        focusedAgentId: null,
        lastActivityAt: staleTime,
        appVisible: false,
      });

      // Mobile: also stale (but mobile should still notify as fallback)
      client2.sendHeartbeat({
        deviceType: "mobile",
        focusedAgentId: null,
        lastActivityAt: staleTime,
        appVisible: false,
      });

      await new Promise((r) => setTimeout(r, 100));

      const attention1Promise = waitForAttentionRequired(client1, agent.id);
      const attention2Promise = waitForAttentionRequired(client2, agent.id);
      await client1.sendMessage(agent.id, "Say 'hello' and nothing else");

      const [attention1, attention2] = await Promise.all([attention1Promise, attention2Promise]);

      expect(attention1.shouldNotify).toBe(false);
      expect(attention2.shouldNotify).toBe(false);
      expect(pushNotifications.sent).toHaveLength(1);
    }, 120000);
  });

  // ===========================================================================
  // EDGE CASES
  // ===========================================================================

  describe("edge cases", () => {
    test("pushes when web is stale and mobile has no heartbeat", async () => {
      client1 = await createClient(); // web
      client2 = await createClient(); // mobile - no heartbeat

      const agent = await createAgent({
        client: client1,
        title: "Mobile No Heartbeat Test",
      });

      // Web: stale
      client1.sendHeartbeat({
        deviceType: "web",
        focusedAgentId: agent.id,
        lastActivityAt: new Date(Date.now() - PRESENCE_THRESHOLD_MS - 5_000).toISOString(),
        appVisible: true,
      });

      // Mobile: never sent heartbeat (new connection)

      await new Promise((r) => setTimeout(r, 100));

      const attention1Promise = waitForAttentionRequired(client1, agent.id);
      const attention2Promise = waitForAttentionRequired(client2, agent.id);
      await client1.sendMessage(agent.id, "Say 'hello' and nothing else");

      const [attention1, attention2] = await Promise.all([attention1Promise, attention2Promise]);

      expect(attention1.shouldNotify).toBe(false);
      expect(attention2.shouldNotify).toBe(false);
      expect(pushNotifications.sent).toHaveLength(1);
    }, 120000);

    test("notification when app not visible but activity is recent", async () => {
      client1 = await createClient();

      const agent = await createAgent({
        client: client1,
        title: "Tab Switch Test",
      });

      // User just switched tabs but was active 10 seconds ago.
      client1.sendHeartbeat({
        deviceType: "web",
        focusedAgentId: null, // not focused - tab hidden
        lastActivityAt: new Date(Date.now() - 10_000).toISOString(), // 10s ago
        appVisible: false,
      });

      await new Promise((r) => setTimeout(r, 100));

      const attentionPromise = waitForAttentionRequired(client1, agent.id);
      await client1.sendMessage(agent.id, "Say 'hello' and nothing else");

      const attention = await attentionPromise;

      expect(attention.shouldNotify).toBe(true);
    }, 120000);

    test("notifies only the lower-index client when both have identical recent activity", async () => {
      client1 = await createClient(); // web
      client2 = await createClient(); // web

      const agent = await createAgent({
        client: client1,
        title: "Both Recent Activity Test",
      });

      const recentTime = new Date(Date.now() - 30_000).toISOString();

      // Web: tab hidden but recent activity
      client1.sendHeartbeat({
        deviceType: "web",
        focusedAgentId: null,
        lastActivityAt: recentTime,
        appVisible: false,
      });

      // The other computer: also recent activity
      client2.sendHeartbeat({
        deviceType: "web",
        focusedAgentId: null,
        lastActivityAt: recentTime,
        appVisible: false,
      });

      await new Promise((r) => setTimeout(r, 100));

      const attention1Promise = waitForAttentionRequired(client1, agent.id);
      const attention2Promise = waitForAttentionRequired(client2, agent.id);
      await client1.sendMessage(agent.id, "Say 'hello' and nothing else");

      const [attention1, attention2] = await Promise.all([attention1Promise, attention2Promise]);

      expect(attention1.shouldNotify).toBe(true);
      expect(attention2.shouldNotify).toBe(false);
      expect(pushNotifications.sent).toEqual([]);
    }, 120000);

    test("pushes error attention when clients are stale and filters per registered token preferences while preserving sidebar attention state", async () => {
      await daemon.close();
      const home = mkdtempSync(path.join(tmpdir(), "paseo-e2e-push-prefs-"));
      try {
        const deliveries: Array<{ tokens: string[]; payload: PushPayload }> = [];
        const realPushNotifications = createPushNotifications({
          logger: pino({ level: "silent" }),
          filePath: path.join(home, "push-tokens.json"),
          deliver: async (tokens, payload) => {
            deliveries.push({ tokens, payload });
          },
        });
        daemon = await createTestPaseoDaemon({
          pushNotifications: realPushNotifications,
        });

        client1 = await createClient(); // Phone A
        client2 = await createClient(); // Phone B

        // Phone A wants agentFinished, mutes agentError
        client1.registerPushToken("ExponentPushToken[phone-a]", {
          ...DEFAULT_NOTIFICATION_PREFERENCES,
          events: {
            ...DEFAULT_NOTIFICATION_PREFERENCES.events,
            agentFinished: true,
            agentError: false,
          },
        });

        // Phone B uses defaults (agentFinished: false, agentError: true)
        client2.registerPushToken("ExponentPushToken[phone-b]", DEFAULT_NOTIFICATION_PREFERENCES);

        const staleTime = new Date(Date.now() - PRESENCE_THRESHOLD_MS - 5_000).toISOString();
        client1.sendHeartbeat({
          deviceType: "mobile",
          focusedAgentId: null,
          lastActivityAt: staleTime,
          appVisible: false,
        });
        client2.sendHeartbeat({
          deviceType: "mobile",
          focusedAgentId: null,
          lastActivityAt: staleTime,
          appVisible: false,
        });

        const finishedAgent = await createAgent({
          client: client1,
          title: "Finished Prefs Agent",
        });
        const finishedAttentionPromise = waitForAttentionRequired(client1, finishedAgent.id);
        await client1.sendMessage(finishedAgent.id, "Say 'hello' and nothing else");
        const finishedAttention = await finishedAttentionPromise;

        expect(finishedAttention.reason).toBe("finished");
        expect(finishedAttention.shouldNotify).toBe(false);

        const errorAgent = await createAgent({
          client: client1,
          title: "Error Prefs Agent",
        });
        const errorAttentionPromise = waitForAttentionRequired(client1, errorAgent.id);
        await client1.sendMessage(errorAgent.id, "Emit a turn failure");
        const errorAttention = await errorAttentionPromise;

        expect(errorAttention.reason).toBe("error");
        expect(errorAttention.shouldNotify).toBe(false);

        const summarizedDeliveries: Array<{
          tokens: string[];
          agentId: unknown;
          reason: unknown;
        }> = [];
        for (const delivery of deliveries) {
          summarizedDeliveries.push({
            tokens: delivery.tokens,
            agentId: delivery.payload.data.agentId,
            reason: delivery.payload.data.reason,
          });
        }
        expect(summarizedDeliveries).toEqual([
          {
            tokens: ["ExponentPushToken[phone-a]"],
            agentId: finishedAgent.id,
            reason: "finished",
          },
          {
            tokens: ["ExponentPushToken[phone-b]"],
            agentId: errorAgent.id,
            reason: "error",
          },
        ]);

        // Sidebar attention state is unaffected by notification preferences.
        const snapshots = await client1.fetchAgents();
        let finishedSnapshot: AgentSnapshotPayload | undefined;
        let errorSnapshot: AgentSnapshotPayload | undefined;
        for (const entry of snapshots.entries) {
          if (entry.agent.id === finishedAgent.id) {
            finishedSnapshot = entry.agent;
          }
          if (entry.agent.id === errorAgent.id) {
            errorSnapshot = entry.agent;
          }
        }
        expect(finishedSnapshot).toMatchObject({
          requiresAttention: true,
          attentionReason: "finished",
        });
        expect(errorSnapshot).toMatchObject({
          requiresAttention: true,
          attentionReason: "error",
        });
      } finally {
        rmSync(home, { recursive: true, force: true });
      }
    }, 120000);
  });
});
