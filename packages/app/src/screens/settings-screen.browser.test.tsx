import { act } from "react";
import type { QueryClient } from "@tanstack/react-query";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  constantFrom,
  integer,
  stringMatching,
} from "fast-check";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import SettingsScreen from "@/screens/settings-screen";
import { dropSettingsEdit } from "@/settings-edits";
import { find, mountInApp, typeInto, unmountFromApp } from "@/test/mount-in-app";
import {
  clearProjectSession,
  createFakeClient,
  PROJECT_ID,
  REPO_ROOT,
  seedProjectSession,
  SERVER_ID,
  setProjectHostStatus,
} from "@/test/project-settings-host";
import { SETTINGS_SECTION_SLUGS } from "@/utils/host-routes";

const router = vi.hoisted(() => ({ opened: [] as unknown[] }));
const navigation = vi.hoisted(() => ({
  isFocused: () => true,
  addListener: () => () => {},
  dispatch: () => {},
  getParent: () => undefined,
  getState: () => ({ routes: [], index: 0 }),
}));

vi.mock("expo-router", async (importActual) => ({
  ...(await importActual<typeof import("expo-router")>()),
  useRouter: () => ({
    push: (route: unknown) => router.opened.push(route),
    replace: (route: unknown) => router.opened.push(route),
  }),
  useNavigation: () => navigation,
}));
vi.mock("expo-router/react-navigation", async (importActual) => ({
  ...(await importActual<typeof import("expo-router/react-navigation")>()),
  usePreventRemove: () => {},
}));

const PROJECT_VIEW = { kind: "project", serverId: SERVER_ID, projectId: PROJECT_ID } as const;
const SECTION_VIEWS = SETTINGS_SECTION_SLUGS.map(
  (section) => ({ kind: "section", section }) as const,
);
const SECTION_TITLES = {
  general: "General",
  hosts: "Hosts",
  appearance: "Appearance",
  sidebar: "Sidebar",
  chat: "Chat & panes",
  shortcuts: "Shortcuts",
  notifications: "Notifications",
  about: "About",
};
const SHORTCUTS_VIEW = { kind: "section", section: "shortcuts" } as const;
const NOOP = () => {};

let queryClient: QueryClient;
let fileVersion = 1;

afterEach(() => {
  unmountFromApp();
  clearProjectSession();
  vi.restoreAllMocks();
});

async function openProjectPage(scripts: Record<string, { command: string }> = {}): Promise<void> {
  unmountFromApp();
  clearProjectSession();
  dropSettingsEdit(`project-config::${SERVER_ID}::${REPO_ROOT}`);
  router.opened.length = 0;
  const { client } = createFakeClient({
    readProjectConfigImpl: async () => ({
      ok: true,
      requestId: "req-1",
      repoRoot: REPO_ROOT,
      config: { scripts },
      revision: { mtimeMs: fileVersion, size: 2 },
    }),
  });
  seedProjectSession({ client });
  queryClient = await mountInApp(<SettingsScreen view={PROJECT_VIEW} onContentLayout={NOOP} />, {
    navigation,
  });
  await expect.poll(readSetup).not.toBeNull();
}

function readSetup(): string | null {
  return find<HTMLTextAreaElement>("worktree-setup-input")?.value ?? null;
}

const MEANWHILE = {
  "opens another settings page": async () => {
    await act(async () => find("settings-section-appearance")?.click());
  },
  "opens another page of the host": async () => {
    await act(async () => find("settings-host-section-providers")?.click());
  },
  "loses the host for a moment": async () => {
    setProjectHostStatus("offline");
    await expect.poll(readSetup).toBeNull();
    setProjectHostStatus("online");
    await expect.poll(readSetup).not.toBeNull();
  },
  "gets a newer paseo.json from the host": async () => {
    fileVersion += 1;
    await act(() => queryClient.invalidateQueries({ queryKey: ["project-config"] }));
  },
} as const;

it("rule: what he types on a project page stays until he saves it or throws it away", async () => {
  await page.viewport(1200, 800);
  const confirm = vi.spyOn(window, "confirm");
  await assertProperty(
    asyncProperty(
      stringMatching(/^[a-z][a-z ]{0,20}$/),
      array(constantFrom(...(Object.keys(MEANWHILE) as (keyof typeof MEANWHILE)[])), {
        minLength: 1,
        maxLength: 4,
      }),
      async (typed, events) => {
        confirm.mockReset().mockReturnValue(false);
        await openProjectPage();
        await typeInto(find<HTMLTextAreaElement>("worktree-setup-input"), typed);

        for (const event of events) await MEANWHILE[event]();

        const triedToLeave = events.filter((event) => event.startsWith("opens")).length;
        expect(readSetup()).toBe(typed);
        expect(confirm).toHaveBeenCalledTimes(triedToLeave);
        expect(router.opened).toEqual([]);

        confirm.mockReturnValue(true);
        await MEANWHILE["opens another settings page"]();
        expect(router.opened).toHaveLength(1);
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);

it("rule: Save on a project page is on screen without scrolling, however long the page is", async () => {
  await assertProperty(
    asyncProperty(
      constantFrom(390, 820, 1440),
      integer({ min: 500, max: 1000 }),
      integer({ min: 0, max: 30 }),
      async (width, height, scriptCount) => {
        await page.viewport(width, height);
        await openProjectPage(
          Object.fromEntries(
            Array.from({ length: scriptCount }, (_, index) => [
              `script-${index}`,
              { command: "npm test" },
            ]),
          ),
        );
        const save = find("save-button")?.getBoundingClientRect();
        expect(save?.height ?? 0).toBeGreaterThan(0);
        expect(save?.top ?? -1).toBeGreaterThanOrEqual(0);
        expect(save?.bottom ?? Infinity).toBeLessThanOrEqual(window.innerHeight);
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);

/** The text of a settings page without its title. */
function readUnderTitle(title: string): string {
  const shown = find("settings-detail-scroll-body") ?? document.body;
  return shown.innerText.replace(title, "").trim();
}

it("rule: a settings page a link opens says something under its title, with or without a keyboard", async () => {
  await assertProperty(
    asyncProperty(
      constantFrom(...SECTION_VIEWS),
      boolean(),
      constantFrom(390, 820, 1440),
      async (view, hasKeyboard, width) => {
        await page.viewport(width, 800);
        await mountInApp(<SettingsScreen view={view} onContentLayout={NOOP} />, {
          navigation,
          keyboard: hasKeyboard ? "attached" : "none",
        });
        await expect.poll(() => readUnderTitle(SECTION_TITLES[view.section])).not.toBe("");
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);

it("says to connect a keyboard on the Shortcuts page of a phone", async () => {
  await page.viewport(390, 800);
  await mountInApp(<SettingsScreen view={SHORTCUTS_VIEW} onContentLayout={NOOP} />, { navigation });
  await expect.poll(() => readUnderTitle("Shortcuts")).toBe("Connect a keyboard to see shortcuts.");
});
