import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import type { DaemonServerInfo } from "@/stores/session-store";
import { useSessionStore } from "@/stores/session-store";
import { ComposerTrackPill } from "@/composer/tracks";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { i18n as testI18n } from "@/i18n/i18next";
import { KeyboardRoot } from "@/keyboard";
import type { OwnerTodoRow } from "./model";
import { OwnerTodoRowView, OwnerTodosSection } from "./owner-todos";

// Load translations so the buttons carry their real names.
void testI18n;

const SERVER_ID = "skip-host";
// The owner's own row (2026-12-23): the text and three buttons have to fit a phone.
const TEXT =
  "chọn cách 1 (Khánh gửi form, nộp file CSV trước tối 24/12) hoặc cách 2 (chạy C3). Chuyển tin nhắn ở trên cho Khánh.";
const LONG_REASON = "Khánh has already sent the form to everyone in both of the class groups";

const host = vi.hoisted(() => ({
  client: { skipAgentTodo: vi.fn(), markAgentTodoDone: vi.fn() },
  toast: { show: vi.fn(), error: vi.fn() },
}));

vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: vi.fn(),
  useHostRuntimeClient: () => host.client,
}));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => host.toast }));
vi.mock("@/usage-store/taps", () => ({ recordTap: vi.fn() }));
// These load the terminal, Markdown and pane stacks, which this harness lacks.
vi.mock("@/code-run/card", () => ({ CodeRunCard: () => null }));
vi.mock("@/code-run/fence", () => ({ useCodeRunTarget: () => ({ kind: "unknownHost" }) }));
vi.mock("@/mobile-panels/gestures", () => ({ usePanelAwareHorizontalScrollGesture: vi.fn() }));
vi.mock("@/terminal-drawer/reveal", () => ({ revealChatDrawerTerminal: vi.fn() }));
vi.mock("@/stores/navigation-active-workspace-store", () => ({ navigateToWorkspace: vi.fn() }));

const ROW: OwnerTodoRow = {
  key: "row",
  serverId: SERVER_ID,
  workspaceId: "w1",
  agentId: "a1",
  projectName: "rmit-school",
  title: "Khánh",
  cwd: "/repo",
  todo: {
    id: "t1",
    text: TEXT,
    listedAt: "2026-12-23T00:00:00Z",
    commands: [
      {
        label: "C3",
        code: "git restore phan_tich.py",
        info: "bash",
        skipReasons: ["you pick option 1", LONG_REASON],
      },
    ],
  },
};

let root: Root;
let container: HTMLDivElement;

function setHostSkips(ownerTodoSkip: boolean) {
  const store = useSessionStore.getState();
  store.initializeSession(SERVER_ID, null);
  store.updateSessionServerInfo(SERVER_ID, {
    serverId: SERVER_ID,
    hostname: "host",
    version: "1.0.0",
    features: { ownerTodos: true, ownerTodoCommands: true, ownerTodoSkip },
  } as DaemonServerInfo);
}

const find = (testID: string) => document.querySelector<HTMLElement>(`[data-testid="${testID}"]`);

function get(testID: string): HTMLElement {
  const found = find(testID);
  if (!found) throw new Error(`Nothing rendered as ${testID}`);
  return found;
}

function render(node: React.ReactNode) {
  act(() =>
    root.render(
      <KeyboardRoot>
        <CoreRegistriesProvider>{node}</CoreRegistriesProvider>
      </KeyboardRoot>,
    ),
  );
}

