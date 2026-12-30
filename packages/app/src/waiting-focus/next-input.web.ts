const MODIFIERS = new Set(["Shift", "Control", "Alt", "Meta"]);

/**
 * Hears the next plain key or press. A shortcut, or the repeat of a held key, is neither. Text
 * that comes without a plain key counts too: a paste, dictation, a letter typed with Option. So
 * does going into a web page in the browser pane, whose keys do not come here.
 */
export function onNextWordOrPress(listener: () => void): () => void {
  const handleKeyDown = (event: KeyboardEvent) => {
    if (event.repeat || event.metaKey || event.ctrlKey || event.altKey) return;
    if (!MODIFIERS.has(event.key)) listener();
  };
  const handleFocusIn = (event: FocusEvent) => {
    if (event.target instanceof Element && event.target.matches("webview, iframe")) listener();
  };
  window.addEventListener("keydown", handleKeyDown, true);
  window.addEventListener("beforeinput", listener, true);
  window.addEventListener("focusin", handleFocusIn, true);
  window.addEventListener("pointerdown", listener, true);
  return () => {
    window.removeEventListener("keydown", handleKeyDown, true);
    window.removeEventListener("beforeinput", listener, true);
    window.removeEventListener("focusin", handleFocusIn, true);
    window.removeEventListener("pointerdown", listener, true);
  };
}
