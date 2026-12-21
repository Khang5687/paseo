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
import { useTranslation } from "react-i18next";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useAppSettings } from "@/hooks/use-settings";
import { selectPresentedMobilePanel, usePanelStore } from "@/stores/panel-store";
import {
  INITIAL_SCENE_HOST_STATE,
  isSceneOpaque,
  reduceSceneHost,
  SCENE_CORNER_RADIUS,
  shouldMountScene,
  WARM_START_DELAY_MS,
  type SceneHostEvent,
} from "./host-model";
import type { SceneHostMessage, SceneLabels, SceneRuntimeMessage } from "./runtime/messages";
import { SceneView } from "./scene-view";
import { recordSceneEntry, updateSceneNumbers, useSceneStore, type SceneRect } from "./scene-store";

// The scene's one web view (docs/control-board.md, "Scene (test)"). It lives here, at the app's
// root, because the board unmounts whenever another screen sits on it and a native view cannot
// move between trees: a page kept here stays loaded and drawn while the owner is in a chat, and
// sits over the board's scene window when the board shows. Later siblings (sheets, menus, the
// command center) paint over it.

export function ControlBoardSceneHost(): ReactElement | null {
  const { settings } = useAppSettings();
  if (!settings.controlBoard.scene) return null;
  return <SceneHost keepWarm={settings.controlBoard.sceneWarm} />;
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

function useSceneLabels(): SceneLabels {
  const { t } = useTranslation();
  return {
    low: t("board.sceneLow"),
    medium: t("board.sceneMedium"),
    high: t("board.sceneHigh"),
    maxFps: t("board.sceneMaxFps"),
    test: t("board.sceneTest"),
    // The page fills in the seconds itself.
    testing: t("board.sceneTesting", { seconds: "{{seconds}}" }),
    noWebgl: t("board.sceneNoWebgl"),
  };
}

/** Where the view waits before the board has ever shown: off to the top left, the board's usual spot. */
function guessRect(width: number): SceneRect {
  return { x: 0, y: 0, width: Math.max(1, width), height: 200 };
}

function SceneHost({ keepWarm }: { keepWarm: boolean }): ReactElement {
  const dimensions = useWindowDimensions();
  const slot = useSceneStore((state) => state.slot);
  const slotShown = useSceneStore((state) => state.shown);
  const isCompact = useIsCompactFormFactor();
  // The compact sidebar and explorer slide over the board, and this view sits above the board.
  const overlayOpen = usePanelStore(
    (state) => isCompact && selectPresentedMobilePanel(state) !== "agent",
  );
  const shown = slotShown && !overlayOpen;
  const appActive = useAppActive();
  const settled = useSettled(WARM_START_DELAY_MS);
  const mounted = shouldMountScene({ keepWarm, settled, shown });
  const labels = useSceneLabels();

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

  // The page draws only while the board shows it and the app is in front.
  const pageVisible = shown && appActive;
  const sendRef = useRef<((message: SceneHostMessage) => void) | null>(null);
  const pageReady = useRef(false);
  const latest = useRef({ pageVisible, labels });
  latest.current = { pageVisible, labels };
  useEffect(() => {
    pageReady.current = false;
  }, [state.generation]);
  useEffect(() => {
    if (pageReady.current) sendRef.current?.({ type: "visible", visible: pageVisible });
  }, [pageVisible]);

  const handleMessage = useCallback(
    (message: SceneRuntimeMessage) => {
      handleRuntimeMessage(message, {
        dispatch,
        init: () => {
          const { numbers } = useSceneStore.getState();
          pageReady.current = true;
          sendRef.current?.({
            type: "init",
            visible: latest.current.pageVisible,
            quality: numbers.quality,
            capMax: numbers.capMax,
            labels: latest.current.labels,
          });
        },
      });
    },
    [dispatch],
  );
  const handleGone = useCallback(() => {
    updateSceneNumbers((numbers) => ({ ...numbers, reloads: numbers.reloads + 1 }));
    dispatch({ type: "pageGone" });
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
    opacity: opaque ? 1 : 0,
  };
  return (
    <View ref={rootRef} style={styles.root} pointerEvents="box-none" onLayout={measureOrigin}>
      {state.mounted ? (
        <View
          style={[styles.frame, frameStyle]}
          pointerEvents={opaque ? "auto" : "none"}
          testID="board-scene-view"
          accessibilityElementsHidden={!opaque}
          importantForAccessibility={opaque ? "auto" : "no-hide-descendants"}
        >
          <SceneView
            key={state.generation}
            sendRef={sendRef}
            onMessage={handleMessage}
            onGone={handleGone}
          />
        </View>
      ) : null}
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
        noWebgl: false,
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
        capMax: message.capMax,
      }));
      return;
    case "test":
      updateSceneNumbers((numbers) => ({ ...numbers, test: message }));
      return;
    case "touch":
      updateSceneNumbers((numbers) => ({
        ...numbers,
        touch: { p95Ms: message.p95Ms, samples: message.samples },
      }));
      return;
    case "failed":
      updateSceneNumbers((numbers) => ({ ...numbers, noWebgl: true }));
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
    borderRadius: SCENE_CORNER_RADIUS,
  },
});
