import React, { act, useMemo, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PaseoAgentBackgroundWorkItem } from "@getpaseo/client";
import { ActionRegistryProvider } from "@/actions";
import { createCoreRegistries } from "@/core-actions";
import { openExternalUrl } from "@/utils/open-external-url";
import { BackgroundWorkTrack, createHostBackgroundWorkModel } from "./index";

vi.mock("@/utils/open-external-url", () => ({ openExternalUrl: vi.fn() }));

// App sources compile against the classic JSX runtime, which expects React on the global.
beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
});

/**
 * The real track panel in a real browser: opening a row's details is a menu-engine page change,
 * which only the browser build exercises.
 */

const PR_URL = "https://github.com/waenhancerx/waenhancerx/pull/275";

const WATCH: PaseoAgentBackgroundWorkItem = {
  id: `daemon:change-request-watch:${PR_URL}`,
  kind: "monitor",
  description: "waenhancerx/waenhancerx #275",
  url: PR_URL,
  startedAt: "2026-11-30T00:00:00.000Z",
  outputTail: ['Check failed on abc123: "build"', "Checks passed on def456."],
  idle: true,
  canStop: true,
  stopToken: "stop-watch",
};

const HEARTBEAT: PaseoAgentBackgroundWorkItem = {
  id: "heartbeat:nightly",
  kind: "heartbeat",
  description: "Check the nightly build",
  startedAt: "2026-11-30T00:00:00.000Z",
  nextRunAt: "2099-01-01T09:00:00.000Z",
  canStop: true,
  stopToken: "stop-heartbeat",
};

const SHELL: PaseoAgentBackgroundWorkItem = {
  id: "shell-1",
  kind: "shell",
  description: "Build the app",
  command: "npm run build",
  startedAt: "2026-11-30T00:00:00.000Z",
  outputTail: ["compiling"],
  canStop: true,
  stopToken: "stop-shell",
};

function createModel(items: PaseoAgentBackgroundWorkItem[]) {
  const client = {
    getLastServerInfoMessage: () => ({
      features: { agentBackgroundWork: true, agentBackgroundWorkStop: true },
    }),
    stopAgentBackgroundWork: async () => {},
    listAgentBackgroundWork: async () => items,
    observeAgentBackgroundWork: () => ({
      subscribe: (observer: { snapshot(): void }) => {
        queueMicrotask(() => observer.snapshot());
      },
      release: async () => {},
    }),
  };
  return createHostBackgroundWorkModel("host", "agent", {
    getClient: () => client,
    subscribe: () => () => {},
  });
}

interface Mounted {
  root: Root;
  container: HTMLDivElement;
}

const mounted: Mounted[] = [];

async function mount(node: ReactNode): Promise<void> {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  // The details sheet registers its Escape through the action registry.
  const core = createCoreRegistries();
  await act(async () =>
    root.render(
      <ActionRegistryProvider actions={core.actions} scopes={core.scopes}>
        {node}
      </ActionRegistryProvider>,
    ),
  );
  mounted.push({ root, container });
}

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
});

function byTestID(testID: string): HTMLElement | null {
  return document.querySelector<HTMLElement>(`[data-testid="${testID}"]`);
}

async function click(element: Element): Promise<void> {
  await act(async () => {
    (element as HTMLElement).click();
  });
}

function Track({
  items,
  bucket = "running",
}: {
  items: PaseoAgentBackgroundWorkItem[];
  bucket?: "running" | "waiting";
}) {
  const model = useMemo(() => createModel(items), [items]);
  const summary = useMemo(() => ({ count: items.length, runningCount: 0 }), [items]);
  return <BackgroundWorkTrack model={model} summary={summary} bucket={bucket} />;
}

async function openRow(items: PaseoAgentBackgroundWorkItem[], rowId: string): Promise<void> {
  await mount(<Track items={items} />);
  await click(byTestID("background-work") as Element);
  await vi.waitFor(() => expect(byTestID(`background-work-row-${rowId}`)).not.toBeNull());
  await click(byTestID(`background-work-row-${rowId}`) as Element);
}

describe("background work rows", () => {
  it("opens a watched pull request's details with its link and the updates it delivered", async () => {
    await openRow([WATCH], WATCH.id);

    await vi.waitFor(() => expect(byTestID("background-work-details")).not.toBeNull());
    expect(byTestID("background-work-details-output")?.textContent).toBe(
      WATCH.outputTail?.join("\n"),
    );
    const link = byTestID("background-work-details-link");
    expect(link?.textContent).toBe(WATCH.description);

    await click(link as Element);

    expect(openExternalUrl).toHaveBeenCalledWith(PR_URL);
  });

  it("lists watches as watching, never as waiting on or running work", async () => {
    const second = { ...WATCH, id: `${WATCH.id}-2`, stopToken: "stop-watch-2" };
    await mount(<Track items={[WATCH, second]} bucket="waiting" />);

    await vi.waitFor(() =>
      expect(byTestID("background-work")?.textContent).toContain("Watching 2"),
    );
    expect(byTestID("background-work")?.textContent).not.toContain("Waiting");
    await click(byTestID("background-work") as Element);
    await vi.waitFor(() => expect(byTestID(`background-work-row-${WATCH.id}`)).not.toBeNull());
  });

  it("opens a scheduled heartbeat's details", async () => {
    await openRow([HEARTBEAT], HEARTBEAT.id);

    await vi.waitFor(() => expect(byTestID("background-work-details")).not.toBeNull());
    expect(byTestID("background-work-details")?.textContent).toContain(HEARTBEAT.description);
  });

  it("still opens a running shell's details with its command", async () => {
    await openRow([SHELL], SHELL.id);

    await vi.waitFor(() => expect(byTestID("background-work-details")).not.toBeNull());
    expect(byTestID("background-work-details")?.textContent).toContain("npm run build");
  });
});
