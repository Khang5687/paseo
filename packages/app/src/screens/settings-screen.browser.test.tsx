import { act } from "react";
import type { QueryClient } from "@tanstack/react-query";
import {
  array,
  assert as assertProperty,
  asyncProperty,
  boolean,
  constantFrom,
  integer,
  oneof,
  option,
  string,
  stringMatching,
} from "fast-check";
import { afterEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import SettingsScreen from "@/screens/settings-screen";
import { dropSettingsEdit } from "@/settings-edits";
import { closePage, find, mountInApp, press, typeInto, unmountFromApp } from "@/test/mount-in-app";
import {
  clearProjectSession,
  createFakeClient,
  PROJECT_ID,
  REPO_ROOT,
  seedProjectSession,
  SERVER_ID,
} from "@/test/project-settings-host";
import { SETTINGS_SECTION_SLUGS } from "@/utils/host-routes";

const router = vi.hoisted(() => ({ opened: [] as unknown[] }));
/** Whether Android Back and the iPhone swipe are held back until he answered. */
const phoneBack = vi.hoisted(() => ({ isHeld: false }));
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
  usePreventRemove: (isHeld: boolean) => {
    phoneBack.isHeld = isHeld;
  },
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
let connection: ReturnType<typeof createFakeClient>["connection"];
let fileVersion = 1;
let setupOnDisk: string[] = [];
let write: (request: { config: unknown }) => Promise<unknown> = () => new Promise(() => {});

afterEach(async () => {
  unmountFromApp();
  await clearProjectSession();
  vi.restoreAllMocks();
});

async function openProjectPage(scripts: Record<string, { command: string }> = {}): Promise<void> {
  dropSettingsEdit(`project-config::${SERVER_ID}::${REPO_ROOT}`);
  setupOnDisk = [];
  await showProjectPage(scripts);
}

async function showProjectPage(scripts: Record<string, { command: string }> = {}): Promise<void> {
  unmountFromApp();
  await clearProjectSession();
  router.opened.length = 0;
  const host = createFakeClient({
    readProjectConfigImpl: async () => ({
      ok: true,
      requestId: "req-1",
      repoRoot: REPO_ROOT,
      config: { scripts, worktree: { setup: setupOnDisk } },
      revision: { mtimeMs: fileVersion, size: 2 },
    }),
  });
  connection = host.connection;
  Object.assign(host.client, {
    writeProjectConfig: (request: { config: unknown }) => write(request),
  });
  await seedProjectSession({ client: host.client });
  queryClient = await mountInApp(<SettingsScreen view={PROJECT_VIEW} onContentLayout={NOOP} />, {
    navigation,
  });
  await expect.poll(readSetup).not.toBeNull();
}

function readSetup(): string | null {
  return find<HTMLTextAreaElement>("worktree-setup-input")?.value ?? null;
}

/** Save waits while the computer is away. */
function isSaveOff(): boolean {
  return find("save-button")?.getAttribute("aria-disabled") === "true";
}

const MEANWHILE = {
  "opens another settings page": async () => {
    await act(async () => find("settings-section-appearance")?.click());
  },
  "opens another page of the host": async () => {
    await act(async () => find("settings-host-section-providers")?.click());
  },
  "loses the host for a moment": async () => {
    act(() => connection.disconnect());
    await expect.poll(isSaveOff).toBe(true);
    act(() => connection.reconnect());
    await expect.poll(isSaveOff).toBe(false);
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
      oneof(
        stringMatching(/^[a-z][a-z ]{0,20}$/),
        constantFrom(
          "npm ci\n\nnpm run build",
          "chạy thử rồi mới dọn 🙂",
          "npm test && ".repeat(200),
        ),
      ),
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
        expect(phoneBack.isHeld).toBe(true);

        confirm.mockReturnValue(true);
        await MEANWHILE["opens another settings page"]();
        expect(router.opened).toHaveLength(1);
        expect(phoneBack.isHeld).toBe(false);
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);

it("rule: Save on a project page is on screen without scrolling, however long the page is", async () => {
  await assertProperty(
    asyncProperty(
      integer({ min: 320, max: 1700 }),
      integer({ min: 500, max: 1000 }),
      array(string({ unit: "grapheme", maxLength: 200, size: "max" }), {
        maxLength: 30,
        size: "max",
      }),
      async (width, height, names) => {
        await page.viewport(width, height);
        await openProjectPage(
          Object.fromEntries(
            names.map((name, index) => [`${index} ${name}`, { command: `npm run ${name}` }]),
          ),
        );
        const save = find("save-button")?.getBoundingClientRect();
        expect(save?.height ?? 0).toBeGreaterThan(0);
        expect(save?.top ?? -1).toBeGreaterThanOrEqual(0);
        expect(save?.bottom ?? Infinity).toBeLessThanOrEqual(window.innerHeight);
        expect(save?.left ?? -1).toBeGreaterThanOrEqual(0);
        expect(save?.right ?? Infinity).toBeLessThanOrEqual(window.innerWidth);
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);

const SAVE_ENDS = {
  "is stored": async ({ config }: { config: unknown }) => {
    fileVersion += 1;
    setupOnDisk = [(config as { worktree: { setup: string | string[] } }).worktree.setup].flat();
    return {
      ok: true,
      requestId: "write",
      repoRoot: REPO_ROOT,
      config,
      revision: { mtimeMs: fileVersion, size: 2 },
    };
  },
  "is refused": async () => ({
    ok: false,
    requestId: "write",
    repoRoot: REPO_ROOT,
    error: { code: "write_failed" },
  }),
  "is lost on the way": async () => {
    throw new Error("Host disconnected");
  },
} as const;

/** Presses Save. The computer answers only when the returned function is called. */
async function startSave(end: keyof typeof SAVE_ENDS): Promise<() => Promise<void>> {
  const answer = Promise.withResolvers<void>();
  write = async (request) => {
    await answer.promise;
    return SAVE_ENDS[end](request);
  };
  await press("save-button");
  return () =>
    act(async () => {
      answer.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

const line = oneof(
  stringMatching(/^[a-z][a-z ]{0,20}[a-z]$/),
  constantFrom("chạy thử rồi mới dọn 🙂", "npm ci\nnpm run build"),
);

it("rule: on a project page only the words the computer stored stop being unsaved, whatever he does while Save runs", async () => {
  await page.viewport(1200, 800);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  await assertProperty(
    asyncProperty(
      line,
      option(line),
      boolean(),
      constantFrom(...(Object.keys(SAVE_ENDS) as (keyof typeof SAVE_ENDS)[])),
      async (sent, typedAfter, leaves, end) => {
        confirm.mockClear();
        await openProjectPage();
        await typeInto(find<HTMLTextAreaElement>("worktree-setup-input"), sent);
        const finishSave = await startSave(end);
        const words = typedAfter ?? sent;
        await typeInto(find<HTMLTextAreaElement>("worktree-setup-input"), words);
        if (leaves) {
          await MEANWHILE["opens another settings page"]();
          expect(router.opened).toHaveLength(1);
          expect(confirm).toHaveBeenCalledTimes(words === sent ? 0 : 1);
          closePage();
        }
        await finishSave();

        const failed = end !== "is stored";
        if (leaves) {
          // The page and its red box are gone, so the app itself says it.
          await expect
            .poll(() => document.body.innerText.includes("Couldn't save paseo.json"))
            .toBe(failed);
          await showProjectPage();
        } else {
          await expect.poll(() => find("write-failed-callout") !== null).toBe(failed);
        }
        const kept = leaves ? sent : words;
        const isUnsaved = failed || kept !== sent;
        expect(readSetup()).toBe(kept);
        await expect
          .poll(() => find("project-settings-unsaved")?.textContent)
          .toBe(isUnsaved ? "Changes are not saved yet" : "");

        confirm.mockClear();
        await MEANWHILE["opens another settings page"]();
        expect(confirm).toHaveBeenCalledTimes(isUnsaved ? 1 : 0);
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);

it("asks nothing when he leaves while Save runs, and shows the saved words after", async () => {
  await page.viewport(1200, 800);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(true);
  await openProjectPage();
  await typeInto(find<HTMLTextAreaElement>("worktree-setup-input"), "npm ci");
  const finishSave = await startSave("is stored");
  await MEANWHILE["opens another settings page"]();
  unmountFromApp();
  await finishSave();
  await showProjectPage();

  expect(confirm).not.toHaveBeenCalled();
  expect(readSetup()).toBe("npm ci");
  expect(find("project-settings-unsaved")?.textContent).toBe("");
});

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
