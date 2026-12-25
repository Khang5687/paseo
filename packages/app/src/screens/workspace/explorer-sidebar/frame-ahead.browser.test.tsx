import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Dimensions } from "react-native";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { useRetainedPanelOpensNext } from "@/components/retained-panel";
import { MobilePanelsProvider } from "@/mobile-panels/provider";
import { ShellLayoutProvider } from "@/shell-layout/provider";
import { ViewportProvider } from "@/shell-layout/viewport-provider";
import { usePanelStore } from "@/stores/panel-store";
import { useSessionStore } from "@/stores/session-store";
import { ExplorerFrame } from "./frame";
import { makeShellIntent } from "./testing";
import { OPENS_NEXT_DELAY_MS } from "./use-opens-next";

// Only a phone app builds the closed drawer ahead.
vi.mock("@/constants/platform", async (original) => ({
  ...(await original<typeof import("@/constants/platform")>()),
  isNative: true,
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const HOST = "srv-ahead";

let root: Root | null = null;
let container: HTMLDivElement | null = null;

function Content() {
  return <span data-testid="content">{useRetainedPanelOpensNext() ? "ready" : "waits"}</span>;
}

const content = () => document.querySelector('[data-testid="content"]')?.textContent ?? null;

async function show({ isWorkspaceActive }: { isWorkspaceActive: boolean }) {
  await act(async () => {
    root?.render(
      <ViewportProvider>
        <ShellLayoutProvider intent={makeShellIntent()} reconcileOverlayStore={false}>
          <MobilePanelsProvider>
            <ExplorerFrame
              serverId={HOST}
              isWorkspaceActive={isWorkspaceActive}
              persistenceKey="ws-ahead"
            >
              <Content />
            </ExplorerFrame>
          </MobilePanelsProvider>
        </ShellLayoutProvider>
      </ViewportProvider>,
    );
  });
}

/** Longer than the wait after which a drawer is kept ready. */
const pass = () =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, OPENS_NEXT_DELAY_MS + 300)));

const listWorkspaces = () =>
  act(async () => {
    useSessionStore.getState().setHasHydratedWorkspaces(HOST, true);
  });

beforeEach(async () => {
  await page.viewport(390, 600);
  await expect.poll(() => Dimensions.get("window").width).toBe(390);
  usePanelStore.getState().showMobileAgent();
  useSessionStore.getState().initializeSession(HOST, null, 0);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  useSessionStore.getState().clearSession(HOST);
});

it("keeps a closed drawer ready only once the host has listed the workspace", async () => {
  await show({ isWorkspaceActive: true });
  await expect.poll(content).toBe("waits");
  await pass();
  expect(content()).toBe("waits");

  await listWorkspaces();
  await expect.poll(content, { timeout: 5000 }).toBe("ready");
});

it("does not keep the drawer of a workspace that is not on screen ready", async () => {
  await listWorkspaces();
  await show({ isWorkspaceActive: false });
  await expect.poll(content).toBe("waits");
  await pass();
  expect(content()).toBe("waits");

  await show({ isWorkspaceActive: true });
  await expect.poll(content, { timeout: 5000 }).toBe("ready");
  await show({ isWorkspaceActive: false });
  await expect.poll(content, { timeout: 5000 }).toBe("waits");
});
