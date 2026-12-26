import { create } from "zustand";

interface SkinArtHiddenState {
  hidden: boolean;
}

/**
 * Hides the skin art for a moment, such as a screenshot with a plain background. Not persisted:
 * a restart always shows the art again.
 */
const useSkinArtHiddenStore = create<SkinArtHiddenState>()(() => ({ hidden: false }));

export function setSkinArtHidden(hidden: boolean): void {
  useSkinArtHiddenStore.setState({ hidden });
}

export function useSkinArtHidden(): boolean {
  return useSkinArtHiddenStore((state) => state.hidden);
}
