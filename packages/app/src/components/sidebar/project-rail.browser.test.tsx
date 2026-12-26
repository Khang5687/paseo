import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  constantFrom,
  integer,
  record,
} from "fast-check";
import { act } from "react";
import { Text } from "react-native";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import {
  SidebarModelProvider,
  useSidebarDisplayModel,
} from "@/components/sidebar/workspaces/model";
import { NO_VISITS } from "@/navigation/visit-history/model";
import { useVisitStore } from "@/navigation/visit-history/store";
import { usePanelStore } from "@/stores/panel-store";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import { useSidebarViewStore } from "@/stores/sidebar-view-store";
import { find, mountInApp, unmountFromApp } from "@/test/mount-in-app";
import { seedHosts } from "@/test/seed-hosts";
import { seedRuntimeWorkspaces } from "@/test/seed-session";
import { WindowChromeProvider } from "@/utils/desktop-window";
import { SidebarProjectChipRow, SidebarProjectRailLayout } from "./project-strip";

const route = vi.hoisted(() => ({ pathname: "/", opened: [] as string[] }));
vi.mock("@/navigation/workspace-route-navigation", async (importActual) => ({
  ...(await importActual<typeof import("@/navigation/workspace-route-navigation")>()),
  navigateToRootPage: (_name: string, pathname: string) => route.opened.push(pathname),
}));
vi.mock("expo-router", async (importActual) => ({
  ...(await importActual<typeof import("expo-router")>()),
  usePathname: () => route.pathname,
}));

const SERVER_ID = "srv-rail";
const PROJECT_IDS = ["prj-paseo", "prj-fretz", "prj-bible"];
const PAGES = ["/needs-you", "/", "/spend", "/notes", "/h/srv-rail/workspace/ws-paseo"];

const initialPanels = usePanelStore.getState();

afterEach(() => {
  unmountFromApp();
  usePanelStore.setState(initialPanels, true);
  useVisitStore.setState(NO_VISITS);
  useSidebarViewStore.setState({ hostFilters: [], projectFilters: [] });
  seedHosts([]);
});

