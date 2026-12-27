/**
 * @vitest-environment jsdom
 */
import React, {
  act,
  useCallback,
  useImperativeHandle,
  useState,
  useSyncExternalStore,
} from "react";
import { array, assert as assertProperty, constantFrom, property } from "fast-check";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { Text } from "react-native";
import { SafeAreaProvider } from "react-native-safe-area-context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { RetainedPanelActivity } from "@/components/retained-panel";

const sheetHarness = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let portalNode: React.ReactNode = null;
  let mounts = 0;
  let unmounts = 0;
  const events: Array<"present" | "dismiss"> = [];
  let latestOnChange: ((index: number) => void) | undefined;
  let latestOnDismiss: (() => void) | undefined;
  let latestCanDragAway: boolean | undefined;

  return {
    setCanDragAway(next: boolean | undefined) {
      latestCanDragAway = next;
    },
    get canDragAway() {
      return latestCanDragAway;
    },
    putPortal(next: React.ReactNode) {
      portalNode = next;
      for (const listener of listeners) listener();
    },
    readPortal: () => portalNode,
    subscribePortal(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    recordMount() {
      mounts += 1;
    },
    recordUnmount() {
      unmounts += 1;
    },
    recordEvent(type: "present" | "dismiss") {
      events.push(type);
    },
    setCallbacks(
      onChange: ((index: number) => void) | undefined,
      onDismiss: (() => void) | undefined,
    ) {
      latestOnChange = onChange;
      latestOnDismiss = onDismiss;
    },
    emitChange(index: number) {
      latestOnChange?.(index);
    },
    emitDismiss() {
      portalNode = null;
      for (const listener of listeners) listener();
      latestOnDismiss?.();
    },
    get stats() {
      return { mounts, unmounts, events: [...events] };
    },
    reset() {
      portalNode = null;
      listeners.clear();
      mounts = 0;
      unmounts = 0;
      events.length = 0;
      latestOnChange = undefined;
      latestOnDismiss = undefined;
    },
  };
});

vi.mock("@gorhom/portal", () => ({
  Portal: ({ children }: { children?: React.ReactNode }) => {
    React.useEffect(() => {
      sheetHarness.putPortal(children);
    }, [children]);
    return null;
  },
  PortalHost: () => null,
  PortalProvider: ({ children }: { children?: React.ReactNode }) => children,
}));

vi.mock("@gorhom/bottom-sheet", async () => {
  const { Portal } = await import("@gorhom/portal");
  const noop = () => {};
  const shared = (value: unknown) => ({ get: () => value, value, modify: noop });
  return {
    KEYBOARD_STATUS: { SHOWN: "SHOWN" },
    BottomSheetModalProvider: ({ children }: { children?: React.ReactNode }) => children,
    BottomSheetBackdrop: () => null,
    BottomSheetHandle: () => null,
    BottomSheetScrollView: ({ children }: { children?: React.ReactNode }) => <div>{children}</div>,
    useBottomSheetGestureHandlers: () => ({
      handlePanGestureHandler: {
        handleOnStart: noop,
        handleOnChange: noop,
        handleOnEnd: noop,
        handleOnFinalize: noop,
      },
    }),
    BottomSheetModal: React.forwardRef(
      (
        {
          children,
          onChange,
          onDismiss,
          enablePanDownToClose,
          backdropComponent: Backdrop,
        }: {
          children?: React.ReactNode;
          enablePanDownToClose?: boolean;
          backdropComponent?: React.ComponentType;
          onChange?: (index: number) => void;
          onDismiss?: () => void;
        },
        ref,
      ) => {
        const [presented, setPresented] = useState(false);
        sheetHarness.setCallbacks(onChange, onDismiss);
        sheetHarness.setCanDragAway(enablePanDownToClose);
        React.useEffect(() => {
          sheetHarness.recordMount();
          return () => sheetHarness.recordUnmount();
        }, []);
        useImperativeHandle(
          ref,
          () => ({
            present: () => {
              sheetHarness.recordEvent("present");
              setPresented(true);
            },
            dismiss: () => {
              sheetHarness.recordEvent("dismiss");
              setPresented(false);
            },
            snapToIndex: noop,
            snapToPosition: noop,
            expand: noop,
            collapse: noop,
            close: noop,
            forceClose: noop,
          }),
          [],
        );
        return presented ? (
          <Portal>
            {Backdrop ? <Backdrop /> : null}
            {children}
          </Portal>
        ) : null;
      },
    ),
    useBottomSheetInternal: () => ({
      animatedDetentsState: shared({ detents: [0] }),
      animatedKeyboardState: shared({ heightWithinContainer: 0, status: "HIDDEN" }),
      animatedLayoutState: shared({ containerHeight: 844, handleHeight: 24 }),
      animatedPosition: shared(0),
      enableDynamicSizing: true,
    }),
    useBottomSheetModal: () => ({ dismiss: () => sheetHarness.recordEvent("dismiss") }),
    useBottomSheet: () => ({ close: noop }),
  };
});

