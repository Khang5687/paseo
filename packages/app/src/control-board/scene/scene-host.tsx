import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactElement,
} from "react";
import { AppState, useWindowDimensions, View, type LayoutChangeEvent } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import { PortalHost } from "@gorhom/portal";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { useAppSettings } from "@/hooks/use-settings";
import { selectPresentedMobilePanel, usePanelStore } from "@/stores/panel-store";
import { gpuProblem } from "./gpu";
import {
  diesTooOften,
  INITIAL_SCENE_HOST_STATE,
  isSceneOpaque,
  reduceSceneHost,
  shouldMountScene,
  WARM_START_DELAY_MS,
  type SceneHostEvent,
} from "./host-model";
import { usePageFeed } from "./page-feed";
import type { SceneGraphics, SceneRuntimeMessage } from "./runtime/messages";
import { SceneView } from "./scene-view";
import {
  recordSceneEntry,
  sendSceneEscape,
  sendSceneTap,
  updateSceneNumbers,
  useSceneStore,
  type SceneRect,
} from "./scene-store";

// The street's one web view (docs/control-board.md, "The street"). It lives here, at the app's
// root, because the board unmounts whenever another screen sits on it and a native view cannot
// move between trees: a page kept here stays loaded and drawn while the owner is in a chat, and
// sits over the street's window when the board shows. Later siblings (sheets, menus, the command
// center) paint over it.

/** Draws over the street, which paints over everything on the board (scene-overlay.tsx). */
export const SCENE_OVERLAY_HOST = "control-board-street";

const FILL = { top: 0, bottom: 0 };

export function ControlBoardSceneHost(): ReactElement | null {
  const { settings } = useAppSettings();
  const blocked = useSceneStore((state) => state.blocked);
  const { graphics, movingCamera, sceneWarm } = settings.controlBoard;
  if (graphics === "off" || blocked) return null;
  return <SceneHost graphics={graphics} movingCamera={movingCamera} keepWarm={sceneWarm} />;
}

function useAppActive(): boolean {
  const [active, setActive] = useState(AppState.currentState === "active");
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) =>
      setActive(state === "active"),
    );
    return () => subscription.remove();
  }, []);
  return active;
}

function useSettled(delayMs: number): boolean {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(true), delayMs);
    return () => clearTimeout(timer);
  }, [delayMs]);
  return settled;
}

/** Where the view waits before the board has ever shown: the top left, about the street's usual size. */
function guessRect(width: number): SceneRect {
  return { x: 0, y: 0, width: Math.max(1, width), height: 200 };
}