function makeWorkspace(
  projectId: string,
  patch: Partial<WorkspaceDescriptor> = {},
): WorkspaceDescriptor {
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
    ...patch,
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
/** The owner's word for the color of "asks you", as the browser writes it. */
const PURPLE = "rgb(168, 85, 247)";

let listQuietCount = 0;
/** What the "More" of the chat list counts. */
function ListQuietCount() {
  listQuietCount = useSidebarDisplayModel().listQuietCount;
  return null;
}

/** The buttons that carry the mark of where he is. */
async function openPicker(
  picker: Picker,
  pathname: string,
  workspaces = PROJECT_IDS.map((id) => makeWorkspace(id)),
  onMac: WorkspaceDescriptor[] = [],
) {
  const { width, height, testID, show } = PICKER[picker];
  await page.viewport(width, height);
  route.pathname = pathname;
  const online = {
    client: {
      listLabels: async () => ({ labels: [] }),
      listProjects: async () => ({ projects: [] }),
      listWorkspaces: async () => ({ workspaces: [] }),
    } as never,
    features: {},
  };
  const computers = [{ serverId: SERVER_ID, label: "Local", chats: workspaces }];
  if (onMac.length > 0) computers.push({ serverId: "srv-mac", label: "Mac", chats: onMac });
  seedHosts(computers.map(({ serverId, label }) => ({ serverId, label, online })));
  act(() => {
    for (const { serverId, chats } of computers) {
      seedRuntimeWorkspaces(serverId, new Map(chats.map((entry) => [entry.id, entry])));
      useSessionStore.getState().setHasHydratedWorkspaces(serverId, true);
    }
  });
  await mountInApp(
    <WindowChromeProvider>
      <SidebarModelProvider active keyboardNavigationActive={false}>
        {show()}
        <ListQuietCount />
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

it("rule: Needs you closes the list that lies over the page, and leaves a list beside it", async () => {
  await assertProperty(
    asyncProperty(
      constantFrom<Picker>("rail", "chips"),
      constantFrom("over the page", "beside the page"),
      boolean(),
      async (picker, list, onNeedsYou) => {
        await openPicker(picker, onNeedsYou ? "/needs-you" : "/");
        act(() => {
          useVisitStore.setState({
            ...NO_VISITS,
            current: onNeedsYou ? { kind: "needs-you" } : null,
          });
          const panels = usePanelStore.getState();
          if (list === "over the page") panels.showMobileAgentList();
          else panels.openDesktopAgentList();
        });
        const docked = usePanelStore.getState().desktop.agentListOpen;
        route.opened = [];
        act(() => find(`${PICKER[picker].testID}-needs-you`)!.click());
        expect(usePanelStore.getState().mobilePanel.target).toBe("agent");
        expect(usePanelStore.getState().desktop.agentListOpen).toBe(docked);
        expect(route.opened).toEqual(onNeedsYou ? [] : ["/needs-you"]);
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);

it("names the computer of two projects with one name and one folder", async () => {
  const twin = { projectDisplayName: "site", projectRootPath: "/repo/site" };
  await openPicker(
    "chips",
    "/",
    [makeWorkspace("prj-site-here", twin)],
    [makeWorkspace("prj-site-there", twin)],
  );
  const names = [...document.querySelectorAll('[data-testid^="sidebar-project-chip-item-"]')].map(
    (chip) => chip.getAttribute("aria-label"),
  );
  expect(names.toSorted()).toEqual(["site · Local", "site · Mac"]);
});

it("rule: no button of the rail or the chips sits inside another one", async () => {
  const CONTROLS = ["button", "tab", "link", "menuitem"].map((role) => `[role="${role}"]`);
  const CONTROL = ["button", "a[href]", ...CONTROLS].join(", ");
  await assertProperty(
    asyncProperty(
      constantFrom<Picker>("rail", "chips"),
      constantFrom(...PAGES),
      integer({ min: 2, max: 9 }),
      async (picker, pathname, count) => {
        const projects = Array.from({ length: count }, (_, index) =>
          makeWorkspace(`prj-n${index}`),
        );
        await openPicker(picker, pathname, projects);
        const controls = [...document.querySelectorAll<HTMLElement>(CONTROL)];
        const nested = controls.filter((control) => control.parentElement?.closest(CONTROL));
        expect(nested.map((control) => control.outerHTML.slice(0, 200))).toEqual([]);
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);

/** New chats for each run: the app keeps what it knows of a chat it has seen. */
let run = 0;

it("rule: the number on Needs you is purple, like the mark of every chat that asks him something", async () => {
  await assertProperty(
    asyncProperty(
      constantFrom<Picker>("rail", "chips"),
      array(boolean(), { minLength: 1, maxLength: 12 }).filter((asks) => asks.includes(true)),
      async (picker, asks) => {
        run += 1;
        const workspaces = asks.map((isAsking, index) =>
          makeWorkspace(`prj-${run}-${index}`, {
            id: `ws-${run}-${index}`,
            status: isAsking ? "needs_input" : "done",
          }),
        );
        // One more, because there is no strip with only one project.
        await openPicker(picker, "/", [...workspaces, makeWorkspace("prj-paseo")]);
        const count = () =>
          find(picker === "rail" ? "sidebar-needs-you-count" : "sidebar-needs-you-chip-count");
        await expect.poll(() => count()?.textContent).toBe(`${asks.filter(Boolean).length}`);
        expect(getComputedStyle(count()!).backgroundColor).toBe(PURPLE);
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);

const chatsOfProject = (chats: { daysAgo: number; background: boolean }[], project: number) =>
  chats.map(({ daysAgo, background }, index) =>
    makeWorkspace(`prj-${run}-${project}`, {
      id: `ws-${run}-${project}-${index}`,
      background,
      lastUserMessageAt: new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000 - 60_000),
    }),
  );

it("rule: More counts the same quiet projects over the chips as under the chat list", async () => {
  const chat = record({ daysAgo: integer({ min: 0, max: 9 }), background: boolean() });
  await assertProperty(
    asyncProperty(
      array(array(chat, { minLength: 1, maxLength: 3 }), { minLength: 2, maxLength: 7 }),
      boolean(),
      async (projects, showBackground) => {
        useSidebarViewStore.setState({ showBackground, groupMode: "project" });
        run += 1;
        const workspaces = projects.flatMap(chatsOfProject);
        // Two busy ones, so there is a row of chips whatever the others are.
        await openPicker("chips", "/", [
          ...workspaces,
          makeWorkspace("prj-paseo", { lastUserMessageAt: new Date() }),
          makeWorkspace("prj-fretz", { lastUserMessageAt: new Date() }),
        ]);
        const more = find("sidebar-project-chip-more")?.textContent ?? "0";
        expect(Number(/\d+/.exec(more)?.[0])).toBe(listQuietCount);
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);

it.each<Picker>(["rail", "chips"])(
  "marks only Needs you on the Needs you page: %s",
  async (picker) => {
    expect(await openPicker(picker, "/needs-you")).toEqual({ needsYou: true, all: false });
  },
);
