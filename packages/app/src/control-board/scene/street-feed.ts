import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useSessionStore } from "@/stores/session-store";
import { useSceneStore } from "./scene-store";
import { readStreetCrew } from "./street-crew";
import { useStreetMemory } from "./street-memory";
import { buildStreet, type StreetInput } from "./street-model";

/** The board's own lists, so the street and the keys never disagree. */
export interface StreetSource extends Pick<
  StreetInput,
  "projects" | "waiting" | "working" | "ready" | "gauges"
> {
  /** The projects are still loading: every chat would stand in the shop for chats without one. */
  loading: boolean;
}

function subscribeToMemory(onChange: () => void): () => void {
  return useStreetMemory.persist.onFinishHydration(onChange);
}

/** Keeps the street of now in the scene store while the board shows. */
export function useStreetFeed(source: StreetSource): void {
  const { projects, waiting, working, ready, gauges, loading } = source;
  const sessions = useSessionStore((state) => state.sessions);
  const crew = useMemo(() => readStreetCrew(sessions), [sessions]);
  // A shop placed before the device's memory is read would stand on another one's spot.
  const remembered = useSyncExternalStore(
    subscribeToMemory,
    useStreetMemory.persist.hasHydrated,
    useStreetMemory.persist.hasHydrated,
  );
  useEffect(() => {
    if (loading || !remembered) return;
    const { spots } = useStreetMemory.getState();
    const { street, memory } = buildStreet(
      { projects, waiting, working, ready, gauges, ...crew, now: Date.now() },
      spots,
      useSceneStore.getState().street,
    );
    if (memory !== spots) useStreetMemory.setState({ spots: memory });
    useSceneStore.setState({ street });
  }, [crew, gauges, loading, projects, ready, remembered, waiting, working]);
}
