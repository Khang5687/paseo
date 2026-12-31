import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { act } from "react";
import { Text, View } from "react-native";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { page } from "vitest/browser";
import type * as AgentQueueModule from "@/agent-queue";
import type { AgentQueueSnapshot } from "@/agent-queue";
import { applyAppearance } from "@/appearance/apply";
import { DEFAULT_CODE_FONT_SIZE } from "@/hooks/use-settings/storage";
import { DEFAULT_CONTENT_MAX_WIDTH, DEFAULT_DOT_COLORS } from "@/styles/theme";
import { QueueMessageBoxProvider } from "@/composer/queue/message-box";
import { ComposerStatusLine } from "@/composer/status-line";
import { ComposerTrackBar } from "@/composer/tracks";
import { SideTopicsChip } from "@/side-topics/chip";
import type * as PluginsModule from "@/plugins";
import { useSideTopicsStore } from "@/side-topics/store";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { cardFailed, forgetCardFailure } from "@/plugins/composer-cards/failed-cards";
import { find, mountInApp, press, unmountFromApp } from "@/test/mount-in-app";
import { workspaceRef } from "@/workspace/ref";
import { AgentTracks } from "./agent-tracks";
import { PaneProvider, type PaneContextValue } from "./pane-context";

const noop = () => {};
const HOST = "host-tracks";
const AGENT = "chat-1";

vi.mock("@/agent-queue", async (importOriginal) => {
  const queue = {
    status: "ready",
    held: false,
    busy: new Set(),
    takingBack: new Set(),
    items: ["user", "agent_notification"].map((kind, seq) => ({
      id: kind,
      seq,
      enqueuedAt: "2026-12-01T00:00:00.000Z",
      text: "Then the changelog.",
      sender: { kind, agentId: "sub", title: "Sub", event: "finished" },
      held: false,
      state: "queued",
    })),
  } as unknown as AgentQueueSnapshot;
  const model = { getSnapshot: () => queue };
  return {
    ...(await importOriginal<typeof AgentQueueModule>()),
    useAgentQueue: () => ({ model, queue }),
  };
});
vi.mock("@/plugins", async (importOriginal) => {
  const { ComposerPill } = await import("@/plugins/composer-pill-items/kit");
  return {
    ...(await importOriginal<typeof PluginsModule>()),
    PluginComposerPillItems: ({ holds }: { holds: string }) => (
      <View testID={`plugin-${holds}`}>
        <ComposerPill icon="Inbox" label={holds} onPress={noop} />
      </View>
    ),
  };
});
// The real one needs the whole workspace screen, for the pages it opens.
vi.mock("@/subagents/track", () => ({
  SubagentsTrack: () => <Text testID="subagents">subagents</Text>,
}));

const PANE = {
  workspace: workspaceRef(HOST, "workspace-1"),
  tabId: "tab-1",
  paneId: "pane-1",
} as PaneContextValue;
const TARGET = { kind: "agent", agentId: AGENT } as const;

const QUESTION = {
  id: "q1",
  label: "Q1",
  title: "Second post",
  body: "",
  pick: null,
  askedAt: "2026-12-01T00:00:00.000Z",
};
const DAY = new Date("2026-12-01T00:00:00.000Z");
const CHAT = {
  serverId: HOST,
  id: AGENT,
  provider: "claude",
  status: "running",
  turn: { phase: "idle", cancellationRequestId: null },
  createdAt: DAY,
  updatedAt: DAY,
  lastActivityAt: DAY,
  lastUserMessageAt: null,
  capabilities: {},
  availableModes: [],
  pendingPermissions: [],
  title: "Posts",
  cwd: "/repo",
  workspaceId: "workspace-1",
  parentAgentId: null,
  labels: {},
  openQuestions: [QUESTION],
  backgroundWork: { count: 1, runningCount: 1 },
} as unknown as Agent;