function SceneHost({
  graphics,
  movingCamera,
  keepWarm,
}: {
  graphics: SceneGraphics;
  movingCamera: boolean;
  keepWarm: boolean;
}): ReactElement {
  const dimensions = useWindowDimensions();
  const slot = useSceneStore((state) => state.slot);
  const slotShown = useSceneStore((state) => state.shown);
  const fit = useSceneStore((state) => state.fit);
  const isCompact = useIsCompactFormFactor();
  // The compact sidebar and explorer slide over the board, and this view sits above the board.
  const overlayOpen = usePanelStore(
    (state) => isCompact && selectPresentedMobilePanel(state) !== "agent",
  );
  const shown = slotShown && !overlayOpen;
  const appActive = useAppActive();
  const settled = useSettled(WARM_START_DELAY_MS);
  const mounted = shouldMountScene({ keepWarm, settled, shown }) && gpuProblem(graphics) === null;
  const reducedMotion = useReducedMotion();

  const [state, setState] = useState(INITIAL_SCENE_HOST_STATE);
  const stateRef = useRef(state);
  const dispatch = useCallback((event: SceneHostEvent) => {
    const step = reduceSceneHost(stateRef.current, event);
    stateRef.current = step.state;
    setState(step.state);
    if (step.measured) recordSceneEntry(step.measured.kind, step.measured.ms);
  }, []);

  useLayoutEffect(() => {
    dispatch({
      type: "sync",
      mounted,
      shown,
      now: performance.now(),
      boardPressAt: useSceneStore.getState().boardPressAt,
    });
  }, [dispatch, mounted, shown]);

  const opaque = isSceneOpaque(state);
  useEffect(() => {
    useSceneStore.setState({ live: opaque });
  }, [opaque]);
  useEffect(() => () => useSceneStore.setState({ live: false }), []);

  const { sendRef, handleReady } = usePageFeed({
    generation: state.generation,
    // The page draws only while the board shows it and the app is in front.
    visible: shown && appActive,
    graphics,
    moving: movingCamera && !reducedMotion,
  });
  const handleMessage = useCallback(
    (message: SceneRuntimeMessage) =>
      handleRuntimeMessage(message, { dispatch, init: handleReady }),
    [dispatch, handleReady],
  );
  const deaths = useRef<number[]>([]);
  const handleGone = useCallback(() => {
    updateSceneNumbers((numbers) => ({ ...numbers, reloads: numbers.reloads + 1 }));
    const now = performance.now();
    deaths.current = [...deaths.current, now].slice(-10);
    if (diesTooOften(deaths.current, now)) useSceneStore.setState({ blocked: "crashed" });
    else dispatch({ type: "pageGone" });
  }, [dispatch]);

  const [origin, setOrigin] = useState({ x: 0, y: 0 });
  const rootRef = useRef<View>(null);
  const measureOrigin = useCallback((_event?: LayoutChangeEvent) => {
    rootRef.current?.measureInWindow((x, y) => {
      setOrigin((current) => (current.x === x && current.y === y ? current : { x, y }));
    });
  }, []);

  const rect = slot ?? guessRect(dimensions.width);
  const frameStyle = {
    left: rect.x - origin.x,
    top: rect.y - origin.y,
    width: rect.width,
    height: rect.height,
    borderTopLeftRadius: fit.corners.top,
    borderTopRightRadius: fit.corners.top,
    borderBottomLeftRadius: fit.corners.bottom,
    borderBottomRightRadius: fit.corners.bottom,
  };
  const pageStyle = fit.page ?? FILL;
  return (
    <View ref={rootRef} style={styles.root} pointerEvents="box-none" onLayout={measureOrigin}>
      {state.mounted ? (
        // Screen readers get the street's window on the board, which says what it shows.
        <View
          style={[styles.frame, frameStyle, opaque ? null : styles.hidden]}
          pointerEvents={opaque ? "auto" : "none"}
          testID="board-scene-view"
          aria-hidden
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          <View style={[styles.page, pageStyle]}>
            <SceneView
              key={state.generation}
              sendRef={sendRef}
              onMessage={handleMessage}
              onGone={handleGone}
            />
          </View>
        </View>
      ) : null}
      <View style={[styles.frame, frameStyle]} pointerEvents="box-none">
        <PortalHost name={SCENE_OVERLAY_HOST} />
      </View>
    </View>
  );
}

function handleRuntimeMessage(
  message: SceneRuntimeMessage,
  context: { dispatch: (event: SceneHostEvent) => void; init: () => void },
): void {
  switch (message.type) {
    case "bridgeReady":
      context.init();
      return;
    case "built":
      updateSceneNumbers((numbers) => ({
        ...numbers,
        gpu: message.gpu,
        rebuilds: Math.max(numbers.rebuilds, message.rebuilds),
      }));
      return;
    case "frame":
      context.dispatch({ type: "frame", live: message.live, now: performance.now() });
      return;
    case "stats":
      updateSceneNumbers((numbers) => ({
        ...numbers,
        fpsNow: message.fps,
        hz: message.hz ?? numbers.hz,
        quality: message.quality,
      }));
      return;
    case "test":
      updateSceneNumbers((numbers) => ({ ...numbers, test: message }));
      useSceneStore.setState({ test: "none" });
      return;
    case "touch":
      updateSceneNumbers((numbers) => ({
        ...numbers,
        touch: { p95Ms: message.p95Ms, samples: message.samples },
      }));
      return;
    case "tap":
      sendSceneTap({ target: message.target, id: message.id });
      return;
    case "escape":
      sendSceneEscape();
      return;
    case "failed":
      useSceneStore.setState({ blocked: message.reason });
  }
}

const styles = StyleSheet.create({
  root: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  frame: {
    position: "absolute",
    overflow: "hidden",
  },
  hidden: {
    opacity: 0,
  },
  page: {
    position: "absolute",
    left: 0,
    right: 0,
  },
});
