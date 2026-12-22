import { act, cleanup, render } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { Text } from "react-native";
import { afterEach, describe, expect, it, vi } from "vitest";
import { applySkinSurfaces } from "@/skins/apply-surfaces";
import { SidebarListScroll, SidebarListTopScrimProvider } from "./sidebar-list-scroll";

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
