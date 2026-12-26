const MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta"]);

/** Hears the next plain key or press. A shortcut, or the repeat of a held key, is neither. */
export function onNextWordOrPress(listener: () => void): () => void {
  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
    if (!MODIFIERS.has(event.key)) listener();
  };
  window.addEventListener("keydown", handleKeyDown, true);
  window.addEventListener("pointerdown", listener, true);
  return () => {
    window.removeEventListener("keydown", handleKeyDown, true);
    window.removeEventListener("pointerdown", listener, true);
  };
}
