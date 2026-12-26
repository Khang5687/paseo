import {
  array,
  assert as assertProperty,
  asyncProperty,
  constantFrom,
  oneof,
  string,
} from "fast-check";
import React, { act, useSyncExternalStore } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { CompactViewportContext } from "@/shell-layout/viewport-context";
import { find, mountInApp, typeInto, unmountFromApp } from "@/test/mount-in-app";
import { WorkspaceProvider, WorkspaceScreenModelProvider } from "@/workspace/context";
import { workspaceRef } from "@/workspace/ref";
import { createTestWorkspaceScreenModel } from "@/workspace/screen-model/testing";
import { WorkspaceDialogs } from "./workspace-dialogs";

vi.mock("@gorhom/bottom-sheet", async (importActual) => ({
  ...(await importActual<typeof import("@gorhom/bottom-sheet")>()),
  ...(await import("@/test/phone-sheet")),
}));

const WORKSPACE = workspaceRef("srv", "ws");
const FIELD = "workspace-tab-rename-modal-agent-agent-1-input";

/** The window: as wide as a phone, or wider. */
const width = {
  phone: false,
  listeners: new Set<() => void>(),
  subscribe(listener: () => void) {
    width.listeners.add(listener);
    return () => width.listeners.delete(listener);
  },
};

function resize(phone: boolean) {
  act(() => {
    width.phone = phone;
    for (const listener of width.listeners) listener();
  });
}

function Window({ children }: { children: React.ReactNode }) {
  const phone = useSyncExternalStore(width.subscribe, () => width.phone);
  return (
    <CompactViewportContext.Provider value={phone}>{children}</CompactViewportContext.Provider>
  );
}

const name = () => find<HTMLInputElement>(FIELD);

async function openRename() {
  width.phone = false;
  const model = createTestWorkspaceScreenModel(WORKSPACE);
  await mountInApp(
    <Window>
      <WorkspaceProvider workspace={WORKSPACE}>
        <WorkspaceScreenModelProvider model={model}>
          <WorkspaceDialogs visible />
        </WorkspaceScreenModelProvider>
      </WorkspaceProvider>
    </Window>,
  );
  act(() => model.dialogs.openRenameTab({ target: { kind: "agent", agentId: "agent-1" } }));
  await expect.poll(name).not.toBeNull();
  return model;
}

afterEach(unmountFromApp);

it("rule: the name he types stays in the rename window, however the window changes size", async () => {
  const step = oneof(constantFrom("to phone width", "to full width"), string({ maxLength: 12 }));
  await assertProperty(
    asyncProperty(array(step, { minLength: 1, maxLength: 5 }), async (steps) => {
      await openRename();
      let typed = name()!.value;
      for (const next of steps) {
        if (next === "to phone width" || next === "to full width") {
          resize(next === "to phone width");
        } else {
          typed = next;
          await typeInto(name(), typed);
        }
        await expect.poll(() => name()?.value).toBe(typed);
      }
    }),
  );
});

it("keeps the name in Split View, and starts from the chat's own name the next time", async () => {
  const model = await openRename();
  const given = name()!.value;
  await typeInto(name(), "Plan the trip");
  resize(true);
  await expect.poll(() => name()?.value).toBe("Plan the trip");
  act(() => model.dialogs.closeRenameTab());
  await expect.poll(name).toBeNull();
  act(() => model.dialogs.openRenameTab({ target: { kind: "agent", agentId: "agent-1" } }));
  await expect.poll(() => name()?.value).toBe(given);
});
