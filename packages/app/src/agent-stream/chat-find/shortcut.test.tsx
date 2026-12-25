/**
 * @vitest-environment jsdom
 */
import React, { act, useMemo, useRef, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, expect, it, vi } from "vitest";
import { ActionCover } from "@/actions";
import { createCoreRegistries } from "@/core-actions";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { useOverlayRegistration, type KeyboardFocusScope } from "@/keyboard";
import type { PaneFindHandle } from "@/pane-find";
import { createPaneFocusContextValue, PaneFocusProvider } from "@/panels/pane-context";
import { useChatFindShortcut } from "./shortcut";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
beforeEach(() => {
  vi.stubGlobal("React", React);
});

function Chat({ name, active, log }: { name: string; active: boolean; log: string[] }) {
  const model = useMemo(() => ({ open: () => log.push(`open ${name}`) }), [log, name]);
  const widget = useRef<PaneFindHandle>({ focus: () => log.push(`focus ${name}`), blur: () => {} });
  useChatFindShortcut({ model, widget, active });
  return null;
}

/** An iPad: two panes, each with a chat in front of another tab's chat. */
function Pane({ name, focused, log }: { name: string; focused: boolean; log: string[] }) {
  const focus = useMemo(
    () => createPaneFocusContextValue({ isWorkspaceFocused: true, isPaneFocused: focused }),
    [focused],
  );
  return (
    <PaneFocusProvider value={focus}>
      <Chat name={`${name} background`} active={false} log={log} />
      <Chat name={name} active log={log} />
    </PaneFocusProvider>
  );
}

/** As the full-screen message box: it takes Escape and leaves the focus alone. */
function EscapeOwner() {
  useOverlayRegistration({
    keys: ["Escape"],
    active: true,
    layer: 1,
    manageFocus: false,
    onKeyDown: () => false,
  });
  return null;
}

function mount(children: ReactNode) {
  const registries = createCoreRegistries();
  const root = createRoot(document.createElement("div"));
  const render = (next: ReactNode) =>
    act(() =>
      root.render(<CoreRegistriesProvider registries={registries}>{next}</CoreRegistriesProvider>),
    );
  render(children);
  const press = (isMac: boolean, focusScope: KeyboardFocusScope) => {
    let handled = false;
    act(() => {
      handled = registries.keybindings.dispatchKeyDown(
        {
          key: "f",
          code: "KeyF",
          metaKey: isMac,
          ctrlKey: !isMac,
          altKey: false,
          shiftKey: false,
          repeat: false,
        },
        { isMac, usesDesktopBindings: true, focusScope, commandCenterOpen: false },
      ).handled;
    });
    return handled;
  };
  return { render, press, unmount: () => act(() => root.unmount()) };
}

it.each([
  { device: "iPad", isMac: true },
  { device: "Android tablet", isMac: false },
])("opens and focuses find in the chat of the focused pane ($device)", ({ isMac }) => {
  const log: string[] = [];
  const screen = (focused: string) => (
    <>
      <Pane name="left" focused={focused === "left"} log={log} />
      <Pane name="right" focused={focused === "right"} log={log} />
    </>
  );
  const app = mount(screen("right"));
  expect(app.press(isMac, "message-input")).toBe(true);
  expect(log.splice(0)).toEqual(["open right", "focus right"]);

  app.render(screen("left"));
  expect(app.press(isMac, "other")).toBe(true);
  expect(log.splice(0)).toEqual(["open left", "focus left"]);

  // A file or terminal tab has the focus: the key is left to it.
  app.render(screen("neither"));
  expect(app.press(isMac, "other")).toBe(false);
  expect(log).toEqual([]);
  app.unmount();
});

it("stays shut under a full-screen message box, and opens once it closes", () => {
  const log: string[] = [];
  const screen = (fullscreen: boolean) => (
    <>
      <Pane name="chat" focused log={log} />
      {fullscreen ? <EscapeOwner /> : null}
    </>
  );
  const app = mount(screen(true));
  expect(app.press(true, "message-input")).toBe(false);
  expect(log).toEqual([]);

  app.render(screen(false));
  expect(app.press(true, "message-input")).toBe(true);
  expect(log).toEqual(["open chat", "focus chat"]);
  app.unmount();
});

it("stays shut under a sheet", () => {
  const log: string[] = [];
  const app = mount(
    <>
      <Pane name="chat" focused log={log} />
      <ActionCover name="paseo/menu">{null}</ActionCover>
    </>,
  );
  expect(app.press(true, "other")).toBe(false);
  expect(log).toEqual([]);
  app.unmount();
});
