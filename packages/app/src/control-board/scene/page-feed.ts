import { useCallback, useEffect, useRef, type RefObject } from "react";
import type { SceneGraphics, SceneHostMessage } from "./runtime/messages";
import { useSceneStore } from "./scene-store";
import { useStreetMemory } from "./street-memory";
import { diffStreet, rememberedStreet, type Street } from "./street-model";

/** Before the board has opened, the page gets the shops this device remembers, all shut. */
function streetOfNow(): Street {
  return useSceneStore.getState().street ?? rememberedStreet(useStreetMemory.getState().spots);
}

export interface PageFeed {
  sendRef: RefObject<((message: SceneHostMessage) => void) | null>;
  /** The page has loaded, for the first time or again. */
  handleReady: () => void;
}

/** Tells the page how to look and what the street shows: all of it once, then only what changed. */
export function usePageFeed({
  generation,
  visible,
  graphics,
  moving,
}: {
  /** Another number is another page, which knows nothing yet. */
  generation: number;
  visible: boolean;
  graphics: SceneGraphics;
  moving: boolean;
}): PageFeed {
  const sendRef = useRef<((message: SceneHostMessage) => void) | null>(null);
  /** The street the page knows; null until it is ready. */
  const told = useRef<Street | null>(null);
  const latest = useRef({ visible, graphics, moving });
  latest.current = { visible, graphics, moving };
  const send = useCallback((message: SceneHostMessage) => {
    if (told.current) sendRef.current?.(message);
  }, []);

  useEffect(() => {
    told.current = null;
    return () => useSceneStore.setState({ test: "none" });
  }, [generation]);
  useEffect(() => send({ type: "visible", visible }), [send, visible]);
  useEffect(() => send({ type: "look", graphics, moving }), [graphics, moving, send]);

  const street = useSceneStore((state) => state.street);
  useEffect(() => {
    if (!street || !told.current) return;
    const patch = diffStreet(told.current, street);
    if (!patch) return;
    send({ type: "street", street: patch });
    told.current = street;
  }, [send, street]);

  // Settings asks for the test while it covers the street, so the test waits for the street to show.
  const startTest = useCallback(() => {
    if (!told.current || !latest.current.visible) return;
    if (useSceneStore.getState().test !== "wanted") return;
    send({ type: "test" });
    useSceneStore.setState({ test: "running" });
  }, [send]);
  const testWanted = useSceneStore((state) => state.test === "wanted");
  useEffect(() => {
    if (testWanted) startTest();
  }, [startTest, testWanted, visible]);

  const handleReady = useCallback(() => {
    const now = streetOfNow();
    const whole = diffStreet(null, now);
    if (!whole) return;
    sendRef.current?.({ type: "init", ...latest.current, street: whole });
    told.current = now;
    startTest();
  }, [startTest]);
  return { sendRef, handleReady };
}
