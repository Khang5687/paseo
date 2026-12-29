import React, { act, createRef, useImperativeHandle, type Ref } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createSettledPanelStore, SettledPanelContext } from "@/mobile-panels/settled-panel";
import {
  RowFeedback,
  type RowFeedbackHandle,
} from "../../../../../modules/paseo-press-feedback/src/ui/feedback.native";

const native = vi.hoisted(() => ({ renders: [] as string[], acknowledged: 0 }));

vi.mock("expo", () => ({
  requireNativeView: () =>
    function NativeFeedbackView({ ref, resetKey }: { ref: Ref<unknown>; resetKey: string }) {
      native.renders.push(resetKey);
      useImperativeHandle(ref, () => ({
        acknowledge: async () => {
          native.acknowledged += 1;
        },
      }));
      return null;
    },
}));

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("React", React);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  native.renders.length = 0;
  native.acknowledged = 0;
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

it("clears only the pressed row once the panels settle", async () => {
  const panel = createSettledPanelStore({ target: "agent-list", revision: 1 });
  const pressed = createRef<RowFeedbackHandle>();
  act(() =>
    root.render(
      <SettledPanelContext value={panel}>
        <RowFeedback ref={pressed} selected={false} />
        <RowFeedback selected={false} />
        <RowFeedback selected={false} />
      </SettledPanelContext>,
    ),
  );
  const [initialKey] = native.renders;

  native.renders.length = 0;
  act(() => panel.setState({ target: "agent", revision: 2 }));
  act(() => panel.setState({ target: "agent-list", revision: 3 }));
  expect(native.renders).toEqual([]);

  await act(async () => pressed.current?.acknowledge());
  expect(native.acknowledged).toBe(1);
  // The fill stays until the drawer has closed.
  expect(native.renders).toEqual([]);

  act(() => panel.setState({ target: "agent", revision: 4 }));
  expect(native.renders).toHaveLength(1);
  expect(native.renders[0]).not.toBe(initialKey);

  native.renders.length = 0;
  act(() => panel.setState({ target: "agent-list", revision: 5 }));
  expect(native.renders).toEqual([]);
});
