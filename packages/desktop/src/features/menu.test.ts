import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildApplicationMenuTemplate,
  buildTerminalContextMenuTemplate,
  reloadActiveBrowserOrWindow,
  runEditCommand,
  setupApplicationMenu,
} from "./menu.js";

const electron = vi.hoisted(() => ({
  quit: vi.fn(),
  templates: [] as Electron.MenuItemConstructorOptions[][],
}));

vi.mock("electron", () => ({
  app: { name: "Paseo", quit: electron.quit, on: vi.fn() },
  BrowserWindow: vi.fn(),
  ipcMain: { handle: vi.fn() },
  Menu: {
    buildFromTemplate: (template: Electron.MenuItemConstructorOptions[]) => {
      electron.templates.push(template);
      return template;
    },
    setApplicationMenu: vi.fn(),
  },
  webContents: { fromId: () => null, getAllWebContents: () => [] },
}));

it.runIf(process.platform !== "darwin")("keeps the Window > Close action without Ctrl+W", () => {
  const template = buildApplicationMenuTemplate(
    { onNewWindow: () => {}, onQuitShortcut: null },
    false,
  );
  const windowMenu = template.find((item) => item.label === "Window");
  const closeItem = windowMenu?.submenu?.find((item) => item.role === "close");

  expect(closeItem).toMatchObject({ role: "close", accelerator: "", registerAccelerator: false });
});

class FakeWebContents {
  public readonly reloads: string[] = [];

  public constructor(public readonly id: number) {}

  public isLoadingMainFrame(): boolean {
    return false;
  }

  public stop(): void {
    this.reloads.push("stop");
  }

  public reload(): void {
    this.reloads.push("reload");
  }

  public reloadIgnoringCache(): void {
    this.reloads.push("force-reload");
  }
}

class BrowserReloads {
  public readonly firstWindow = { webContents: new FakeWebContents(101) };
  public readonly secondWindow = { webContents: new FakeWebContents(202) };
  public readonly firstBrowser = new FakeWebContents(11);
  public readonly secondBrowser = new FakeWebContents(22);
  public readonly resolvedHostWindowIds: number[] = [];

  public activeBrowserForHostWindow(hostWebContentsId: number): FakeWebContents | null {
    this.resolvedHostWindowIds.push(hostWebContentsId);
    return hostWebContentsId === 101 ? this.firstBrowser : this.secondBrowser;
  }
}

describe("reloadActiveBrowserOrWindow", () => {
  it("reloads only the active browser belonging to the supplied window", () => {
    const browserReloads = new BrowserReloads();

    reloadActiveBrowserOrWindow({
      win: browserReloads.firstWindow,
      getActiveBrowserContentsForHostWindow:
        browserReloads.activeBrowserForHostWindow.bind(browserReloads),
    });

    expect(browserReloads.resolvedHostWindowIds).toEqual([101]);
    expect(browserReloads.firstBrowser.reloads).toEqual(["reload"]);
    expect(browserReloads.secondBrowser.reloads).toEqual([]);
    expect(browserReloads.firstWindow.webContents.reloads).toEqual([]);
  });

  it("force reloads only the active browser belonging to the supplied window", () => {
    const browserReloads = new BrowserReloads();

    reloadActiveBrowserOrWindow({
      win: browserReloads.secondWindow,
      getActiveBrowserContentsForHostWindow:
        browserReloads.activeBrowserForHostWindow.bind(browserReloads),
      ignoreCache: true,
    });

    expect(browserReloads.resolvedHostWindowIds).toEqual([202]);
    expect(browserReloads.firstBrowser.reloads).toEqual([]);
    expect(browserReloads.secondBrowser.reloads).toEqual(["force-reload"]);
    expect(browserReloads.secondWindow.webContents.reloads).toEqual([]);
  });
});