vi.mock("@/constants/layout", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/constants/layout")>();
  return {
    ...actual,
    useIsCompactFormFactor: () => true,
  };
});

import { AdaptiveModalSheet } from "./adaptive-modal-sheet";

function PortalProbe() {
  const node = useSyncExternalStore(
    sheetHarness.subscribePortal,
    sheetHarness.readPortal,
    sheetHarness.readPortal,
  );
  return <div data-portal-probe>{node}</div>;
}

const SAFE_AREA = {
  frame: { x: 0, y: 0, width: 390, height: 844 },
  insets: { top: 0, right: 0, bottom: 0, left: 0 },
};

describe("AdaptiveModalSheet lazy mount lifecycle", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("React", React);
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    sheetHarness.reset();
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  });

  it("does no work when the panel is hidden or shown while the sheet was never opened", () => {
    const onRender = vi.fn();
    const sheet = (
      <React.Profiler id="sheet" onRender={onRender}>
        <AdaptiveModalSheet visible={false} onClose={vi.fn()} contextBridge={null}>
          <Text>Body</Text>
        </AdaptiveModalSheet>
      </React.Profiler>
    );
    const show = (active: boolean) =>
      act(() =>
        root.render(<RetainedPanelActivity active={active}>{sheet}</RetainedPanelActivity>),
      );

    show(true);
    expect(onRender).toHaveBeenCalled();
    onRender.mockClear();

    show(false);
    show(true);
    expect(onRender).not.toHaveBeenCalled();
  });

  it("defers presentation mount until visible, unmounts on dismiss, and supports reopen", () => {
    const onClose = vi.fn();
    const onDismiss = vi.fn();
    let setActive!: (active: boolean) => void;
    let setVisible!: (visible: boolean) => void;

    function Harness() {
      const [active, updateActive] = useState(true);
      const [visible, updateVisible] = useState(false);
      setActive = updateActive;
      setVisible = updateVisible;
      const handleClose = useCallback(() => {
        onClose();
        updateVisible(false);
      }, []);
      return (
        <I18nextProvider i18n={i18n}>
          <SafeAreaProvider initialMetrics={SAFE_AREA}>
            <CoreRegistriesProvider>
              <RetainedPanelActivity active={active}>
                <AdaptiveModalSheet
                  visible={visible}
                  onClose={handleClose}
                  onDismiss={onDismiss}
                  contextBridge={null}
                  testID="test-sheet"
                >
                  <Text>Body</Text>
                </AdaptiveModalSheet>
              </RetainedPanelActivity>
              <PortalProbe />
            </CoreRegistriesProvider>
          </SafeAreaProvider>
        </I18nextProvider>
      );
    }

    act(() => root.render(<Harness />));

    // Closed initially: BottomSheetModal must not mount.
    expect(sheetHarness.stats).toEqual({ mounts: 0, unmounts: 0, events: [] });

    // Open: mounts once and presents.
    act(() => setVisible(true));
    expect(sheetHarness.stats).toEqual({ mounts: 1, unmounts: 0, events: ["present"] });
    act(() => sheetHarness.emitChange(0));

    // Close: stays mounted while dismissing until onDismiss fires.
    act(() => setVisible(false));
    expect(sheetHarness.stats).toEqual({
      mounts: 1,
      unmounts: 0,
      events: ["present", "dismiss"],
    });
    expect(onDismiss).not.toHaveBeenCalled();

    act(() => sheetHarness.emitDismiss());
    expect(sheetHarness.stats).toEqual({
      mounts: 1,
      unmounts: 1,
      events: ["present", "dismiss"],
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);

    // Reopen and dismiss via gesture/backdrop while visible=true.
    act(() => setVisible(true));
    expect(sheetHarness.stats.mounts).toBe(2);
    act(() => sheetHarness.emitChange(0));
    act(() => sheetHarness.emitDismiss());
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledTimes(2);
    expect(sheetHarness.stats.unmounts).toBe(2);

    // Reopen then deactivate retained panel: closes, completes dismissal, and unmounts.
    act(() => setVisible(true));
    expect(sheetHarness.stats.mounts).toBe(3);
    act(() => setActive(false));
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(onDismiss).toHaveBeenCalledTimes(3);
    expect(sheetHarness.stats.unmounts).toBe(3);
  });

  it("stays up while closing it has to be asked for first", () => {
    const onClose = vi.fn();
    const render = (dismissible: true | "ask") =>
      act(() =>
        root.render(
          <I18nextProvider i18n={i18n}>
            <SafeAreaProvider initialMetrics={SAFE_AREA}>
              <CoreRegistriesProvider>
                <AdaptiveModalSheet
                  visible
                  onClose={onClose}
                  dismissible={dismissible}
                  contextBridge={null}
                >
                  <Text>Body</Text>
                </AdaptiveModalSheet>
                <PortalProbe />
              </CoreRegistriesProvider>
            </SafeAreaProvider>
          </I18nextProvider>,
        ),
      );
    const pressBackdrop = () =>
      act(() =>
        container
          .querySelector<HTMLElement>(`[aria-label="${i18n.t("common.bottomSheetBackdrop")}"]`)
          ?.click(),
      );

    render("ask");
    act(() => sheetHarness.emitChange(0));
    pressBackdrop();
    expect(sheetHarness.canDragAway).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(sheetHarness.stats.events).toEqual(["present"]);

    render(true);
    pressBackdrop();
    expect(sheetHarness.canDragAway).toBe(true);
    expect(sheetHarness.stats.events).toEqual(["present", "dismiss"]);
  });
});

