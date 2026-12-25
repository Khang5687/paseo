import { assert as assertProperty, asyncProperty, constantFrom } from "fast-check";
import { act } from "react";
import { Text } from "react-native";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { SidebarModelProvider } from "@/components/sidebar/workspaces/model";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import { useSidebarViewStore } from "@/stores/sidebar-view-store";
import { find, mountInApp, unmountFromApp } from "@/test/mount-in-app";
import { seedHosts } from "@/test/seed-hosts";
import { seedRuntimeWorkspaces } from "@/test/seed-session";
import { WindowChromeProvider } from "@/utils/desktop-window";
import { SidebarProjectRailLayout } from "./project-strip";

const route = vi.hoisted(() => ({ pathname: "/" }));
vi.mock("expo-router", async (importActual) => ({
  ...(await importActual<typeof import("expo-router")>()),
  usePathname: () => route.pathname,
}));

const SERVER_ID = "srv-rail";
const PROJECT_IDS = ["prj-paseo", "prj-fretz", "prj-bible"];
const PAGES = ["/needs-you", "/", "/spend", "/notes", "/h/srv-rail/workspace/ws-paseo"];

beforeEach(() => page.viewport(1180, 820));
afterEach(() => {
  unmountFromApp();
  useSidebarViewStore.setState({ hostFilters: [], projectFilters: [] });
  seedHosts([]);
});

function makeWorkspace(projectId: string): WorkspaceDescriptor {
  const name = projectId.replace("prj-", "");
  return {
    createdAt: null,
    lastUserMessageAt: null,
    id: `ws-${name}`,
    projectId,
    projectDisplayName: name,
    projectRootPath: `/repo/${name}`,
    workspaceDirectory: `/repo/${name}`,
    projectKind: "git",
    workspaceKind: "local_checkout",
    name: "main",
    status: "done",
    statusEnteredAt: null,
    archivingAt: null,
    diffStat: null,
    scripts: [],
  };
}

async function openRail(pathname: string): Promise<void> {
  route.pathname = pathname;
  seedHosts([
    {
      serverId: SERVER_ID,
      label: "Local",
      online: {
        client: {
          listLabels: async () => ({ labels: [] }),
          listProjects: async () => ({ projects: [] }),
          listWorkspaces: async () => ({ workspaces: [] }),
        } as never,
        features: {},
      },
    },
  ]);
  act(() => {
    const workspaces = PROJECT_IDS.map(makeWorkspace);
    seedRuntimeWorkspaces(SERVER_ID, new Map(workspaces.map((entry) => [entry.id, entry])));
    useSessionStore.getState().setHasHydratedWorkspaces(SERVER_ID, true);
  });
  await mountInApp(
    <WindowChromeProvider>
      <SidebarModelProvider active keyboardNavigationActive={false}>
        <SidebarProjectRailLayout>
          <Text>chats</Text>
        </SidebarProjectRailLayout>
      </SidebarModelProvider>
    </WindowChromeProvider>,
  );
  await expect.poll(() => find("sidebar-project-rail-all")).not.toBeNull();
}

/** Whether a rail button has the coloured ring. */
function hasRing(testID: string): boolean {
  const button = find(testID);
  if (!button) throw new Error(`${testID} is not on screen`);
  return !["transparent", "rgba(0, 0, 0, 0)"].includes(getComputedStyle(button).borderTopColor);
}

it("rule: the rail rings Needs you or All, whichever he is on, never both", async () => {
  await assertProperty(
    asyncProperty(constantFrom(...PAGES), async (pathname) => {
      await openRail(pathname);
      expect({
        needsYou: hasRing("sidebar-project-rail-needs-you"),
        all: hasRing("sidebar-project-rail-all"),
      }).toEqual({ needsYou: pathname === "/needs-you", all: pathname !== "/needs-you" });
    }),
    { numRuns: 25 },
  );
}, 60_000);

it("rings only Needs you on the Needs you page", async () => {
  await openRail("/needs-you");
  expect(hasRing("sidebar-project-rail-needs-you")).toBe(true);
  expect(hasRing("sidebar-project-rail-all")).toBe(false);
});
