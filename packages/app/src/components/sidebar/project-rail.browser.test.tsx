import { assert as assertProperty, asyncProperty, constantFrom } from "fast-check";
import { act } from "react";
import { Text } from "react-native";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { SidebarModelProvider } from "@/components/sidebar/workspaces/model";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import { useSidebarViewStore } from "@/stores/sidebar-view-store";
import { find, mountInApp, unmountFromApp } from "@/test/mount-in-app";
import { seedHosts } from "@/test/seed-hosts";
import { seedRuntimeWorkspaces } from "@/test/seed-session";
import { WindowChromeProvider } from "@/utils/desktop-window";
import { SidebarProjectChipRow, SidebarProjectRailLayout } from "./project-strip";

const route = vi.hoisted(() => ({ pathname: "/" }));
vi.mock("expo-router", async (importActual) => ({
  ...(await importActual<typeof import("expo-router")>()),
  usePathname: () => route.pathname,
}));

const SERVER_ID = "srv-rail";
const PROJECT_IDS = ["prj-paseo", "prj-fretz", "prj-bible"];
const PAGES = ["/needs-you", "/", "/spend", "/notes", "/h/srv-rail/workspace/ws-paseo"];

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

/** Where he picks a project: the rail beside the chats, or the row of chips on a phone. */
const PICKER = {
  rail: {
    width: 1180,
    height: 820,
    testID: "sidebar-project-rail",
    show: () => (
      <SidebarProjectRailLayout>
        <Text>chats</Text>
      </SidebarProjectRailLayout>
    ),
  },
  chips: {
    width: 390,
    height: 844,
    testID: "sidebar-project-chip",
    show: () => <SidebarProjectChipRow />,
  },
} as const;
type Picker = keyof typeof PICKER;

/** The buttons that carry the mark of where he is. */
async function openPicker(picker: Picker, pathname: string) {
  const { width, height, testID, show } = PICKER[picker];
  await page.viewport(width, height);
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
        {show()}
      </SidebarModelProvider>
    </WindowChromeProvider>,
  );
  await expect.poll(() => find(`${testID}-all`)).not.toBeNull();
  const plain = document.querySelector<HTMLElement>(`[data-testid^="${testID}-item-"]`)?.dataset
    .testid;
  if (!plain) throw new Error("No project is on screen");
  return {
    needsYou: isMarked(`${testID}-needs-you`, plain),
    all: isMarked(`${testID}-all`, plain),
  };
}

/** A button is marked when its ring has another colour than the button of a project he did not pick. */
function isMarked(testID: string, plainTestID: string): boolean {
  const [ring, plain] = [testID, plainTestID].map((id) => {
    const button = find(id);
    if (!button) throw new Error(`${id} is not on screen`);
    return getComputedStyle(button).borderTopColor;
  });
  return ring !== plain;
}

it("rule: the rail and the phone's chips mark Needs you or All, whichever he is on, never both", async () => {
  await assertProperty(
    asyncProperty(
      constantFrom<Picker>("rail", "chips"),
      constantFrom(...PAGES),
      async (picker, pathname) => {
        expect(await openPicker(picker, pathname)).toEqual({
          needsYou: pathname === "/needs-you",
          all: pathname !== "/needs-you",
        });
      },
    ),
    { numRuns: 40 },
  );
}, 60_000);

it.each<Picker>(["rail", "chips"])(
  "marks only Needs you on the Needs you page: %s",
  async (picker) => {
    expect(await openPicker(picker, "/needs-you")).toEqual({ needsYou: true, all: false });
  },
);
