import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Dimensions } from "react-native";
import { afterEach, expect, it } from "vitest";
import { page } from "vitest/browser";
import { WorkspaceHeaderBar, type WorkspaceHeaderBarProps } from "./workspace-header-bar";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root | null = null;
let container: HTMLDivElement | null = null;

const PROPS: WorkspaceHeaderBarProps = {
  isLoading: false,
  title: "Fix login",
  subtitle: <span data-testid="slot-subtitle">paseo</span>,
  leading: <span data-testid="slot-leading" />,
  menu: <span data-testid="slot-menu" />,
  trailing: <span data-testid="slot-trailing" />,
};

const FIND_ICON = <svg data-testid="find-icon" width={14} height={14} />;

function mount() {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  return (props: Partial<WorkspaceHeaderBarProps> = {}) =>
    act(() => root?.render(<WorkspaceHeaderBar {...PROPS} {...props} />));
}

function find(testId: string): Element | null {
  return document.querySelector(`[data-testid="${testId}"]`);
}

/** The test ids present, in document order. */
function renderedOrder(): string[] {
  const ids = Array.from(container?.querySelectorAll("[data-testid]") ?? [], (element) =>
    element.getAttribute("data-testid"),
  );
  return ids.filter((id): id is string => /^(slot-|workspace-header-title)/.test(id ?? ""));
}

afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
  container = null;
});

it("lays out the title, subtitle and slots in reading order", () => {
  const render = mount();
  render();

  expect(find("workspace-header-title")?.textContent).toBe("Fix login");
  expect(find("slot-subtitle")?.textContent).toBe("paseo");
  expect(renderedOrder()).toEqual([
    "slot-leading",
    "workspace-header-title",
    "slot-subtitle",
    "slot-menu",
    "slot-trailing",
  ]);
});

it("holds back the title and subtitle while loading, keeping the controls", () => {
  const render = mount();
  render({ isLoading: true });

  expect(renderedOrder()).toEqual(["slot-leading", "slot-menu", "slot-trailing"]);
});

it("leaves the menu out when it is drawn elsewhere", () => {
  const render = mount();
  render({ menu: null });

  expect(find("slot-menu")).toBeNull();
  expect(find("slot-trailing")).not.toBeNull();
});

it("runs the title action from anywhere on the title and project, at a touch target's height", () => {
  let runs = 0;
  const render = mount();
  const titleAction = {
    icon: FIND_ICON,
    label: "Find in this chat",
    onPress: () => runs++,
    testID: "title-action",
  };
  render({ titleAction });
  const button = find("title-action") as HTMLElement;
  const area = button.getBoundingClientRect();
  expect(area.height).toBeGreaterThanOrEqual(44);
  for (const id of ["workspace-header-title", "find-icon", "slot-subtitle"]) {
    const { left, right, top, bottom } = find(id)!.getBoundingClientRect();
    expect(document.elementFromPoint((left + right) / 2, (top + bottom) / 2)).toBe(button);
  }
  act(() => button.click());
  expect(runs).toBe(1);

  render({ titleAction, isLoading: true });
  expect(find("title-action")).toBeNull();
});

it.each([
  { layout: "a phone, after the title", width: 390, before: "workspace-header-title" },
  { layout: "an iPad, after the project", width: 820, before: "slot-subtitle" },
])("draws the title action's glyph whole on $layout, however long that is", async (input) => {
  await page.viewport(input.width, 1180);
  await expect.poll(() => Dimensions.get("window").width).toBe(input.width);
  const titleAction = { icon: FIND_ICON, label: "Find", onPress() {}, testID: "title-action" };
  const render = mount();
  for (const title of ["Fix login", "Fix login ".repeat(60)]) {
    render({ title, titleAction });
    const rect = (id: string) => find(id)!.getBoundingClientRect();
    expect(rect("find-icon").width).toBe(14);
    expect(rect("find-icon").left).toBeGreaterThan(rect(input.before).right);
    expect(rect("find-icon").right).toBeLessThanOrEqual(rect("slot-menu").left);
    // On a phone the project has a line of its own.
    const isBeside = rect("slot-subtitle").top < rect("find-icon").bottom;
    expect(isBeside).toBe(input.before === "slot-subtitle");
  }
});
