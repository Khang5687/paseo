import { PortalHost, PortalProvider } from "@gorhom/portal";
import {
  assert as assertProperty,
  asyncProperty,
  array,
  boolean,
  constantFrom,
  record,
  uniqueArray,
} from "fast-check";
import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import type { ToastApi } from "@/components/toast-host";
import { ToastApiProvider } from "@/contexts/toast-api-context";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { i18n } from "@/i18n/i18next";
import { KeyboardRoot } from "@/keyboard";
import { ViewportProvider } from "@/shell-layout/viewport-provider";
import { GitActionsSplitButton } from "./actions-split-button";
import type { GitAction, GitActions } from "./policy";

const SAFE_AREA = {
  frame: { x: 0, y: 0, width: 1024, height: 768 },
  insets: { top: 0, right: 0, bottom: 0, left: 0 },
};
const NOOP = () => {};
const TOAST = { show: NOOP, error: NOOP } as unknown as ToastApi;

let root: Root;
let container: HTMLDivElement;

beforeEach(async () => {
  vi.stubGlobal("React", React);
  await page.viewport(1024, 768);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function action(
  id: GitAction["id"],
  status: GitAction["status"] = "idle",
  handler = NOOP,
): GitAction {
  return {
    id,
    label: id,
    pendingLabel: `${id} is running`,
    successLabel: `${id} is done`,
    disabled: false,
    status,
    startsGroup: false,
    handler,
  };
}

function Providers({ children }: { children: ReactNode }) {
  return (
    <I18nextProvider i18n={i18n}>
      <SafeAreaProvider initialMetrics={SAFE_AREA}>
        <ViewportProvider>
          <CoreRegistriesProvider>
            <ToastApiProvider api={TOAST}>{children}</ToastApiProvider>
          </CoreRegistriesProvider>
        </ViewportProvider>
      </SafeAreaProvider>
    </I18nextProvider>
  );
}

function render(secondary: GitAction[]): void {
  renderActions({ primary: action("pr"), secondary, menu: [] });
}

function renderActions(gitActions: GitActions): void {
  act(() =>
    root.render(
      <Providers>
        <KeyboardRoot>
          <PortalProvider>
            <GitActionsSplitButton gitActions={gitActions} />
            <PortalHost name="modal" />
          </PortalProvider>
        </KeyboardRoot>
      </Providers>,
    ),
  );
}

function rows(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>('[data-testid^="changes-menu-"]'));
}

function click(element: Element | null | undefined): void {
  if (!(element instanceof HTMLElement)) throw new Error("Nothing to click");
  act(() => element.click());
}

async function openMenu(): Promise<void> {
  click(document.querySelector('[data-testid="changes-primary-cta-caret"]'));
  await expect.poll(() => rows().length).toBeGreaterThan(0);
}

const LATER_ACTIONS = ["push", "pull", "merge-branch", "merge-from-base"] as const;

it("rule: while the menu is open, the row under the finger stays the action he tapped", async () => {
  await assertProperty(
    asyncProperty(
      uniqueArray(constantFrom(...LATER_ACTIONS), { minLength: 1 }),
      array(record({ status: constantFrom("idle", "pending", "success"), stillThere: boolean() }), {
        minLength: 1,
        maxLength: 4,
      }),
      async (others, updates) => {
        const ran: string[] = [];
        const run = (id: string) => () => void ran.push(id);
        const later = others.map((id) => action(id, "idle", run(id)));

        render([action("commit"), ...later]);
        await openMenu();
        click(rows()[0]);
        for (const { status, stillThere } of updates) {
          render(stillThere ? [action("commit", status), ...later] : later);
          const under = rows()[0];
          if (under && status !== "pending") click(under);
        }
        root.render(null);
        await expect.poll(() => rows().length).toBe(0);
        expect(ran).toEqual([]);
      },
    ),
    { numRuns: 25 },
  );
}, 60_000);

it("closes when the action failed, so it does not cover the message", async () => {
  render([action("commit"), action("push")]);
  await openMenu();
  click(rows()[0]);
  render([action("commit", "pending"), action("push")]);

  render([action("commit"), action("push")]);
  await expect.poll(() => rows().length).toBe(0);
});

it("shows Commit while it runs and is gone before Push takes its place", async () => {
  render([action("commit"), action("push")]);
  await openMenu();
  click(rows()[0]);

  render([action("commit", "pending"), action("push")]);
  expect(rows()[0]?.textContent).toContain("commit is running");

  render([action("push")]);
  await expect.poll(() => rows().length).toBe(0);
});
