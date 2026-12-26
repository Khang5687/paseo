import { getFocusedEditor, resolveKeyboardFocusScope } from "../focus-scope";

export function registerFocusedTextInput(): () => void {
  return () => {};
}

export function blurFocusedTextInput(): void {
  const editor = getFocusedEditor();
  if (editor instanceof HTMLElement) editor.blur();
}

export function hasFocusedTextInput(): boolean {
  const scope = resolveKeyboardFocusScope({ target: null, commandCenterOpen: false });
  return scope === "editable" || scope === "message-input";
}
