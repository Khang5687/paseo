import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ActionRegistryProvider, createActionRegistry, createActionScopeStore } from "@/actions";
import { KeyboardRoot } from "@/keyboard";
import { useLeaveFullStreet } from "./leave-full";
import { sendSceneEscape } from "./scene-store";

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

const onLeave = vi.fn();
const scopes = createActionScopeStore();
const actions = createActionRegistry({ scopes });

function Street({ full }: { full: boolean }): null {
  useLeaveFullStreet(full, onLeave);
  return null;
}

function show(full: boolean) {
  return (
    <ActionRegistryProvider actions={actions} scopes={scopes}>
      <KeyboardRoot>
        <Street full={full} />
      </KeyboardRoot>
    </ActionRegistryProvider>
  );
}

beforeEach(() => onLeave.mockClear());
afterEach(cleanup);

describe("useLeaveFullStreet", () => {
  it("takes one Back or Escape while the street is full, and leaves the next to the board", () => {
    const view = render(show(true));
    expect(pressBack()).toBe(true);
    expect(pressEscape()).toBe(true);
    sendSceneEscape();
    expect(onLeave).toHaveBeenCalledTimes(3);

    view.rerender(show(false));
    expect(pressBack()).toBe(false);
    expect(pressEscape()).toBe(false);
    sendSceneEscape();
    expect(onLeave).toHaveBeenCalledTimes(3);
  });
});
