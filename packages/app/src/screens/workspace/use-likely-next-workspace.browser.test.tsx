import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RetainedPanel } from "@/components/retained-panel";
import { reportNativeUserActivity } from "@/hooks/native-user-activity";
import { createSettledPanelStore, SettledPanelContext } from "@/mobile-panels/settled-panel";
import { useVisitStore } from "@/navigation/visit-history/store";
import { getHostRuntimeStore } from "@/runtime/host-runtime";
import { getLastWorkspaceSelection } from "@/stores/navigation-active-workspace-store";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import { FOCUSED_PANE_PLACEMENT, useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import { workspaceRef, type WorkspaceRef } from "@/workspace/ref";
import { useLikelyNextWorkspace } from "./use-likely-next-workspace";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const SERVER_ID = "srv-next";
const OPEN = workspaceRef(SERVER_ID, "open");
const WAITING = workspaceRef(SERVER_ID, "waiting");
const NEVER_OPENED = workspaceRef(SERVER_ID, "never-opened");

function descriptor(
  { workspaceId }: WorkspaceRef,
  waitsSince: number | null,
): [string, WorkspaceDescriptor] {
  return [
    workspaceId,
    {
      id: workspaceId,
      name: workspaceId,
      projectId: null,
      projectDisplayName: null,
      projectRootPath: null,
      projectKind: null,
      workspaceKind: "directory",
      workspaceDirectory: `/work/${workspaceId}`,
      status: waitsSince === null ? "done" : "attention",
      statusEnteredAt: waitsSince === null ? null : new Date(waitsSince),
      createdAt: null,
      lastUserMessageAt: null,
      archivingAt: null,
      diffStat: null,
      scripts: [],
    },
  ];
}

function openAgentTab({ key, workspaceId }: WorkspaceRef) {
  useWorkspaceLayoutStore.getState().openTab({
    workspaceKey: key,
    target: { kind: "agent", agentId: `agent-${workspaceId}` },
    intent: "new",
    placement: FOCUSED_PANE_PLACEMENT,
  });
}

const settledPanel = createSettledPanelStore({ target: "agent", revision: 0 });
const RETAINED: ReadonlySet<string> = new Set([OPEN.key]);
let root: Root;
let container: HTMLDivElement;

/** The deck, with a text box in place of a chat. */
function Deck({ active }: { active: WorkspaceRef }) {
  const likelyNext = useLikelyNextWorkspace({
    isEnabled: true,
    activeSelection: active,
    retainedKeys: RETAINED,
  });
  if (!likelyNext) return null;
  const { workspace, isLaidOut } = likelyNext;
  return (
    <RetainedPanel
      active={workspace === active}
      isLaidOut={isLaidOut}
      testID={`deck-${workspace.workspaceId}`}
    >
      <textarea data-testid="box" />
    </RetainedPanel>
  );
}

const render = (active: WorkspaceRef = OPEN) =>
  act(() =>
    root.render(
      <SettledPanelContext value={settledPanel}>
        <Deck active={active} />
      </SettledPanelContext>,
    ),
  );
const showPanel = (target: "agent" | "agent-list") =>
  act(() => settledPanel.setState(({ revision }) => ({ target, revision: revision + 1 })));
const pause = (ms: number) => act(() => new Promise((resolve) => setTimeout(resolve, ms)));
const built = () =>
  [...container.querySelectorAll("[data-testid^=deck-]")].map((entry) =>
    entry.getAttribute("data-testid"),
  );

beforeEach(() => {
  vi.spyOn(getHostRuntimeStore(), "prepareAgentTimeline").mockResolvedValue();
  const sessions = useSessionStore.getState();
  sessions.initializeSession(SERVER_ID, null);
  sessions.setWorkspaces(
    SERVER_ID,
    new Map([descriptor(OPEN, null), descriptor(WAITING, 1000), descriptor(NEVER_OPENED, 2000)]),
  );
  useWorkspaceLayoutStore.setState({ layoutByWorkspace: {} });
  openAgentTab(OPEN);
  openAgentTab(WAITING);
  settledPanel.setState({ target: "agent", revision: 0 });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  useSessionStore.getState().clearSession(SERVER_ID);
  vi.restoreAllMocks();
});

describe("useLikelyNextWorkspace", () => {
  it("builds the waiting chat hidden once the list is open, and nothing else changes", async () => {
    const before = {
      session: useSessionStore.getState().sessions[SERVER_ID],
      layouts: useWorkspaceLayoutStore.getState().layoutByWorkspace,
      visits: useVisitStore.getState(),
      last: getLastWorkspaceSelection(),
    };
    render();
    await pause(900);
    expect(built()).toEqual([]);

    showPanel("agent-list");
    await vi.waitFor(() => expect(built()).toEqual(["deck-waiting"]));

    // It is laid out for the lists in it, but no eye, finger or screen reader finds it.
    const box = container.querySelector<HTMLElement>("[data-testid=box]")!;
    const panel = container.querySelector<HTMLElement>("[data-testid=deck-waiting]")!;
    expect(box.offsetWidth).toBeGreaterThan(0);
    expect(panel.checkVisibility({ opacityProperty: true })).toBe(false);
    expect(getComputedStyle(panel).pointerEvents).toBe("none");
    expect(panel.getAttribute("aria-hidden")).toBe("true");

    // Then its layout goes too, and no keyboard reaches it either.
    await vi.waitFor(() => expect(box.checkVisibility()).toBe(false), { timeout: 3000 });
    box.focus();
    expect(document.activeElement).not.toBe(box);

    // Still waiting for the user, still unopened, still not the chat a restart comes back to.
    expect(useSessionStore.getState().sessions[SERVER_ID]).toBe(before.session);
    expect(useWorkspaceLayoutStore.getState().layoutByWorkspace).toBe(before.layouts);
    expect(useVisitStore.getState()).toBe(before.visits);
    expect(getLastWorkspaceSelection()).toBe(before.last);
  });

  it("waits while the user touches the screen", async () => {
    render();
    showPanel("agent-list");
    for (let touch = 0; touch < 8; touch += 1) {
      await pause(150);
      act(() => reportNativeUserActivity());
    }
    expect(built()).toEqual([]);
    await vi.waitFor(() => expect(built()).toEqual(["deck-waiting"]));
  });

  it("hands the workspace over when the user opens it", async () => {
    render();
    showPanel("agent-list");
    await vi.waitFor(() => expect(built()).toEqual(["deck-waiting"]));
    render(WAITING);
    // From here the deck keeps it as the open one.
    expect(built()).toEqual([]);
  });
});
