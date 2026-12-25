import { PortalProvider } from "@gorhom/portal";
import { act, useMemo, useRef } from "react";
import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useChatFindShortcut } from "@/agent-stream/chat-find/shortcut";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import type { PaneFindHandle } from "@/pane-find";
import { getShortcutOs } from "@/utils/shortcut-platform";
import type { BoardChatTarget } from "./chat-side";
import { BoardConversation, type ChatDetails } from "./chat-side-view";

const openFind = vi.hoisted(() => vi.fn());

// The conversation needs a host; its part in this is chat find's handler and a message box.
vi.mock("@/agent-embed", () => ({
  AgentEmbed: function AgentEmbed() {
    const model = useMemo(() => ({ open: openFind }), []);
    const widget = useRef<PaneFindHandle>(null);
    useChatFindShortcut({ model, widget, active: true });
    return <textarea aria-label="Message" />;
  },
}));
vi.mock("@/panels/file-panel", () => ({ filePanelRegistration: { component: () => null } }));

const TARGET: BoardChatTarget = {
  key: "host:workspace",
  serverId: "host",
  workspaceId: "workspace",
  agentId: "agent",
  projectId: null,
  projectName: null,
  title: "Chat",
};
const noop = () => {};
const DETAILS: ChatDetails = {
  detail: null,
  title: null,
  count: 0,
  open: noop,
  openFile: noop,
  close: noop,
  showChanges: null,
};
const WITH_FILE: ChatDetails = { ...DETAILS, detail: { kind: "file", path: "a.ts" }, count: 1 };

function board(details: ChatDetails) {
  return (
    <CoreRegistriesProvider>
      <PortalProvider>
        <BoardConversation target={TARGET} details={details} />
      </PortalProvider>
    </CoreRegistriesProvider>
  );
}

/** Whether the app took the key from the browser. */
function pressFind(target: HTMLElement, init: KeyboardEventInit = {}): boolean {
  const isMac = getShortcutOs() === "mac";
  const event = new KeyboardEvent("keydown", {
    key: "f",
    code: "KeyF",
    metaKey: isMac,
    ctrlKey: !isMac,
    bubbles: true,
    cancelable: true,
    ...init,
  });
  act(() => {
    target.dispatchEvent(event);
  });
  return event.defaultPrevented;
}

beforeEach(() => openFind.mockClear());
afterEach(cleanup);

it("opens find in the board's chat, where the app's shortcuts are off", async () => {
  const view = render(board(DETAILS));
  const message = await view.findByLabelText("Message");
  // React Native's text input keeps its keys from bubbling.
  message.addEventListener("keydown", (event) => event.stopPropagation());

  expect(pressFind(message)).toBe(true);
  expect(openFind).toHaveBeenCalledTimes(1);

  expect(pressFind(message, { isComposing: true })).toBe(false);
  expect(pressFind(message, { shiftKey: true })).toBe(false);

  // The file over the chat has its own find.
  view.rerender(board(WITH_FILE));
  expect(pressFind(message)).toBe(false);
  expect(openFind).toHaveBeenCalledTimes(1);
});
