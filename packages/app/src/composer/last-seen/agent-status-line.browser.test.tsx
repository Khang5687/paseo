import { assert as assertProperty, asyncProperty, boolean, shuffledSubarray } from "fast-check";
import { act, useRef } from "react";
import { StyleSheet, View } from "react-native";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { create } from "zustand";
import { ComposerTrackBar } from "@/composer/tracks";
import { pluginRegistry } from "@/plugins/registry";
import { AgentHeartbeatsTrack } from "@/schedules/agent-heartbeats-track";
import type { AggregatedSchedule } from "@/schedules/aggregated-schedules";
import { SideTopicsChip } from "@/side-topics/chip";
import { useSideTopicsStore } from "@/side-topics/store";
import { useSessionStore } from "@/stores/session-store";
import { find, mountInApp, unmountFromApp } from "@/test/mount-in-app";
import { AgentStatusLine } from "./agent-status-line";
import { useLastSeenStore } from "./store";

const HOST = "host-room";
const AGENT = "chat-1";

/** The host's schedules as the app has them: null until they arrive. */
const useSchedules = vi.hoisted(() => ({ store: null as unknown }));
vi.mock("@/hooks/use-schedules", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/hooks/use-schedules")>();
  const store = create<{ schedules: AggregatedSchedule[] | null }>(() => ({ schedules: null }));
  useSchedules.store = store;
  const useHostSchedules: typeof real.useHostSchedules = () => {
    const data = store((state) => state.schedules);
    return {
      loadState: data ? { status: "loaded", data } : { status: "loading" },
      hostWarnings: [],
      isError: false,
      error: null,
      refetch: () => {},
      isRefetching: false,
    };
  };
  return { ...real, useHostSchedules };
});
function setSchedules(schedules: AggregatedSchedule[] | null) {
  const store = useSchedules.store as { setState: (state: object) => void };
  store.setState({ schedules });
}

const HEARTBEAT: AggregatedSchedule = {
  id: "heartbeat",
  name: "Daily probe",
  prompt: "Check.",
  cadence: { type: "cron", expression: "0 8 * * *" },
  target: { type: "agent", agentId: AGENT },
  status: "active",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-01T00:00:00.000Z",
  nextRunAt: "2026-12-09T16:00:00.000Z",
  lastRunAt: null,
  pausedAt: null,
  expiresAt: null,
  maxRuns: null,
  serverId: HOST,
  serverName: "Host",
};
const TOPIC = {
  id: "topic",
  agentId: AGENT,
  title: "Why so slow",
  status: "open" as const,
  copy: "live" as const,
  answering: false,
  copyMadeAt: null,
  sourceTurnsSince: 0,
  unread: false,
  movedToAgentId: null,
  entries: [],
  createdAt: "2026-12-11T10:00:00.000Z",
  updatedAt: "2026-12-11T10:00:00.000Z",
};

interface Pills {
  heartbeat: boolean;
  topic: boolean;
}
type Arrival = "host" | "schedules" | "topics" | "plugins";
const ARRIVALS: Arrival[] = ["host", "schedules", "topics", "plugins"];

const topics = (status: "loading" | "online", hasTopic: boolean) =>
  useSideTopicsStore.getState().setHost({
    serverId: HOST,
    status,
    topics: hasTopic ? [TOPIC] : [],
    error: null,
  });

/** What a start of the app leaves: nothing from the host. */
function forgetHost() {
  useSessionStore.getState().clearSession(HOST);
  useSessionStore.getState().initializeSession(HOST, null, 0);
  setSchedules(null);
  topics("loading", false);
  pluginRegistry.setCatalogStatus(HOST, "loading");
}

function arrive(what: Arrival, { heartbeat, topic }: Pills) {
  if (what === "schedules") setSchedules(heartbeat ? [HEARTBEAT] : []);
  if (what === "topics") topics("online", topic);
  if (what === "plugins") pluginRegistry.setCatalogStatus(HOST, "ready");
  if (what === "host") {
    useSessionStore.getState().updateSessionServerInfo(HOST, {
      serverId: HOST,
      hostname: "Host",
      version: "0.23.0",
      features: { sideTopics: true },
    });
  }
}

function noop() {}

/** The phone's line on top of the message box. */
function PhoneComposer() {
  const viewportRef = useRef<View | null>(null);
  return (
    <View style={styles.dock}>
      <AgentStatusLine serverId={HOST} agentId={AGENT} trailing={null}>
        <ComposerTrackBar trackViewportRef={viewportRef}>
          <SideTopicsChip serverId={HOST} agentId={AGENT} onPress={noop}>
            <AgentHeartbeatsTrack serverId={HOST} agentId={AGENT} />
          </SideTopicsChip>
        </ComposerTrackBar>
      </AgentStatusLine>
      <View testID="message-box" style={styles.box} />
    </View>
  );
}

const styles = StyleSheet.create({
  dock: { paddingTop: 100, gap: 12 },
  box: { height: 60 },
});

const boxTop = () => find("message-box")!.getBoundingClientRect().top;

/** Starts the app on this chat; the host's answers come one by one. */
async function start(pills: Pills, order: Arrival[]): Promise<number[]> {
  await unmountFromApp();
  forgetHost();
  await mountInApp(<PhoneComposer />);
  await expect.poll(() => find("message-box")).not.toBeNull();
  const tops = [boxTop()];
  for (const what of order) {
    await act(async () => arrive(what, pills));
    tops.push(boxTop());
  }
  return tops;
}

beforeEach(() => page.viewport(390, 844));
afterEach(unmountFromApp);

it("rule: after a start the pills he left above the message box come back without moving it", async () => {
  await assertProperty(
    asyncProperty(
      boolean(),
      boolean(),
      shuffledSubarray(ARRIVALS, { minLength: ARRIVALS.length }),
      async (heartbeat, topic, order) => {
        useLastSeenStore.setState({ chats: {} });
        const before = await start({ heartbeat, topic }, ARRIVALS);
        const after = await start({ heartbeat, topic }, order);
        expect(new Set(after)).toEqual(new Set([before.at(-1)]));
      },
    ),
    { numRuns: 20 },
  );
}, 60_000);

it("gives the room back once the host says there is nothing left to show", async () => {
  useLastSeenStore.setState({ chats: {} });
  await start({ heartbeat: true, topic: false }, ARRIVALS);
  const tops = await start({ heartbeat: false, topic: false }, ARRIVALS);
  expect(tops[0]! - tops.at(-1)!).toBe(32);
  expect(new Set(await start({ heartbeat: false, topic: false }, ARRIVALS)).size).toBe(1);
});

it.each(ARRIVALS)("keeps the room as long as the %s may still bring a pill", async (last) => {
  useLastSeenStore.setState({ chats: {} });
  await start({ heartbeat: true, topic: false }, ARRIVALS);
  const others = ARRIVALS.filter((what) => what !== last);
  const tops = await start({ heartbeat: false, topic: false }, [...others, last]);
  const kept = tops[0]!;
  expect(tops).toEqual([kept, kept, kept, kept, kept - 32]);
});

it("takes no room once the only pill goes while the chat is open", async () => {
  useLastSeenStore.setState({ chats: {} });
  const tops = await start({ heartbeat: true, topic: false }, ARRIVALS);
  await act(async () => setSchedules([]));
  expect(tops.at(-1)! - boxTop()).toBe(32);
});
