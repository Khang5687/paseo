import { act, cleanup, render } from "@testing-library/react";
import { createElement, type ReactNode, useEffect, useRef } from "react";
import { Text, View } from "react-native";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applySkinSurfaces } from "@/skins/apply-surfaces";
import {
  SidebarListScroll,
  SidebarListTopScrimProvider,
  useShowOpenRow,
} from "./sidebar-list-scroll";

// The shared svg stub draws nothing; here each gradient stop has to show the color it was given.
vi.mock("react-native-svg", () => {
  const Pass = ({ children }: { children?: ReactNode }) => createElement("span", null, children);
  const Stop = ({ stopColor }: { stopColor: string }) =>
    createElement("span", { "data-stop-color": stopColor });
  return { default: Pass, Defs: Pass, LinearGradient: Pass, Rect: () => null, Stop };
});

afterEach(() => {
  cleanup();
  act(() => applySkinSurfaces(null));
});

function scrimStopColors(): string[] {
  const { getByTestId } = render(
    <SidebarListTopScrimProvider height={8}>
      <SidebarListScroll testID="list">
        <Text>row</Text>
      </SidebarListScroll>
    </SidebarListTopScrimProvider>,
  );
  const stops = getByTestId("sidebar-top-scrim").querySelectorAll("[data-stop-color]");
  return Array.from(stops, (stop) => stop.getAttribute("data-stop-color") ?? "");
}

describe("SidebarListScroll top scrim", () => {
  it("fades the list into the sidebar color with no skin", () => {
    const colors = scrimStopColors();
    expect(colors.length).toBeGreaterThan(0);
    for (const color of colors) expect(color).not.toBe("transparent");
  });

  it("draws nothing when a skin shows behind the sidebar", () => {
    act(() => applySkinSurfaces({ showBehindSidebar: true, showBehindContent: true }));
    const colors = scrimStopColors();
    expect(colors.length).toBeGreaterThan(0);
    for (const color of colors) expect(color).toBe("transparent");
  });
});

const ROW_STYLE = { height: 56 };
const HIDDEN_STYLE = { display: "none" };
const LIST_STYLE = { height: 600, display: "flex", flexDirection: "column" } as const;

function Row({ name, isOpen }: { name: string; isOpen: boolean }) {
  const ref = useRef<View>(null);
  const showOpenRow = useShowOpenRow();
  useEffect(() => {
    if (isOpen && ref.current) showOpenRow?.(name, ref.current);
  }, [isOpen, name, showOpenRow]);
  return (
    <View ref={ref} style={ROW_STYLE} testID={name}>
      <Text>{name}</Text>
    </View>
  );
}

function chatList(names: readonly string[], open: string) {
  return (
    <div style={LIST_STYLE}>
      <SidebarListScroll testID="list">
        {names.map((name) => (
          <Row key={name} name={name} isOpen={name === open} />
        ))}
      </SidebarListScroll>
    </div>
  );
}

const wait = (ms: number) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
const chats = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, index) => `${prefix}-${index}`);

/** Groups as the sidebar draws them: a row that changes group mounts again in the other one. */
function chatGroups(groups: Record<string, readonly string[]>, open: string | null) {
  return (
    <div style={LIST_STYLE}>
      <SidebarListScroll testID="list">
        {Object.entries(groups).map(([group, names]) => (
          <View key={group}>
            {names.map((name) => (
              <Row key={name} name={name} isOpen={name === open} />
            ))}
          </View>
        ))}
      </SidebarListScroll>
    </div>
  );
}

describe("SidebarListScroll once he uses the list", () => {
  it("stays where he taps an unread chat that then moves to a group far below", async () => {
    const unread = chats("unread", 5);
    const done = chats("done", 60);
    const { getByTestId, rerender } = render(chatGroups({ unread, done }, null));
    act(() => getByTestId("unread-1").click());
    rerender(chatGroups({ unread, done }, "unread-1"));
    await wait(400);
    // Opened, so it is read: grouped by status, its row goes to Done.
    const read = [...done.slice(0, 40), "unread-1", ...done.slice(40)];
    rerender(
      chatGroups({ unread: unread.filter((name) => name !== "unread-1"), done: read }, "unread-1"),
    );
    await wait(800);
    expect(getByTestId("list").scrollTop).toBe(0);
  });

  it("keeps the rows he asked for with Show more above the open chat", async () => {
    const before = chats("before", 40);
    const after = chats("after", 40);
    const { getByTestId, rerender } = render(chatGroups({ before, open: ["open"], after }, "open"));
    await vi.waitFor(() => expect(getByTestId("list").scrollTop).toBeGreaterThan(0));
    await wait(400);
    const stood = getByTestId("list").scrollTop;
    act(() => getByTestId("before-39").click());
    const longer = [...before, ...chats("more", 18)];
    rerender(chatGroups({ before: longer, open: ["open"], after }, "open"));
    await wait(800);
    expect(getByTestId("list").scrollTop).toBe(stood);
  });

  it("stays where he scrolled when the open chat's row changes group", async () => {
    const before = chats("before", 40);
    const { getByTestId, rerender } = render(
      chatGroups({ before, open: ["open"], after: [] }, "open"),
    );
    await vi.waitFor(() => expect(getByTestId("list").scrollTop).toBeGreaterThan(0));
    await wait(400);
    getByTestId("list").scrollTop = 0;
    await wait(400);
    const after = [...chats("late", 5), "open"];
    rerender(chatGroups({ before, open: [], after }, "open"));
    await wait(800);
    expect(getByTestId("list").scrollTop).toBe(0);
  });
});

describe("SidebarListScroll open row", () => {
  const names = Array.from({ length: 60 }, (_, index) => `chat-${index}`);
  const isOnScreen = (list: HTMLElement, row: HTMLElement) => {
    const view = list.getBoundingClientRect();
    const box = row.getBoundingClientRect();
    return box.top >= view.top - 1 && box.bottom <= view.bottom + 1;
  };

  it("finds the open chat's row when it lands in another group, and in a list that was hidden", async () => {
    const list = (open: string, start: readonly string[], hidden: boolean) => (
      <div style={hidden ? HIDDEN_STYLE : undefined}>{chatList([...start, ...names], open)}</div>
    );
    const { getByTestId, rerender } = render(list("chat-50", ["a"], true));
    await new Promise((resolve) => setTimeout(resolve, 50));
    rerender(list("chat-50", ["a"], false));
    await vi.waitFor(() =>
      expect(isOnScreen(getByTestId("list"), getByTestId("chat-50"))).toBe(true),
    );
  });

  it("opens on the open chat, follows it while rows land above, and then leaves the list alone", async () => {
    const { getByTestId, rerender } = render(chatList(names, "chat-50"));
    const list = () => getByTestId("list");
    await vi.waitFor(() => expect(isOnScreen(list(), getByTestId("chat-50"))).toBe(true));

    const late = Array.from({ length: 30 }, (_, index) => `late-${index}`);
    rerender(chatList([...late, ...names], "chat-50"));
    await vi.waitFor(() => expect(isOnScreen(list(), getByTestId("chat-50"))).toBe(true));

    // Past the time a scroll of its own takes to land, so this one can only be his.
    await wait(400);
    list().scrollTop = 0;
    rerender(chatList(["later", ...late, ...names], "chat-50"));
    await wait(600);
    expect(list().scrollTop).toBe(0);

    rerender(chatList(["later", ...late, ...names], "chat-20"));
    await vi.waitFor(() => expect(isOnScreen(list(), getByTestId("chat-20"))).toBe(true));
  });
});
