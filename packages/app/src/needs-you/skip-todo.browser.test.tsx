import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { View } from "react-native";
import { page, userEvent } from "vitest/browser";
import type { DaemonServerInfo } from "@/stores/session-store";
import { useSessionStore } from "@/stores/session-store";
import { ComposerTrackPill } from "@/composer/tracks";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { i18n as testI18n } from "@/i18n/i18next";
import { KeyboardRoot } from "@/keyboard";
import type { OwnerTodoRow } from "./model";
import { OwnerTodoRowView, OwnerTodosSection } from "./owner-todos";
import { waitingPanelStyles } from "./waiting-commands-track";

// Load translations so the buttons carry their real names.
void testI18n;

const SERVER_ID = "skip-host";
// The owner's own row (2026-12-23): the text and three buttons have to fit a phone.
const TEXT =
  "chọn cách 1 (Khánh gửi form, nộp file CSV trước tối 24/12) hoặc cách 2 (chạy C3). Chuyển tin nhắn ở trên cho Khánh.";
const SHOWN_TEXT = `C${TEXT.slice(1)}`;
const LONG_REASON = "Khánh has already sent the form to everyone in both of the class groups";

const host = vi.hoisted(() => ({
  client: { skipAgentTodo: vi.fn(), markAgentTodoDone: vi.fn() },
  toast: { show: vi.fn(), error: vi.fn() },
}));

vi.mock("@/runtime/host-runtime", () => ({
  getHostRuntimeStore: vi.fn(),
  useHostRuntimeClient: () => host.client,
  useHosts: () => [],
}));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => host.toast }));
vi.mock("@/usage-store/taps", () => ({ recordTap: vi.fn() }));
// These load the terminal, Markdown and pane stacks, which this harness lacks.
vi.mock("@/code-run/card", () => ({ CodeRunCard: () => null }));
vi.mock("@/code-run/fence", () => ({
  useCodeRunTarget: () => ({ kind: "offline", serverId: "skip-host", hostLabel: "omen" }),
}));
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

// The owner's own card (2026-12-24), which said everything twice.
const SAID: OwnerTodoRow = {
  ...ROW,
  todo: {
    id: "t7",
    text: "run C7 (in my 08:10 report) so your iPad can install the app and you can test both pens.",
    listedAt: "2026-12-24T00:00:00Z",
    commands: [
      {
        label: "C7",
        code: "sudo tailscale serve --bg 8090",
        info: "bash",
        title:
          "opens a private address so your iPad can install the app (needs your sudo password)",
      },
    ],
  },
};

const UNSAID: OwnerTodoRow = {
  ...ROW,
  todo: { ...ROW.todo, commands: [{ ...ROW.todo.commands![0], title: "" }] },
};

// The owner's own card (2026-12-24): two jobs in one item.
const C21 = {
  label: "C21",
  code: "echo deleted",
  info: "bash",
  title: "deletes the spare copy of your school sign-in that the recorder left on the Omen",
};
const TWO_JOBS: OwnerTodoRow = {
  ...ROW,
  todo: {
    id: "t21",
    text: "send the code-link email to Dr. Dwight from Outlook Drafts, and run C21 (earlier message) to delete the spare copy of your school sign-in.",
    listedAt: "2026-12-24T00:00:00Z",
    commands: [C21],
  },
};
const TWO_JOBS_RAN: OwnerTodoRow = {
  ...TWO_JOBS,
  todo: { ...TWO_JOBS.todo, commands: [{ ...C21, ranAt: "2026-12-24T01:00:00Z" }] },
};

const TWO_JOBS_SKIPPED: OwnerTodoRow = {
  ...TWO_JOBS,
  todo: { ...TWO_JOBS.todo, commands: undefined, skipped: ["C21"] },
};