const PADDED = { padding: 16 };

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host.client.skipAgentTodo.mockReset().mockResolvedValue(true);
  host.toast.show.mockReset();
  host.toast.error.mockReset();
  setHostSkips(true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

describe("Skip on a to-do that names a command", () => {
  it.each([390, 1440])("keeps the text and every button on the screen at %i px", async (width) => {
    await page.viewport(width, 844);
    render(
      <div style={PADDED}>
        <OwnerTodosSection rows={[ROW]} />
      </div>,
    );
    act(() => get("needs-you-todo-skip-t1").click());

    const text = get("needs-you-todo-open-t1").getBoundingClientRect();
    const buttons = ["run-t1-C3", "skip-t1", "done-t1"].map((id) =>
      get(`needs-you-todo-${id}`).getBoundingClientRect(),
    );
    const panel = [...get("needs-you-todo-skip-panel").querySelectorAll("button, input")].map(
      (element) => element.getBoundingClientRect(),
    );
    for (const box of [text, ...buttons, ...panel]) {
      expect(box.left).toBeGreaterThanOrEqual(0);
      expect(box.right).toBeLessThanOrEqual(width);
    }
    expect(new Set(buttons.map((box) => box.top)).size).toBe(1);
    if (width === 390) expect(buttons[0].top).toBeGreaterThanOrEqual(text.bottom);
    else expect(buttons[0].left).toBeGreaterThanOrEqual(text.right);
    // All of his text shows.
    const words = [...get("needs-you-todo-open-t1").querySelectorAll<HTMLElement>("*")].find(
      (element) => element.childElementCount === 0 && element.textContent === TEXT,
    )!;
    expect(words.scrollHeight).toBeLessThanOrEqual(words.clientHeight + 1);
  });

  it("sends a typed reason with Enter, and says so", async () => {
    await page.viewport(1280, 800);
    render(<OwnerTodosSection rows={[ROW]} />);
    act(() => get("needs-you-todo-skip-t1").click());
    // With a mouse the cursor is already in the line.
    await act(() => userEvent.keyboard("  not today {Enter}"));
    expect(host.client.skipAgentTodo).toHaveBeenCalledExactlyOnceWith({
      agentId: "a1",
      todoId: "t1",
      reason: "not today",
    });
    expect(host.toast.show).toHaveBeenCalledWith("Skipped on all your devices · chat told");
  });

  it("keeps the panel and the words when the host refuses", async () => {
    await page.viewport(1280, 800);
    host.client.skipAgentTodo.mockRejectedValue(new Error("offline"));
    render(<OwnerTodosSection rows={[ROW]} />);
    act(() => get("needs-you-todo-skip-t1").click());
    await act(() => userEvent.keyboard("not today"));
    await act(async () => get("needs-you-todo-skip-panel-send").click());
    expect(host.toast.error).toHaveBeenCalledWith("Could not skip it");
    expect((get("needs-you-todo-skip-panel-text") as HTMLInputElement).value).toBe("not today");
  });

  it("closes on Escape before the chat's own panel does, and on a second Skip", async () => {
    await page.viewport(1280, 800);
    render(
      <ComposerTrackPill
        testID="pill"
        segments={[{ bucket: "needs_command", text: "Waiting on you: C3" }]}
        panelTitle="Waiting on you"
      >
        <OwnerTodoRowView row={ROW} inChat />
      </ComposerTrackPill>,
    );
    act(() => get("pill").click());
    act(() => get("chat-todo-skip-t1").click());
    expect(find("chat-todo-skip-panel")).not.toBeNull();
    act(() => get("chat-todo-skip-t1").click());
    expect(find("chat-todo-skip-panel")).toBeNull();

    act(() => get("chat-todo-skip-t1").click());
    await act(() => userEvent.keyboard("{Escape}"));
    expect(find("chat-todo-skip-panel")).toBeNull();
    expect(find("chat-todo-t1")).not.toBeNull();
    await act(() => userEvent.keyboard("{Escape}"));
    expect(find("chat-todo-t1")).toBeNull();
    expect(host.client.skipAgentTodo).not.toHaveBeenCalled();
  });

  it("is not there for a plain to-do or a host that cannot skip", () => {
    const { commands: _, ...plain } = ROW.todo;
    render(<OwnerTodosSection rows={[{ ...ROW, todo: plain }]} />);
    expect(find("needs-you-todo-done-t1")).not.toBeNull();
    expect(find("needs-you-todo-skip-t1")).toBeNull();
    act(() => setHostSkips(false));
    render(<OwnerTodosSection rows={[ROW]} />);
    expect(find("needs-you-todo-run-t1-C3")).not.toBeNull();
    expect(find("needs-you-todo-skip-t1")).toBeNull();
  });
});
