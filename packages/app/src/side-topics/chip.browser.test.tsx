import React, { act, useRef } from "react";
import { createRoot } from "react-dom/client";
import { Text, View } from "react-native";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ComposerStatusLine } from "@/composer/status-line";
import { ComposerTrackBar, ComposerTrackPill } from "@/composer/tracks";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { useSessionStore } from "@/stores/session-store";
import { SideTopicsChip } from "./chip";
import type { SideTopic } from "./model";
import { useSideTopicsStore } from "./store";

const SERVER_ID = "host-a";
const AGENT_ID = "chat-1";
/** A 390 px phone's row, without the composer's side padding. */
const PHONE_ROW = { width: 366 };
/** Stands in for the "Restore draft" pill, which takes its width from the row. */
const RESTORE_DRAFT = { width: 118, height: 20 };
const RESTORE_DRAFT_PILL = <View style={RESTORE_DRAFT} />;

const cleanups: Array<() => void> = [];

// App sources compile against the classic JSX runtime, which expects React on the global.
beforeEach(() => vi.stubGlobal("React", React));

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function topic(unread: boolean): SideTopic {
  return {
    id: "t1",
    agentId: AGENT_ID,
    title: "Why so slow",
    status: "open",
    copy: "live",
    answering: false,
    copyMadeAt: null,
    sourceTurnsSince: 0,
    unread,
    movedToAgentId: null,
    entries: [],
    createdAt: "2026-12-11T10:00:00.000Z",
    updatedAt: "2026-12-11T10:00:00.000Z",
  };
}

function seedTopic(unread: boolean): void {
  useSideTopicsStore.getState().setHost({
    serverId: SERVER_ID,
    status: "offline",
    topics: [topic(unread)],
    error: null,
  });
}

function noop() {}

function PhoneRow({ pills }: { pills: number }) {
  const viewportRef = useRef(null);
  return (
    <View style={PHONE_ROW}>
      <ComposerStatusLine trailing={RESTORE_DRAFT_PILL}>
        <ComposerTrackBar trackViewportRef={viewportRef}>
          <SideTopicsChip serverId={SERVER_ID} agentId={AGENT_ID} onPress={noop}>
            {Array.from({ length: pills }, (_, index) => (
              <ComposerTrackPill
                key={index}
                testID={`other-pill-${index}`}
                segments={[{ bucket: "needs_input", text: "3 open questions · Strip icons" }]}
                panelTitle="Open questions"
              >
                <Text>panel</Text>
              </ComposerTrackPill>
            ))}
          </SideTopicsChip>
        </ComposerTrackBar>
      </ComposerStatusLine>
    </View>
  );
}

function mountRow(pills: number): HTMLElement {
  useSessionStore.getState().initializeSession(SERVER_ID, null, 0);
  useSessionStore.getState().updateSessionServerInfo(SERVER_ID, {
    serverId: SERVER_ID,
    hostname: "Local",
    version: "0.21.0",
    features: { sideTopics: true },
  });
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() =>
    root.render(
      <CoreRegistriesProvider>
        <PhoneRow pills={pills} />
      </CoreRegistriesProvider>,
    ),
  );
  cleanups.push(() => {
    act(() => root.unmount());
    container.remove();
  });
  return container;
}

function box(container: HTMLElement, testID: string): DOMRect {
  const element = container.querySelector(`[data-testid="${testID}"]`);
  if (!element) throw new Error(`${testID} did not render`);
  return element.getBoundingClientRect();
}

it("rule: while an answer is unread the chip is on screen, however many pills stand in the row", () => {
  seedTopic(true);
  for (const pills of [0, 1, 2, 4]) {
    const container = mountRow(pills);
    const row = box(container, "composer-track-scroll");
    const chip = box(container, "btw-chip");
    expect({ pills, left: chip.left >= row.left, right: chip.right <= row.right }).toEqual({
      pills,
      left: true,
      right: true,
    });
  }
});

it("follows the pills that ask for the owner once the answer is read", () => {
  seedTopic(true);
  const container = mountRow(2);
  expect(box(container, "btw-chip").left).toBeLessThan(box(container, "other-pill-0").left);

  act(() => seedTopic(false));

  expect(box(container, "btw-chip").left).toBeGreaterThan(box(container, "other-pill-1").left);
});