// Last listed nine days and one hour ago.
const OLD: OwnerTodoRow = {
  ...ROW,
  key: "old",
  todo: {
    ...ROW.todo,
    id: "t9",
    old: true,
    lastListedAt: new Date(Date.now() - (9 * 24 + 1) * 60 * 60 * 1000).toISOString(),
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
const WIDE_PANEL = { width: 620 };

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

describe("what a command is for", () => {
  it("says each thing once, level with the panel's heading", async () => {
    await page.viewport(1280, 800);
    render(
      <ComposerTrackPill
        testID="pill"
        segments={[{ bucket: "needs_command", text: "Waiting on you: C7" }]}
        panelTitle="Waiting on you"
        panelStatus={null}
      >
        <View style={waitingPanelStyles.panel}>
          <OwnerTodoRowView row={SAID} inChat />
        </View>
      </ComposerTrackPill>,
    );
    act(() => get("pill").click());
    expect(get("chat-todo-t7").textContent).toBe(
      "Opens a private address so your iPad can install the app" +
        "C7 · Runs on omen · needs your passwordRunSkipDone",
    );
    const words = (id: string, text: string) =>
      [...get(id).querySelectorAll<HTMLElement>("*")].find(
        (element) => element.childElementCount === 0 && element.textContent?.startsWith(text),
      )!;
    expect(words("chat-todo-t7", "Opens").getBoundingClientRect().left).toBe(
      words("pill-panel-title", "Waiting on you").getBoundingClientRect().left,
    );
  });

  it("puts the buttons under the words in the chat's panel, however wide it is", async () => {
    await page.viewport(1280, 800);
    const between = (row: OwnerTodoRow, text: string, button: string) => {
      render(
        <View style={WIDE_PANEL}>
          <OwnerTodoRowView row={row} inChat />
        </View>,
      );
      const words = [...container.querySelectorAll<HTMLElement>("*")].find(
        (element) => element.childElementCount === 0 && element.textContent?.startsWith(text),
      )!;
      return get(button).getBoundingClientRect().top - words.getBoundingClientRect().bottom;
    };
    expect(between(SAID, "C7", "chat-todo-run-t7-C7")).toBeGreaterThanOrEqual(0);
    expect(between(STEPS, "C6", "chat-todo-run-t2-C6")).toBeGreaterThanOrEqual(0);
  });

  // The theLink row (2026-12-14), which he saw as "run C4, C5, C6".
  const STEPS: OwnerTodoRow = {
    ...ROW,
    todo: {
      id: "t2",
      text: "make the token, then run C4, C5, C6",
      listedAt: "2026-12-14T00:00:00Z",
      commands: [
        {
          label: "C4",
          code: "sudo ./install-broker.sh",
          info: "bash",
          title: "install the updated broker (needs sudo)",
          ranAt: "2026-12-14T01:00:00Z",
        },
        { label: "C5", code: "stacks add", info: "bash", title: "create the thelink stack" },
        {
          label: "C6",
          code: "token set",
          info: "bash",
          title: "store the Cloudflare token in that stack (it will ask you to paste it)",
        },
      ],
    },
  };
  const colorOf = (id: string) => getComputedStyle(get(id)).backgroundColor;

  it("lists several commands as steps, and only the next one is strong", async () => {
    await page.viewport(390, 844);
    render(
      <div style={PADDED}>
        <OwnerTodosSection rows={[STEPS]} />
      </div>,
    );
    expect(get("needs-you-todo-open-t2").textContent).toContain(
      "Make the token, then run C4, C5, C6",
    );
    expect(get("needs-you-todo-step-t2-C4").textContent).toContain(
      "Runs on omen · needs your password",
    );
    expect(get("needs-you-todo-step-t2-C4").querySelector('[aria-label="Done"]')).not.toBeNull();
    expect(get("needs-you-todo-step-t2-C4").textContent).toContain("Install the updated brokerC4");
    expect(get("needs-you-todo-step-t2-C6").textContent).toContain(
      "Store the Cloudflare token in that stack (it will ask you to paste it)",
    );
    const strong = colorOf("needs-you-todo-run-t2-C5");
    expect(colorOf("needs-you-todo-run-t2-C4")).not.toBe(strong);
    expect(colorOf("needs-you-todo-run-t2-C6")).not.toBe(strong);
    for (const text of get("needs-you-todos").querySelectorAll("*")) {
      expect(text.getBoundingClientRect().right).toBeLessThanOrEqual(390);
    }
  });

  it("shows a job beside the command as one of its own", async () => {
    await page.viewport(360, 844);
    render(<OwnerTodoRowView row={TWO_JOBS} inChat />);
    expect(get("chat-todo-t21").textContent).toBe(
      "Send the code-link email to Dr. Dwight from Outlook DraftsSkipDone" +
        "Deletes the spare copy of your school sign-in that the recorder left on the Omen" +
        "C21 · Runs on omenRun",
    );
    expect(find("chat-todo-t21")!.querySelector('[aria-label="Done"]')).toBeNull();

    render(<OwnerTodoRowView row={TWO_JOBS_RAN} inChat />);
    expect(
      get("chat-todo-step-t21-C21").querySelector('[role="img"][aria-label="Done"]'),
    ).not.toBeNull();
  });

  it("keeps the other job after a skip, with a Skip of its own", async () => {
    await page.viewport(360, 844);
    render(<OwnerTodoRowView row={TWO_JOBS} />);
    act(() => get("needs-you-todo-skip-t21").click());
    expect(get("needs-you-todo-skip-panel").textContent).toContain("Skip C21?");
    await act(async () => get("needs-you-todo-skip-panel-send").click());
    // The host's answer closes the panel; its new list leaves the email.
    expect(find("needs-you-todo-skip-panel")).toBeNull();
    render(<OwnerTodoRowView row={TWO_JOBS_SKIPPED} inChat />);
    expect(get("chat-todo-t21").textContent).toBe(
      "Send the code-link email to Dr. Dwight from Outlook DraftsSkipped C21SkipDone",
    );
    act(() => get("chat-todo-skip-t21").click());
    expect(get("chat-todo-skip-panel").textContent).toContain("Skip this to-do?");
  });

  it("wraps the buttons when they are wider than the row", async () => {
    await page.viewport(300, 844);
    render(<OwnerTodosSection rows={[UNSAID]} />);
    expect(get("needs-you-todo-done-t1").getBoundingClientRect().right).toBeLessThanOrEqual(300);
  });

  it("offers the chat, or the command itself, when the agent did not say", () => {
    render(<OwnerTodosSection rows={[UNSAID]} />);
    expect(get("needs-you-todo-t1").textContent).toContain("The agent did not say what this does");
    expect(colorOf("needs-you-todo-explain-t1-C3")).not.toBe(colorOf("needs-you-todo-run-t1-C3"));
    render(<OwnerTodoRowView row={UNSAID} inChat />);
    expect(find("chat-todo-code-t1-C3")).toBeNull();
    act(() => get("chat-todo-show-t1-C3").click());
    expect(get("chat-todo-code-t1-C3").textContent).toBe("git restore phan_tich.py");
  });

  it("folds old to-dos under one closed line, and shows their age when opened", () => {
    render(<OwnerTodosSection rows={[OLD, STEPS]} />);
    expect(get("needs-you-todos").textContent).toContain("Your to-dos · 1");
    expect(get("needs-you-old-todos").textContent).toBe("Older (1)");
    expect(find("needs-you-todo-t9")).toBeNull();
    act(() => get("needs-you-old-todos").click());
    expect(get("needs-you-todo-t9").textContent).toContain("9 days old · rmit-school › Khánh");
    expect(find("needs-you-todo-run-t9-C3")).not.toBeNull();
    expect(find("needs-you-todo-done-t9")).not.toBeNull();
  });

  it("blames no agent for a host or an ask older than titles", () => {
    render(<OwnerTodosSection rows={[ROW]} />);
    const row = get("needs-you-todo-t1").textContent;
    expect(row).toContain(SHOWN_TEXT);
    expect(row).toContain("C3 · Runs on omen");
    expect(row).not.toContain("did not say");
  });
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
      (element) => element.childElementCount === 0 && element.textContent === SHOWN_TEXT,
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
