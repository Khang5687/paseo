import {
  array,
  assert as assertProperty,
  boolean,
  constant,
  constantFrom,
  double,
  integer,
  oneof,
  property,
  record,
  string,
} from "fast-check";
import { describe, expect, it, test } from "vitest";
import {
  clampDesktopDrawerHeight,
  DESKTOP_CHAT_MIN_HEIGHT,
  DESKTOP_DRAWER_MIN_HEIGHT,
  drawerTabLabels,
  lastPrintedLine,
  neighborDrawerTerminalId,
  PHONE_DRAWER_BAR_HEIGHT,
  phoneDrawerSnapHeight,
  resolveActiveDrawerTerminalId,
  resolveDrawerToggle,
  resolveShownPhoneDrawerSnap,
  selectChatTerminals,
  settlePhoneDrawerDrag,
  type DrawerTerminal,
  type PhoneDrawerSnap,
} from "./model";

const touch = oneof(
  record({ kind: constant("keyboard" as const), up: boolean() }),
  record({ kind: constant("focus" as const), terminal: boolean() }),
  // Where the finger lets the sheet go, from the bottom of its room to the top, and how fast.
  record({
    kind: constant("drag" as const),
    share: double({ min: 0, max: 1, noNaN: true }),
    velocityY: constantFrom(0, 0, 0, -1500, 1500),
  }),
);

test("rule: with the keyboard up the phone's terminal is a bar or the whole room, and the split comes back after it", () => {
  assertProperty(
    property(
      integer({ min: 300, max: 1000 }),
      integer({ min: 0, max: 90 }),
      array(touch, { minLength: 1, maxLength: 12 }),
      (containerHeight, topInset, touches) => {
        const space = { containerHeight, topInset };
        const room = containerHeight - topInset;
        let snap: PhoneDrawerSnap = "half";
        let keyboardOpen = false;
        let drawerFocused = false;
        const shown = () => resolveShownPhoneDrawerSnap({ snap, keyboardOpen, drawerFocused });

        for (const step of touches) {
          if (step.kind === "keyboard") keyboardOpen = step.up;
          else if (step.kind === "focus") drawerFocused = step.terminal;
          else {
            const from = shown();
            if (from === "chat") continue;
            const lowest = PHONE_DRAWER_BAR_HEIGHT;
            const height = lowest + (room - lowest) * step.share;
            const { velocityY } = step;
            snap = settlePhoneDrawerDrag({ from, height, velocityY, space, keyboardOpen });
            if (velocityY === 0) {
              // It stays about where the finger left it.
              const half = keyboardOpen ? room - lowest : room / 2;
              const moved = Math.abs(phoneDrawerSnapHeight(snap, space) - height);
              expect(moved).toBeLessThanOrEqual(half / 2 + lowest);
            } else if (velocityY < 0) {
              expect(phoneDrawerSnapHeight(snap, space)).toBeGreaterThanOrEqual(
                phoneDrawerSnapHeight(from, space),
              );
            }
          }
          const height = phoneDrawerSnapHeight(shown(), space);
          expect(height).toBeLessThanOrEqual(room);
          if (keyboardOpen) expect([PHONE_DRAWER_BAR_HEIGHT, room]).toContain(height);
          // The side he types in is the one he sees.
          if (keyboardOpen && snap === "half") expect(height === room).toBe(drawerFocused);
          if (!keyboardOpen) expect(shown()).toBe(snap);
        }
      },
    ),
  );
});

function terminal(id: string, ownerAgentId: string | null, createdAt: string | null) {
  return { id, name: id, title: id, ownerAgentId, createdAt } as DrawerTerminal;
}

const fallback = (index: number) => `Terminal ${index + 1}`;
const named = (name: string, title?: string) => ({ id: name, name, title }) as DrawerTerminal;

function expectNamesApart(terminals: readonly { name: string; title: string | undefined }[]) {
  const labels = drawerTabLabels(
    terminals.map(({ name, title }) => named(name, title)),
    fallback,
  );
  expect(new Set(labels).size).toBe(terminals.length);
  expect(labels.filter((label) => label.includes("[run ") || label === "")).toEqual([]);
}

describe("drawer tab names", () => {
  it("rule: no two terminals of a chat have the same tab name, and none shows its run's id", () => {
    const run = " [run 0123456789abcdef-x1y2]";
    assertProperty(
      property(
        array(
          record({
            name: oneof(
              constantFrom("Terminal 1", `npm test${run}`, `npm test 2${run}`, ""),
              string(),
            ),
            title: oneof(
              constant(undefined),
              constantFrom("~/git/app", "/home/me/git/app", "me@host: ~/git/app", "~", "npm test"),
              string(),
            ),
          }),
          { maxLength: 8 },
        ),
        expectNamesApart,
      ),
    );
  });

  it("calls an idle terminal by its command, else its folder, and a running one by its program", () => {
    const run = "npm test [run 0123456789abcdef-x1y2]";
    expect(
      drawerTabLabels(
        [
          named(run, "~/git/app"),
          named(run, "me@host: ~/git/app"),
          named("Terminal 3", "~/git/app"),
          named("Terminal 4", "~/git/app"),
          named("Terminal 5", "vim notes.md"),
          named("My build", "~/git/app"),
          named("Terminal 7"),
        ],
        fallback,
      ),
    ).toEqual(["npm test", "npm test 2", "app", "app 2", "vim notes.md", "My build", "Terminal 7"]);
  });
});

