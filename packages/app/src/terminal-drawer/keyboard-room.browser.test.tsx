import { act, cleanup, render } from "@testing-library/react";
import { array, assert as assertProperty, asyncProperty, constantFrom } from "fast-check";
import React from "react";
import { View } from "react-native";
import { makeMutable } from "react-native-reanimated";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { KeyboardShiftContext } from "@/keyboard/shift/internal/context";
import { CompactViewportContext } from "@/shell-layout/viewport-context";
import { ChatTerminalDrawerHost } from "./chat-terminal-drawer";
import type { ChatTerminalDrawer } from "./use-chat-terminal-drawer";

vi.stubGlobal("React", React);

const { view } = vi.hoisted(() => ({ view: { maximized: false } }));
vi.mock("./use-chat-terminal-drawer", () => ({
  useChatTerminalDrawer: () =>
    ({
      key: "chat",
      view: { open: true, activeTerminalId: "t1", phoneSnap: "half", ...view },
      chat: { supported: true, terminals: [] },
      activeTerminalId: "t1",
    }) as unknown as ChatTerminalDrawer,
}));
vi.mock("./drawer-content", async () => {
  const native = await import("react-native");
  return { DrawerContent: () => <native.View testID="terminal" /> };
});
vi.mock("@/panels/pane-context", async (importActual) => ({
  ...(await importActual<typeof import("@/panels/pane-context")>()),
  usePaneContext: () => ({ workspace: { serverId: "srv", workspaceId: "ws" }, host: "main" }),
  usePaneFocus: () => ({ isInteractive: true }),
}));

/** What is left over the keyboard of an iPad on its side. */
const ROOM = { width: 1180, height: 374 };
const keyboard = {
  shift: makeMutable(0),
  rawHeight: makeMutable(0),
  layoutShift: makeMutable(0),
  isMoving: makeMutable(false),
  bottomInset: makeMutable(0),
};

function chatWithDrawer({ compact }: { compact: boolean }) {
  return (
    <CoreRegistriesProvider>
      <KeyboardShiftContext.Provider value={keyboard}>
        <CompactViewportContext.Provider value={compact}>
          <View style={ROOM}>
            <ChatTerminalDrawerHost agentId="agent-1">
              <View testID="chat" />
            </ChatTerminalDrawerHost>
          </View>
        </CompactViewportContext.Provider>
      </KeyboardShiftContext.Provider>
    </CoreRegistriesProvider>
  );
}

function show() {
  return render(chatWithDrawer({ compact: false }));
}

const drawerHeight = () =>
  document.querySelector('[data-testid="terminal-drawer"]')!.getBoundingClientRect().height;

function touch(testId: string) {
  const target = document.querySelector(`[data-testid="${testId}"]`)!;
  const point = new Touch({ identifier: 1, target, clientX: 1, clientY: 1 });
  act(() => {
    target.dispatchEvent(
      new TouchEvent("touchstart", { bubbles: true, touches: [point], changedTouches: [point] }),
    );
    target.dispatchEvent(new TouchEvent("touchend", { bubbles: true, changedTouches: [point] }));
  });
}

async function setKeyboard(height: number) {
  await act(async () => {
    keyboard.layoutShift.value = height;
    await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  });
}

beforeEach(async () => {
  view.maximized = false;
  await setKeyboard(0);
});
afterEach(cleanup);

it("rule: with the keyboard up the terminal he touched last fills the room, else the split stays", async () => {
  const steps = array(constantFrom("terminal", "chat", "keyboard up", "keyboard down"), {
    minLength: 1,
    maxLength: 6,
  });
  await assertProperty(
    asyncProperty(steps, async (taken) => {
      cleanup();
      await setKeyboard(0);
      show();
      await setKeyboard(0);
      const split = drawerHeight();
      expect(split).toBeLessThan(ROOM.height);
      let last = "chat";
      let up = false;
      for (const step of taken) {
        if (step === "terminal" || step === "chat") {
          touch(step);
          last = step;
        } else {
          up = step === "keyboard up";
          await setKeyboard(up ? 400 : 0);
        }
        await expect.poll(drawerHeight).toBe(up && last === "terminal" ? ROOM.height : split);
      }
    }),
  );
});

it("keeps the chat mounted when the window crosses the compact width, both ways", () => {
  const { rerender, getByTestId } = show();
  const chat = getByTestId("chat");
  rerender(chatWithDrawer({ compact: true }));
  expect(getByTestId("terminal-drawer-grabber")).toBeTruthy();
  expect(getByTestId("chat")).toBe(chat);
  rerender(chatWithDrawer({ compact: false }));
  expect(getByTestId("chat")).toBe(chat);
});

it("fills the room when he types in the terminal, and gives it back after", async () => {
  show();
  await setKeyboard(0);
  const split = drawerHeight();
  touch("terminal");
  await setKeyboard(400);
  await expect.poll(drawerHeight).toBe(ROOM.height);
  await setKeyboard(0);
  await expect.poll(drawerHeight).toBe(split);
});
