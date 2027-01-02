import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { View } from "react-native";
import type { HeldOutput } from "./use-held-output.types";

/**
 * The output to show while a command prints. A browser moves or drops a selection when its text
 * changes, so new output waits while something in the output is selected.
 */
export function useHeldOutput(output: string): HeldOutput {
  const [held, setHeld] = useState<string | null>(null);
  const latest = useRef(output);
  useEffect(() => {
    latest.current = output;
  }, [output]);
  const box = useRef<View>(null);
  useEffect(() => {
    const follow = () => {
      const selection = window.getSelection();
      const node = box.current as unknown as HTMLElement | null;
      const selects =
        node !== null &&
        selection !== null &&
        !selection.isCollapsed &&
        selection.getRangeAt(0).intersectsNode(node);
      setHeld((current) => (selects ? (current ?? latest.current) : null));
    };
    document.addEventListener("selectionchange", follow);
    return () => document.removeEventListener("selectionchange", follow);
  }, []);
  const release = useCallback(() => window.getSelection()?.removeAllRanges(), []);
  const boxProps = useMemo(() => ({ ref: box }), []);
  return { shown: held ?? output, behind: held !== null && held !== output, release, boxProps };
}