describe("chat terminal drawer model", () => {
  it("shows only the chat's own terminals, oldest first, so tabs keep their places", () => {
    const terminals = [
      terminal("c", "agent-a", "2026-01-03T00:00:00Z"),
      terminal("tab", null, "2026-01-01T00:00:00Z"),
      terminal("a", "agent-a", "2026-01-01T00:00:00Z"),
      terminal("other", "agent-b", "2026-01-02T00:00:00Z"),
      terminal("b", "agent-a", "2026-01-02T00:00:00Z"),
    ];

    expect(selectChatTerminals(terminals, "agent-a").map((entry) => entry.id)).toEqual([
      "a",
      "b",
      "c",
    ]);
  });

  it("keeps the remembered terminal while it lives and falls back to the newest one", () => {
    const terminals = [terminal("a", "agent-a", null), terminal("b", "agent-a", null)];

    expect(resolveActiveDrawerTerminalId(terminals, "a")).toBe("a");
    expect(resolveActiveDrawerTerminalId(terminals, "killed")).toBe("b");
    expect(resolveActiveDrawerTerminalId([], "a")).toBeNull();
  });

  it("swipes to the next or previous tab and stops at the ends", () => {
    const terminals = ["a", "b", "c"].map((id) => terminal(id, "agent-a", null));

    expect(neighborDrawerTerminalId(terminals, "b", 1)).toBe("c");
    expect(neighborDrawerTerminalId(terminals, "b", -1)).toBe("a");
    expect(neighborDrawerTerminalId(terminals, "c", 1)).toBeNull();
    expect(neighborDrawerTerminalId(terminals, "a", -1)).toBeNull();
  });

  it("toggles like VS Code: open, then focus, then close", () => {
    expect(resolveDrawerToggle({ open: false, focused: false })).toBe("open");
    expect(resolveDrawerToggle({ open: true, focused: false })).toBe("focus");
    expect(resolveDrawerToggle({ open: true, focused: true })).toBe("close");
  });

  it("keeps a resized desktop drawer between its minimum and the chat's minimum", () => {
    expect(clampDesktopDrawerHeight(10, 800)).toBe(DESKTOP_DRAWER_MIN_HEIGHT);
    expect(clampDesktopDrawerHeight(790, 800)).toBe(800 - DESKTOP_CHAT_MIN_HEIGHT);
    expect(clampDesktopDrawerHeight(300.4, 800)).toBe(300);
  });

  it("settles a slow phone drag on the nearest snap", () => {
    const space = { containerHeight: 800, topInset: 0 };
    const settle = (height: number) =>
      settlePhoneDrawerDrag({ from: "half", height, velocityY: 0, space, keyboardOpen: false });

    expect(settle(PHONE_DRAWER_BAR_HEIGHT + 20)).toBe("bar");
    expect(settle(420)).toBe("half");
    expect(settle(760)).toBe("full");
  });

  it("moves a flicked phone sheet one snap from where the drag started", () => {
    const space = { containerHeight: 800, topInset: 0 };
    const flick = (from: "bar" | "half" | "full", height: number, velocityY: number) =>
      settlePhoneDrawerDrag({ from, height, velocityY, space, keyboardOpen: false });

    expect(flick("half", 390, -1200)).toBe("full");
    expect(flick("half", 410, 1200)).toBe("bar");
    expect(flick("bar", 44, 1200)).toBe("bar");
  });

  it("stops the phone sheet under the floating header", () => {
    // The pane runs under the 60-point header; a full sheet that filled the pane hid its tabs.
    const space = { containerHeight: 800, topInset: 60 };

    expect(phoneDrawerSnapHeight("full", space)).toBe(740);
    expect(phoneDrawerSnapHeight("half", space)).toBe(370);
    expect(
      settlePhoneDrawerDrag({
        from: "half",
        height: 735,
        velocityY: 0,
        space,
        keyboardOpen: false,
      }),
    ).toBe("full");
  });

  it("never shows the half split with the keyboard up", () => {
    const shown = (snap: "bar" | "half" | "full" | "chat", drawerFocused: boolean) =>
      resolveShownPhoneDrawerSnap({ snap, keyboardOpen: true, drawerFocused });

    // Typing in the terminal fills the screen with it; typing in the composer folds it away.
    expect(shown("half", true)).toBe("full");
    expect(shown("half", false)).toBe("bar");
    expect(shown("bar", true)).toBe("bar");
    expect(shown("chat", true)).toBe("chat");
    // The stored snap is untouched, so the split returns once the keyboard closes.
    expect(
      resolveShownPhoneDrawerSnap({ snap: "half", keyboardOpen: false, drawerFocused: true }),
    ).toBe("half");
  });

  it("drags between the bar and full screen while the keyboard is up", () => {
    const space = { containerHeight: 800, topInset: 60 };
    const settle = (from: "bar" | "full", height: number, velocityY: number) =>
      settlePhoneDrawerDrag({ from, height, velocityY, space, keyboardOpen: true });

    expect(settle("full", 420, 0)).toBe("full");
    expect(settle("full", 300, 0)).toBe("bar");
    expect(settle("full", 600, 1200)).toBe("bar");
    expect(settle("bar", 100, -1200)).toBe("full");
  });

  it("shows the last line with text in the thin bar", () => {
    expect(lastPrintedLine(["$ npm test", "  12 passed  ", "", "   "])).toBe("12 passed");
    expect(lastPrintedLine(["", ""])).toBe("");
  });
});