const topics = (unread: boolean) =>
  useSideTopicsStore.getState().setHost({
    serverId: HOST,
    status: "offline",
    error: null,
    topics: [
      {
        id: "topic",
        agentId: AGENT,
        title: "Why so slow",
        status: "open",
        copy: "live",
        answering: false,
        copyMadeAt: null,
        sourceTurnsSince: 0,
        unread,
        movedToAgentId: null,
        entries: [],
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ],
  });

const hostHas = (features: { sideTopics: boolean }) =>
  useSessionStore.getState().updateSessionServerInfo(HOST, {
    serverId: HOST,
    hostname: "Host",
    version: "0.23.0",
    features: { ...features, agentMessageQueue: true, agentQueueControls: true },
  });

beforeEach(() => {
  const store = useSessionStore.getState();
  store.initializeSession(HOST, {} as DaemonClient, 1);
  hostHas({ sideTopics: true });
  store.setAgents(HOST, new Map([[AGENT, CHAT]]));
});
afterEach(() => {
  unmountFromApp();
  useSessionStore.getState().clearSession(HOST);
});

const PILLS = {
  parent: "composer-parent-agent-pill",
  question: "open-questions-pill",
  "plugin that asks": "plugin-asks",
  queue: "composer-queue-pill",
  work: "background-work",
  subagents: "subagents",
  "side topic": "btw-chip",
  plugin: "plugin-rest",
};

const textSize = (size: number) =>
  act(async () =>
    applyAppearance({
      uiFontFamily: "",
      monoFontFamily: "",
      uiBaseFontSize: size,
      contentFontSize: size,
      codeFontSize: DEFAULT_CODE_FONT_SIZE,
      contentMaxWidth: DEFAULT_CONTENT_MAX_WIDTH,
      syntaxTheme: "github",
      dotColors: DEFAULT_DOT_COLORS,
      moreLineSpace: false,
      biggerButtons: false,
    }),
  );
/** The button for earlier drafts, which stands at the end of the row on a phone. */
const EARLIER_DRAFTS = <View style={{ width: 32, height: 32 }} />;
const CHAT_MARGIN = { paddingHorizontal: 16 };
/** The end of the row fades out while more pills are behind it. */
const FADE = 24;

async function rowOf(width: number, unread: boolean, parentAgentId: string | null = null) {
  await page.viewport(width, 792);
  topics(unread);
  await mountInApp(
    <PaneProvider value={PANE} target={TARGET}>
      <QueueMessageBoxProvider>
        <View style={CHAT_MARGIN}>
          <ComposerStatusLine trailing={parentAgentId ? EARLIER_DRAFTS : null}>
            <AgentTracks agentId={AGENT} parentAgentId={parentAgentId} />
          </ComposerStatusLine>
        </View>
      </QueueMessageBoxProvider>
    </PaneProvider>,
  );
  await expect.poll(() => find("composer-queue-pill")).not.toBeNull();
  return Object.entries(PILLS)
    .filter(([name]) => name !== "parent" || parentAgentId)
    .map(([name, testID]) => ({ name, left: find(testID)?.getBoundingClientRect().left ?? -1 }))
    .sort((a, b) => a.left - b.left)
    .map(({ name }) => name);
}

const ORDER = [
  "queue",
  "question",
  "plugin that asks",
  "work",
  "subagents",
  "side topic",
  "plugin",
];

it("puts his queue first, then what waits for him, then what runs, then the rest", async () => {
  for (const width of [360, 1280]) expect(await rowOf(width, false)).toEqual(ORDER);
});

it("puts the way back to the main agent before all of them, with his queue next to it", async () => {
  const parent = { ...CHAT, id: "manager", title: "Bible Instead: manager" };
  useSessionStore.getState().setAgents(
    HOST,
    new Map([
      [AGENT, CHAT],
      ["manager", parent],
    ]),
  );
  onTestFinished(() => textSize(15));
  for (const width of [360, 1280]) {
    expect(await rowOf(width, false, "manager")).toEqual(["parent", ...ORDER]);
    await textSize(18);
    const row = find("composer-track-scroll")!.getBoundingClientRect();
    expect(find("composer-parent-agent-pill")!.getBoundingClientRect().left).toBeGreaterThanOrEqual(
      row.left,
    );
    expect(find("composer-queue-pill")!.getBoundingClientRect().right).toBeLessThanOrEqual(
      row.right - FADE,
    );
  }
});

it("puts a side topic right after his queue while its answer is unread", async () => {
  expect(await rowOf(360, true)).toEqual([
    "queue",
    "side topic",
    ...ORDER.filter((n) => n !== "queue" && n !== "side topic"),
  ]);
});

it("says it short on a phone, where the pills share the row, and in full on a wide window", async () => {
  await rowOf(360, false);
  await expect.poll(() => find("open-questions-pill")?.textContent).toBe("1 question");
  expect(find("btw-chip")?.textContent).toBe("By the way · 1");
  expect(find("btw-chip")?.getAttribute("aria-label")).toBe("By the way · 1 topic");
  await rowOf(1280, false);
  expect(find("open-questions-pill")?.textContent).toBe("1 open question · Q1");
  expect(find("btw-chip")?.textContent).toBe("By the way · 1 topic");
});

it("draws a plugin's pill like the others in a phone's row", async () => {
  await rowOf(360, false);
  const pills = [...find("composer-track-scroll")!.querySelectorAll('[role="button"]')];
  expect(pills.map((pill) => pill.textContent)).toContain("asks");
  expect(new Set(pills.map((pill) => getComputedStyle(pill).borderTopWidth))).toEqual(
    new Set(["0px"]),
  );
});

it("says it in full on a phone too while the pill is alone in the row", async () => {
  await page.viewport(360, 792);
  topics(false);
  await mountInApp(
    <ComposerStatusLine trailing={null}>
      <ComposerTrackBar>
        <SideTopicsChip serverId={HOST} agentId={AGENT} onPress={noop}>
          {null}
        </SideTopicsChip>
      </ComposerTrackBar>
    </ComposerStatusLine>,
  );
  expect(find("btw-chip")?.textContent).toBe("By the way · 1 topic");
});

it("keeps an open list open when side topics arrive, get an answer or are read", async () => {
  hostHas({ sideTopics: false });
  await rowOf(1280, false);
  const pill = find("background-work");
  await press("background-work");
  await expect.poll(() => find("background-work-panel")).not.toBeNull();
  for (const change of [
    () => hostHas({ sideTopics: true }),
    () => topics(true),
    () => topics(false),
  ]) {
    await act(async () => change());
    expect(find("btw-chip")).not.toBeNull();
    expect(find("background-work")).toBe(pill);
    expect(find("background-work-panel")).not.toBeNull();
  }
});

it("says that a plugin's card crashed, and why in the list", async () => {
  await rowOf(1280, false);
  expect(find("plugin-card-failed")).toBeNull();
  const chat = `${HOST}:${AGENT}`;
  await act(async () => {
    cardFailed({ chat, id: "posts/card", plugin: "posts", error: "first try" });
    cardFailed({ chat, id: "posts/card", plugin: "posts", error: "boom" });
  });
  expect(find("plugin-card-failed")?.textContent).toBe("Plugin card failed");
  await press("plugin-card-failed");
  await expect.poll(() => document.body.textContent).toContain("posts: boom");
  expect(document.body.textContent).not.toContain("first try");
  await act(async () => forgetCardFailure(chat, "posts/card"));
  expect(find("plugin-card-failed")).toBeNull();
});