describe("buildTerminalContextMenuTemplate", () => {
  it("keeps the Copy / Paste / Select All menu when the renderer sends no Add note label", () => {
    const template = buildTerminalContextMenuTemplate(
      { kind: "terminal", hasSelection: true },
      () => {},
    );

    expect(template.map((item) => item.label ?? item.type)).toEqual([
      "Copy",
      "Paste",
      "separator",
      "Select All",
    ]);
  });

  it("adds the renderer's Add note item and reports it when clicked", () => {
    const actions: string[] = [];
    const template = buildTerminalContextMenuTemplate(
      { kind: "terminal", hasSelection: true, addNoteLabel: "Add note" },
      (action) => actions.push(action),
    );

    expect(template.map((item) => item.label ?? item.type)).toEqual([
      "Copy",
      "Add note",
      "Paste",
      "separator",
      "Select All",
    ]);
    const addNote = template.find((item) => item.label === "Add note");
    (addNote?.click as (() => void) | undefined)?.();
    expect(actions).toEqual(["add-note"]);
  });
});

describe("macOS Quit menu item", () => {
  const originalPlatform = process.platform;

  afterEach(() => {
    Object.defineProperty(process, "platform", { value: originalPlatform });
    electron.quit.mockReset();
    electron.templates.length = 0;
  });

  function quitItemFor(onQuitShortcut: (() => void) | null) {
    Object.defineProperty(process, "platform", { value: "darwin" });
    setupApplicationMenu({ onNewWindow: () => {}, onQuitShortcut });
    const appMenu = electron.templates.at(-1)?.[0]
      ?.submenu as Electron.MenuItemConstructorOptions[];
    const quit = appMenu.find((item) => item.accelerator === "Command+Q");
    if (!quit?.click) throw new Error("No Cmd+Q item in the app menu");
    const click = quit.click;
    return (triggeredByAccelerator: boolean) =>
      click({} as Electron.MenuItem, undefined, {
        triggeredByAccelerator,
      } as Electron.KeyboardEvent);
  }

  it("routes the Cmd+Q accelerator to the quit confirmation instead of quitting", () => {
    const confirmations: string[] = [];
    const pressQuit = quitItemFor(() => confirmations.push("confirm"));

    pressQuit(true);

    expect(confirmations).toEqual(["confirm"]);
    expect(electron.quit).not.toHaveBeenCalled();
  });

  it("quits immediately when the item is clicked with the mouse", () => {
    const confirmations: string[] = [];
    const pressQuit = quitItemFor(() => confirmations.push("confirm"));

    pressQuit(false);

    expect(confirmations).toEqual([]);
    expect(electron.quit).toHaveBeenCalledTimes(1);
  });
});

describe("runEditCommand", () => {
  class FakeContents {
    public readonly edits: string[] = [];

    public constructor(public readonly id: number) {}

    public undo(): void {
      this.edits.push("undo");
    }

    public redo(): void {
      this.edits.push("redo");
    }
  }

  it("leaves Undo and Redo to the app when an editor in it takes the command", async () => {
    const host = new FakeContents(101);
    const asked: string[] = [];
    const askApp = (command: string) => {
      asked.push(command);
      return Promise.resolve(true);
    };

    await runEditCommand({ hostContents: host, focusedContents: host, command: "undo", askApp });
    await runEditCommand({ hostContents: host, focusedContents: null, command: "redo", askApp });

    expect(asked).toEqual(["undo", "redo"]);
    expect(host.edits).toEqual([]);
  });

  it("keeps Chromium's own command for a text field or frame the app does not take", async () => {
    const host = new FakeContents(101);

    await runEditCommand({
      hostContents: host,
      focusedContents: host,
      command: "undo",
      askApp: () => Promise.resolve(false),
    });

    expect(host.edits).toEqual(["undo"]);
  });

  it("undoes inside a browser page that has focus without asking the app", async () => {
    const host = new FakeContents(101);
    const page = new FakeContents(11);
    const asked: string[] = [];

    await runEditCommand({
      hostContents: host,
      focusedContents: page,
      command: "redo",
      askApp: (command) => {
        asked.push(command);
        return Promise.resolve(true);
      },
    });

    expect(page.edits).toEqual(["redo"]);
    expect(asked).toEqual([]);
  });

  it("offers Undo and Redo as menu items the app handles", () => {
    const template = buildApplicationMenuTemplate({ onNewWindow: () => {} }, false);
    const editMenu = template.find((item) => item.label === "Edit");
    const items = Array.isArray(editMenu?.submenu) ? editMenu.submenu : [];

    expect(items.slice(0, 2).map((item) => item.label)).toEqual(["Undo", "Redo"]);
  });
});