const SHEET_HEADER = { title: "System prompt" };

it("rule: a phone sheet with unsaved words stays up and only asks, however often the page redraws under it", () => {
  vi.stubGlobal("React", React);
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  assertProperty(
    property(
      array(constantFrom("taps beside it", "taps the X", "page redraws"), {
        minLength: 1,
        maxLength: 12,
      }),
      (steps) => {
        sheetHarness.reset();
        const container = document.createElement("div");
        document.body.appendChild(container);
        const root = createRoot(container);
        let asked = 0;
        // A new function each time, as an owner that does not keep its own hands it over.
        const redraw = (onClose = () => (asked += 1)) =>
          act(() =>
            root.render(
              <I18nextProvider i18n={i18n}>
                <SafeAreaProvider initialMetrics={SAFE_AREA}>
                  <CoreRegistriesProvider>
                    <AdaptiveModalSheet
                      visible
                      onClose={onClose}
                      dismissible="ask"
                      header={SHEET_HEADER}
                      contextBridge={null}
                    >
                      <Text>Body</Text>
                    </AdaptiveModalSheet>
                    <PortalProbe />
                  </CoreRegistriesProvider>
                </SafeAreaProvider>
              </I18nextProvider>,
            ),
          );
        const labelled = (key: string) =>
          container.querySelector<HTMLElement>(`[aria-label="${i18n.t(key)}"]`);
        try {
          redraw();
          act(() => sheetHarness.emitChange(0));
          const backdrop = labelled("common.bottomSheetBackdrop");
          expect(backdrop).not.toBeNull();
          expect(labelled("common.actions.close")).not.toBeNull();

          for (const step of steps) {
            if (step === "taps beside it") act(() => backdrop?.click());
            if (step === "taps the X") act(() => labelled("common.actions.close")?.click());
            if (step === "page redraws") redraw();
          }

          expect(labelled("common.bottomSheetBackdrop") === backdrop).toBe(true);
          expect(asked).toBe(steps.filter((step) => step !== "page redraws").length);
          expect(sheetHarness.stats.events).toEqual(["present"]);
          expect(sheetHarness.canDragAway).toBe(false);
        } finally {
          act(() => root.unmount());
          container.remove();
        }
      },
    ),
  );
});
