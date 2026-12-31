import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActionRegistryProvider, createActionRegistry, createActionScopeStore } from "@/actions";
import { KeyboardRoot } from "@/keyboard";
import { sendSceneEscape } from "./scene/scene-store";
import { useStepBack } from "./step-back";

const back = vi.hoisted(() => ({ listeners: [] as Array<() => boolean> }));

// Only Android has the press, so the test stands in for the system: newest listener first, and
// a press nobody takes goes on to the board.
vi.mock("@/components/ui/isolated-bottom-sheet-modal/back-press", () => ({
  systemBackPress: {
    subscribe(listener: () => boolean) {
      back.listeners.unshift(listener);
      return () => {
        back.listeners = back.listeners.filter((entry) => entry !== listener);
      };
    },
  },
}));

function pressBack(): boolean {
  return back.listeners.some((listener) => listener());
}

function pressEscape(): boolean {
  const event = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
  document.body.dispatchEvent(event);
  return event.defaultPrevented;
}

const onStepBack = vi.fn();
const scopes = createActionScopeStore();
const actions = createActionRegistry({ scopes });

function Cover({ open }: { open: boolean }): null {
  useStepBack(open, onStepBack);
  return null;
}

function show(open: boolean) {
  return (
    <ActionRegistryProvider actions={actions} scopes={scopes}>
      <KeyboardRoot>
        <Cover open={open} />
      </KeyboardRoot>
    </ActionRegistryProvider>
  );
}

beforeEach(() => onStepBack.mockClear());
afterEach(cleanup);

describe("useStepBack", () => {
  it("takes one Back or Escape while something covers the board, and leaves the next to the board", () => {
    const view = render(show(true));
    expect(pressBack()).toBe(true);
    expect(pressEscape()).toBe(true);
    sendSceneEscape();
    expect(onStepBack).toHaveBeenCalledTimes(3);

    view.rerender(show(false));
    expect(pressBack()).toBe(false);
    expect(pressEscape()).toBe(false);
    sendSceneEscape();
    expect(onStepBack).toHaveBeenCalledTimes(3);
  });
});
